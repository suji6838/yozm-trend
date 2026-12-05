import { put, get } from "@vercel/blob";
import { CATEGORIES, Category, Trend } from "@/data/trends";
import {
  corpusItems,
  getCandidatePool,
  getNewsCorpus,
  GoogleNewsItem,
  NewsCorpus,
  NEWS_WINDOW_DAYS,
} from "./googleNews";
import { generateWithGemini } from "./gemini";
import { CATEGORY_CRITERIA } from "./curationCriteria";

const PER_CATEGORY_COUNT = 3;

const MOMENTUM_KEYWORD_COUNT = 5;
const MOMENTUM_SAMPLE_TITLES = 60;
const MOMENTUM_GEMINI_ATTEMPTS = 3;
const MOMENTUM_RETRY_DELAY_MS = 8000;

// 한국 날짜 기준으로 기사를 일별로 묶는다(Vercel 런타임은 UTC).
function kstDate(value: Date | string) {
  const time = new Date(value).getTime() + 9 * 60 * 60 * 1000;
  return new Date(time).toISOString().slice(0, 10);
}

type MomentumSeries = { keyword: string; ratios: number[] };

const KEYWORD_JSON_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      category: { type: "string" },
      keywords: { type: "array", items: { type: "string" } },
    },
    required: ["category", "keywords"],
  },
};

// 최신 기사로 쏠리지 않게 7일치 기사에서 고르게 표본을 뽑는다.
function sampleTitles(items: GoogleNewsItem[]) {
  const sorted = [...items].sort(
    (a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime(),
  );
  const step = Math.max(1, sorted.length / MOMENTUM_SAMPLE_TITLES);
  const titles: string[] = [];
  for (let i = 0; i < sorted.length; i += step) {
    titles.push(sorted[Math.floor(i)].title);
  }
  return titles;
}

async function extractMomentumKeywords(
  corpus: NewsCorpus,
): Promise<Partial<Record<Category, string[]>>> {
  const blocks = CATEGORIES.map(
    (category) =>
      `### ${category}\n${sampleTitles(corpusItems(corpus, category))
        .map((title) => `- ${title}`)
        .join("\n")}`,
  ).join("\n\n");

  const raw = await generateWithGemini(
    `아래는 최근 ${NEWS_WINDOW_DAYS}일간의 카테고리별 뉴스 제목이다. 카테고리마다 지금 뜨고 있는 핵심 키워드를 ${MOMENTUM_KEYWORD_COUNT}개씩 뽑아줘.
- 키워드는 기사 제목에 그대로 나오는 1~2단어 표현만 쓴다(제목에서 글자 그대로 찾을 수 있어야 함).
- 특정 기사 하나에만 나오는 표현보다 여러 기사에 반복되는 표현을 고른다.
- "트렌드", "시장", "기업", "오늘"처럼 어디에나 나오는 일반어나 언론사 이름은 제외한다.
- category는 아래 제목의 카테고리 이름을 그대로 쓴다.

${blocks}`,
    { jsonSchema: KEYWORD_JSON_SCHEMA },
  );
  const parsed = JSON.parse(raw) as { category: string; keywords: string[] }[];
  return Object.fromEntries(
    parsed
      .filter((entry) => (CATEGORIES as string[]).includes(entry.category))
      .map((entry) => [
        entry.category,
        entry.keywords.slice(0, MOMENTUM_KEYWORD_COUNT),
      ]),
  );
}

// 키워드별로 일별 기사 수를 세어, 그 기간 최고치를 100으로 한 비율로 바꾼다.
function buildMomentumSeries(
  items: GoogleNewsItem[],
  keywords: string[],
): MomentumSeries[] {
  const days = Array.from({ length: NEWS_WINDOW_DAYS }, (_, i) => {
    const day = new Date();
    day.setDate(day.getDate() - (NEWS_WINDOW_DAYS - 1 - i));
    return kstDate(day);
  });

  return keywords.flatMap((keyword) => {
    const needle = keyword.replace(/\s+/g, "").toLowerCase();
    const counts = days.map(
      (day) =>
        items.filter(
          (item) =>
            kstDate(item.pubDate) === day &&
            item.title.replace(/\s+/g, "").toLowerCase().includes(needle),
        ).length,
    );
    const peak = Math.max(...counts);
    if (peak === 0) return [];
    return [
      {
        keyword,
        ratios: counts.map((count) => Math.round((count / peak) * 100)),
      },
    ];
  });
}

export async function getMomentumSeries(
  corpus: NewsCorpus,
): Promise<Record<Category, MomentumSeries[]>> {
  let keywords: Partial<Record<Category, string[]>> = {};
  // Gemini 503(일시적 과부하)이 잦아서 몇 번 더 시도하고, 끝내 실패하면 모멘텀 없이 진행한다.
  for (let attempt = 1; attempt <= MOMENTUM_GEMINI_ATTEMPTS; attempt += 1) {
    try {
      keywords = await extractMomentumKeywords(corpus);
      break;
    } catch (error) {
      console.error("Momentum keyword extraction failed:", error);
      if (attempt < MOMENTUM_GEMINI_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, MOMENTUM_RETRY_DELAY_MS));
      }
    }
  }

  return Object.fromEntries(
    CATEGORIES.map((category) => [
      category,
      buildMomentumSeries(
        corpusItems(corpus, category),
        keywords[category] ?? [],
      ),
    ]),
  ) as Record<Category, MomentumSeries[]>;
}

function buildMomentumBlock(momentum: Record<Category, MomentumSeries[]>) {
  return CATEGORIES.map((category) => {
    const lines = momentum[category]
      .map((s) => `- ${s.keyword}: [${s.ratios.join(", ")}]`)
      .join("\n");
    return `### ${category}\n${lines || "(데이터 없음)"}`;
  }).join("\n\n");
}

type Candidate = { globalIndex: number; category: Category; trend: Trend };

function buildCandidateList(pool: Record<Category, Trend[]>): Candidate[] {
  let i = 0;
  const list: Candidate[] = [];
  for (const category of CATEGORIES) {
    for (const trend of pool[category]) {
      list.push({ globalIndex: i, category, trend });
      i += 1;
    }
  }
  return list;
}

// ── 3일 주기 반복 방지: 직전 몇 사이클에 이미 1위권으로 뽑힌 주제를 기록해두고,
// 다음 채점 때 Gemini에게 "새 전개가 없으면 다른 후보를 골라라"라고 지시한다.
// (프롬프트 지시만으로는 못 미더우므로 selectTopTrends에서 제목이 그대로 겹치면
// 코드에서도 한 번 더 걸러낸다.)

export type TopicHistoryEntry = {
  generatedAt: string;
  topics: { category: Category; title: string; oneLineSummary: string }[];
};

const HISTORY_PATHNAME = "daily-analysis-history.json";
const HISTORY_KEEP_CYCLES = 4;

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s.,'"“”‘’!?…·\-()[\]]/g, "");
}

async function getTopicHistory(): Promise<TopicHistoryEntry[]> {
  try {
    const result = await get(HISTORY_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return [];
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as TopicHistoryEntry[];
  } catch {
    return [];
  }
}

async function appendTopicHistory(
  history: TopicHistoryEntry[],
  entry: TopicHistoryEntry,
) {
  const next = [...history, entry].slice(-HISTORY_KEEP_CYCLES);
  await put(HISTORY_PATHNAME, JSON.stringify(next), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

function buildHistoryBlock(history: TopicHistoryEntry[]): string {
  if (history.length === 0) return "(이전 기록 없음)";
  return history
    .map((entry) => {
      const date = entry.generatedAt.slice(0, 10);
      const lines = entry.topics
        .map((t) => `- (${t.category}) ${t.title}: ${t.oneLineSummary}`)
        .join("\n");
      return `[${date}]\n${lines}`;
    })
    .join("\n\n");
}

function recentTitlesByCategory(
  history: TopicHistoryEntry[],
): Record<Category, Set<string>> {
  const result: Record<Category, Set<string>> = {
    "AI/테크": new Set(),
    "금융": new Set(),
    "건강/뷰티": new Set(),
    "소비/라이프": new Set(),
    "마케팅/비즈니스": new Set(),
  };
  for (const entry of history) {
    for (const t of entry.topics) {
      result[t.category].add(normalizeTitle(t.title));
    }
  }
  return result;
}

function buildCriteriaBlock() {
  return CATEGORIES.map((category) => {
    const c = CATEGORY_CRITERIA[category];
    return `### ${category}
포함 기준: ${c.include.join(" / ")}
제외 기준: ${c.exclude.join(" / ")}`;
  }).join("\n\n");
}

function buildCandidateBlock(candidates: Candidate[]) {
  return candidates
    .map(
      (c) =>
        `[${c.globalIndex}] (${c.category}) ${c.trend.title} - ${c.trend.summary} - 출처:${c.trend.source}`,
    )
    .join("\n");
}

// ── 그리드 선정 + 트렌드 클러스터링을 Gemini 호출 1번으로 통합 (일일 무료 할당량 절약) ──

function pickWithBackfill(
  selectedIndices: number[],
  pool: Record<Category, Trend[]>,
  candidates: Candidate[],
): Trend[] {
  const byCategory: Record<Category, Trend[]> = {
    "AI/테크": [],
    "금융": [],
    "건강/뷰티": [],
    "소비/라이프": [],
    "마케팅/비즈니스": [],
  };

  for (const idx of selectedIndices) {
    const c = candidates[idx];
    if (!c) continue;
    if (byCategory[c.category].length < PER_CATEGORY_COUNT) {
      byCategory[c.category].push(c.trend);
    }
  }

  for (const category of CATEGORIES) {
    const selectedLinks = new Set(byCategory[category].map((t) => t.link));
    for (const trend of pool[category]) {
      if (byCategory[category].length >= PER_CATEGORY_COUNT) break;
      if (!selectedLinks.has(trend.link)) {
        byCategory[category].push(trend);
        selectedLinks.add(trend.link);
      }
    }
  }

  return CATEGORIES.flatMap((category) => byCategory[category]);
}

export type TrendCluster = {
  title: string;
  oneLineSummary: string;
  whyNow: string;
  whyItMatters: string;
  score: number;
  badge: string;
  momentum: "상승" | "유지" | "하락";
  category: Category;
  evidence: { title: string; source: string; link?: string }[];
};

type RawTrendCluster = {
  title: string;
  oneLineSummary: string;
  whyNow: string;
  whyItMatters: string;
  score: number;
  momentum: string;
  category: string;
  evidenceIndices: number[];
};

const COMBINED_JSON_SCHEMA = {
  type: "object",
  properties: {
    selectedIndices: { type: "array", items: { type: "integer" } },
    trends: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          oneLineSummary: { type: "string" },
          whyNow: { type: "string" },
          whyItMatters: { type: "string" },
          score: { type: "integer" },
          momentum: { type: "string" },
          category: { type: "string" },
          evidenceIndices: { type: "array", items: { type: "integer" } },
        },
        required: [
          "title",
          "oneLineSummary",
          "whyNow",
          "whyItMatters",
          "score",
          "momentum",
          "category",
          "evidenceIndices",
        ],
      },
    },
  },
  required: ["selectedIndices", "trends"],
};

function scoreBadge(score: number): string {
  if (score >= 90) return "🔥 Breakout";
  if (score >= 80) return "🚀 Strong";
  return "📈 Emerging";
}

function selectTopTrends(
  raw: RawTrendCluster[],
  candidates: Candidate[],
  recentTitles: Record<Category, Set<string>>,
): TrendCluster[] {
  const passing = raw
    .filter(
      (t) =>
        typeof t.score === "number" &&
        t.score >= 70 &&
        (CATEGORIES as string[]).includes(t.category),
    )
    .sort((a, b) => b.score - a.score);

  // 직전 사이클들에서 이미 그대로 1위권으로 나갔던 제목은 1차 선정에서 제외한다
  // — Gemini가 프롬프트 지시(새 전개 없으면 다른 후보 선택)를 안 지켰을 때의 안전망.
  const isRepeat = (t: RawTrendCluster) =>
    recentTitles[t.category as Category]?.has(normalizeTitle(t.title));

  const perCategoryCount: Partial<Record<Category, number>> = {};
  const selected: RawTrendCluster[] = [];

  for (const t of passing) {
    if (selected.length >= 5) break;
    if (isRepeat(t)) continue;
    const category = t.category as Category;
    const count = perCategoryCount[category] ?? 0;
    if (count < 2) {
      selected.push(t);
      perCategoryCount[category] = count + 1;
    }
  }

  // 반복 제외 때문에 너무 적게 뽑혔으면, 반복이든 카테고리 쏠림이든 일단 채운다
  // (아예 안 보여주는 것보다는 낫다).
  if (selected.length < 3) {
    for (const t of passing) {
      if (selected.length >= 5) break;
      if (!selected.includes(t)) selected.push(t);
    }
  }

  return selected
    .sort((a, b) => b.score - a.score)
    .map((t) => ({
      title: t.title,
      oneLineSummary: t.oneLineSummary,
      whyNow: t.whyNow,
      whyItMatters: t.whyItMatters,
      score: t.score,
      badge: scoreBadge(t.score),
      momentum: (["상승", "유지", "하락"].includes(t.momentum)
        ? t.momentum
        : "유지") as TrendCluster["momentum"],
      category: t.category as Category,
      evidence: t.evidenceIndices
        .map((idx) => candidates[idx])
        .filter((c): c is Candidate => !!c)
        .slice(0, 4)
        .map((c) => ({
          title: c.trend.title,
          source: c.trend.source,
          link: c.trend.link,
        })),
    }));
}

type CombinedResult = { trends: Trend[]; topTrends: TrendCluster[] };

async function runCombinedGemini(
  pool: Record<Category, Trend[]>,
  candidates: Candidate[],
  momentum: Record<Category, MomentumSeries[]>,
  history: TopicHistoryEntry[],
): Promise<CombinedResult> {
  const prompt = `너는 데일리 트렌드 뉴스레터 에디터야. 아래 두 가지 작업을 한 번에 해줘 — ①은 카테고리별 기사 목록용, ②는 "오늘의 트렌드" 분석용이고 서로 별개의 결과물이야.

## ① 카테고리별 기사 선정 (selectedIndices)
아래 카테고리별 포함/제외 기준을 엄격히 적용해서, 오늘의 후보 기사 중 카테고리마다 정확히 ${PER_CATEGORY_COUNT}개씩 골라줘.
제외 기준(단순 실적/인사/주가 변동/보도자료성 기사 등)에 해당하는 기사는 그 카테고리에 후보가 부족해지더라도 절대 고르지 마.

[카테고리별 포함/제외 기준]
${buildCriteriaBlock()}

selectedIndices에는 이렇게 고른 기사들의 번호만 넣어줘(카테고리당 ${PER_CATEGORY_COUNT}개, 총 ${PER_CATEGORY_COUNT * CATEGORIES.length}개 목표).

## ② "오늘의 트렌드" 분석 (trends)
①과는 별도로, 아래 원칙에 따라 "오늘의 트렌드"를 선정해줘. ①에서 고르지 않은 기사도 트렌드 근거로 자유롭게 써도 됨.

[목적]
단순히 오늘 기사가 많이 나온 주제가 아니라, "최근 뉴스에서 반복적으로 나타나면서 앞으로 확산될 가능성이 높은 변화"를 찾는다.

[트렌드 후보 선정 조건]
- 서로 다른 출처에서 2개 이상의 관련 기사가 존재해야 함
- 동일 사건의 단순 반복 보도는 하나로 묶는다
- 단순 뉴스가 아니라 공통적인 "변화 방향"이 존재해야 함
- 최근 관심/언급량이 증가하는 흐름인지 확인
- 산업·기업·소비자에게 영향을 줄 가능성이 있는지 확인
- 향후 다른 분야로 확산될 가능성이 있는지 확인

[트렌드에서 제외할 것] (단, 여러 기업/기관/산업에서 같은 방향의 변화가 동시에 나타나면 예외적으로 인정)
- 단일 기업의 신제품 출시, 단일 기업의 실적 발표, 단일 사건
- 단순 주가 상승/하락, 단순 인사 발표, 단순 정책 발표, 단순 할인/프로모션
- 유명인의 단순 발언, 동일 사건의 언론사 반복 보도

[Trend Cluster 예시]
OpenAI Agent 발표 + Google Agent 확대 + Microsoft Agent 플랫폼 + Anthropic Computer Use
→ "AI Agent가 챗봇에서 실제 업무 수행형 AI로 진화" (개별 뉴스 나열이 아니라 공통된 변화 방향을 제목으로)

[Trend Score 기준 (100점 만점, 배점: 기사/출처 언급량25 + 최근 증가세(모멘텀)20 + 새로운 변화인지20 + 시장 영향력15 + 확산 가능성10 + 지속 가능성10)]
가능한 후보 전부에 대해 점수를 매겨서 반환해줘. 70점 미만이어도 괜찮음(최종 필터링은 내가 코드로 처리함).

[제목 작성 원칙]
기사 제목을 복사하지 말고, "무슨 뉴스가 나왔는가"가 아니라 "어떤 변화가 나타나고 있는가"를 20~35자로 작성.
예) ❌ "OpenAI 새로운 Agent 발표" / ⭕ "AI Agent, 챗봇에서 실제 업무 수행 단계로 진화"

[카테고리별 키워드 모멘텀 참고자료 (최근 7일 일별 구글 뉴스 기사 수 비율, 오래된 날짜부터 오늘 순, 100에 가까울수록 그 기간 내 최고치)]
${buildMomentumBlock(momentum)}

[최근 사이클에서 이미 "오늘의 트렌드"로 다뤘던 주제 (날짜순)]
${buildHistoryBlock(history)}

위 목록과 같은 주제가 이번에도 여전히 가장 중요한 흐름이라면, 그 사이에 실제로 일어난 새로운 전개(수치 변화, 새 사건, 다음 단계 등)를 반영해서 title/oneLineSummary/whyNow/whyItMatters를 갱신해줘 — 제목과 요약을 이전과 거의 동일하게 반복하지 마. 그 사이 눈에 띄는 새 전개가 없다면 그 주제는 후순위로 두고, 대신 다른 후보를 우선해줘.

최대 8개까지 트렌드 후보를 골라서 각각 title(20~35자, 변화 방향 서술), oneLineSummary(변화를 한 문장으로), whyNow(왜 지금 나타난 트렌드인지 2문장), whyItMatters(시장/기업/소비자에게 어떤 의미인지 2~3문장), score(0~100), momentum(상승/유지/하락 중 하나), category(5개 카테고리 중 정확히 하나), evidenceIndices(이 트렌드를 뒷받침하는 후보 기사 번호 2~4개)를 trends에 JSON으로 반환해줘.

## ①·② 공통 후보 기사 목록 (번호) (카테고리) 제목 - 요약 - 출처
${buildCandidateBlock(candidates)}

최종적으로 selectedIndices(①)와 trends(②) 두 필드를 모두 채운 하나의 JSON으로 반환해줘.`;

  const raw = await generateWithGemini(prompt, {
    jsonSchema: COMBINED_JSON_SCHEMA,
  });
  const parsed = JSON.parse(raw) as {
    selectedIndices: number[];
    trends: RawTrendCluster[];
  };

  return {
    trends: pickWithBackfill(parsed.selectedIndices ?? [], pool, candidates),
    topTrends: selectTopTrends(
      parsed.trends ?? [],
      candidates,
      recentTitlesByCategory(history),
    ),
  };
}

// ── 통합 파이프라인 ──

export type DailyAnalysis = {
  trends: Trend[];
  topTrends: TrendCluster[];
  generatedAt: string;
};

// unstable_cache는 이 배포 환경에서 요청 간 재사용이 안 돼(방문마다 Gemini/구글 뉴스를
// 다시 호출) 걷어냄 — cron이 미리 빌드해 Vercel Blob에 저장해두고, 방문자는 그 Blob만
// 읽는 방식으로 대체.
const LAST_GOOD_PATHNAME = "daily-analysis-latest.json";

async function saveAnalysis(analysis: DailyAnalysis) {
  await put(LAST_GOOD_PATHNAME, JSON.stringify(analysis), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

// 방문자용 — Gemini/구글 뉴스를 직접 부르지 않고 cron이 저장해둔 Blob만 읽는다.
export async function getDailyAnalysis(): Promise<DailyAnalysis | null> {
  try {
    const result = await get(LAST_GOOD_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return null;
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as DailyAnalysis;
  } catch (error) {
    console.error("Failed to load daily analysis:", error);
    return null;
  }
}

// cron은 매일 호출되지만(달력 날짜 기반 "3일마다"는 월경계에서 간격이 틀어짐),
// 마지막 성공 생성 후 이만큼 안 지났으면 재생성하지 않고 그대로 둔다 —
// 실제 갱신 주기는 이 값으로만 결정된다.
// 크론은 매일 거의 같은 시각(±몇 분)에 도는데, 정확히 3일로 비교하면 3일째 날엔
// 몇 초 차이로 "아직 안 지남" 판정이 나 하루씩 밀렸다(실제 주기 4일). 3시간 여유를 둬
// 3일째 크론에서 확실히 갱신되게 한다.
const REFRESH_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000 - 3 * 60 * 60 * 1000;

export type RefreshOutcome = {
  analysis: DailyAnalysis;
  // refreshed: 새로 생성·저장 / skipped: 아직 갱신 주기 전 /
  // failed: 생성 실패 → 이전 결과 유지(다음 날 크론이 다시 시도)
  status: "refreshed" | "skipped" | "failed";
  detail?: string;
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// cron 전용 — 실제로 구글 뉴스+Gemini를 호출해 새로 분석하고 Blob에 저장한다.
// Gemini 호출이 실패(할당량 소진 등)해도, 기존에 저장돼 있던 마지막 성공 결과를
// 그대로 유지(덮어쓰지 않음)하고 그 값을 반환한다.
export async function refreshDailyAnalysis(): Promise<RefreshOutcome> {
  const existing = await getDailyAnalysis();
  if (existing) {
    const age = Date.now() - new Date(existing.generatedAt).getTime();
    if (age < REFRESH_INTERVAL_MS) {
      return {
        analysis: existing,
        status: "skipped",
        detail: `last generated ${existing.generatedAt}`,
      };
    }
  }

  let corpus: Awaited<ReturnType<typeof getNewsCorpus>>;
  let history: TopicHistoryEntry[];
  try {
    [corpus, history] = await Promise.all([getNewsCorpus(), getTopicHistory()]);
  } catch (error) {
    if (!existing) throw error;
    console.error("News corpus fetch failed, keeping last-good analysis:", error);
    return {
      analysis: existing,
      status: "failed",
      detail: `news: ${errorMessage(error)}`,
    };
  }
  const [pool, momentum] = await Promise.all([
    getCandidatePool(corpus, 6),
    getMomentumSeries(corpus),
  ]);
  const candidates = buildCandidateList(pool);

  try {
    const combined = await runCombinedGemini(pool, candidates, momentum, history);
    const analysis: DailyAnalysis = {
      trends: combined.trends,
      topTrends: combined.topTrends,
      generatedAt: new Date().toISOString(),
    };
    await saveAnalysis(analysis);
    if (combined.topTrends.length > 0) {
      await appendTopicHistory(history, {
        generatedAt: analysis.generatedAt,
        topics: combined.topTrends.map((t) => ({
          category: t.category,
          title: t.title,
          oneLineSummary: t.oneLineSummary,
        })),
      });
    }
    return {
      analysis,
      status: "refreshed",
      detail: `trends ${analysis.trends.length}, topTrends ${analysis.topTrends.length}`,
    };
  } catch (error) {
    console.error(
      "Combined Gemini curation failed, falling back to last-good analysis:",
      error,
    );
    const detail = `gemini: ${errorMessage(error)}`;
    // 이전에 성공한 분석 결과가 있으면 그걸 그대로 유지.
    const lastGood = await getDailyAnalysis();
    if (lastGood) return { analysis: lastGood, status: "failed", detail };

    // 저장된 결과조차 없을 때만(최초 실행 등) 원문 후보 기사를 그대로 노출하고 저장.
    const fallback: DailyAnalysis = {
      trends: CATEGORIES.flatMap((category) =>
        pool[category].slice(0, PER_CATEGORY_COUNT),
      ),
      topTrends: [],
      generatedAt: new Date().toISOString(),
    };
    await saveAnalysis(fallback);
    return { analysis: fallback, status: "failed", detail };
  }
}
