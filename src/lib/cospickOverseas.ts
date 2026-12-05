import { put, get } from "@vercel/blob";
import { getOverseasDailyChart, KisOverseasDailyBar } from "./kis";
import { sma, rsi, scoreTrend, classifyHolding, SURGE_LIMIT_PCT, CospickSignal } from "./cospick";
import { OVERSEAS_UNIVERSE, OverseasTicker } from "./overseasTickers";

// 국내판과 달리 거래대금·시장분위기 점수는 뺀다 — 해외는 종목군 자체가 고정된 대형주
// 리스트라 거래대금 하한이 의미가 적고, KIS 해외 API에는 지수 일별시세가 없어 코스피/코스닥
// 20일선 같은 시장분위기 점수를 계산할 방법이 없다(분봉 조회만 지원).
const TREND_MAX = 20;
const VOLUME_MAX = 5;
export const OVERSEAS_SCORE_MAX = TREND_MAX + VOLUME_MAX;

const CRASH_LIMIT_PCT = -7; // 당일 -7% 이하 급락 → 주의 종목
// 12/3 추가: 과열 판단(국내판과 같은 값) — 과열 종목은 후보에서 빼고 "대기"로 따로 보여준다.
const RSI_OVERHEAT = 70;
const MA20_GAP_OVERHEAT_PCT = 10;
const WAIT_MAX = 3;

// 12/3 추가: 시장 추세. KIS 해외 API엔 지수 일봉이 없어 지수 추종 ETF로 대신한다
// (QQQ=나스닥100, SPY=S&P500 — SPY는 NYSE Arca 상장이라 거래소 코드 AMS).
export type OverseasMarketStatus = { qqqAboveMa20: boolean; spyAboveMa20: boolean };

async function getOverseasMarketStatus(): Promise<OverseasMarketStatus | null> {
  try {
    const [qqq, spy] = await Promise.all([
      getOverseasDailyChart("NAS", "QQQ", 30),
      getOverseasDailyChart("AMS", "SPY", 30),
    ]);
    if (qqq.length < 20 || spy.length < 20) return null;
    const above = (bars: KisOverseasDailyBar[]) => {
      const closes = bars.map((b) => b.close);
      return closes[closes.length - 1] > sma(closes, 20);
    };
    return { qqqAboveMa20: above(qqq), spyAboveMa20: above(spy) };
  } catch (error) {
    console.error("overseas market status failed:", error);
    return null;
  }
}

// 화면·알림 표기: "Honeywell (산업재)"
function displayName(ticker: OverseasTicker) {
  return `${ticker.name} (${ticker.sector})`;
}
const DISPLAY_NAME_BY_SYMBOL = new Map(OVERSEAS_UNIVERSE.map((t) => [t.symbol, displayName(t)]));

function scoreVolume(volumes: number[]) {
  const reasons: string[] = [];
  let score = 0;
  if (volumes.length >= 21) {
    const todayVolume = volumes[volumes.length - 1];
    const avg20 = sma(volumes.slice(0, -1), 20);
    if (avg20 > 0 && todayVolume >= avg20 * 1.5) {
      score += 5;
      reasons.push("거래량 20일평균 1.5배 이상");
    }
  }
  return { score, reasons };
}

function checkExclusion(changePct: number): string | null {
  if (changePct >= SURGE_LIMIT_PCT) {
    return `당일 +${changePct.toFixed(1)}% 급등 — 단기 과열`;
  }
  if (changePct <= CRASH_LIMIT_PCT) {
    return `당일 ${changePct.toFixed(1)}% 급락 — 악재 가능성`;
  }
  return null;
}

export type OverseasCandidate = {
  symbol: string;
  exchange: string;
  name: string;
  price: number;
  changePct: number;
  trend: number[]; // 최근 20일 종가(스파크라인용)
  score: { trend: number; volume: number; total: number };
  reasons: string[];
  caution?: string;
  signal?: CospickSignal; // 12/3 도입 — 매수/분할매수/대기
  signalLabel?: string;
  overheat?: string; // 과열 사유(있으면 대기)
};

export type OverseasExitItem = {
  symbol: string;
  name: string;
  entryPrice: number;
  currentPrice: number;
  changePct: number;
  action: string;
  sell: boolean;
  heldDays: number; // 최초 추천 이후 지난 거래일 수
};

export type OverseasCospickSnapshot = {
  candidates: OverseasCandidate[];
  exitCheck: OverseasExitItem[];
  scanned: number;
  surgeExcluded?: number; // 당일 급등으로 후보에서 뺀 종목 수(이 필드 도입 전 스냅샷엔 없음)
  waitlist?: OverseasCandidate[]; // 과열로 대기 중인 종목(보유 추적 안 함, 12/3 도입)
  market?: OverseasMarketStatus | null; // QQQ·SPY 20일선 상태(조회 실패 시 null, 12/3 도입)
  generatedAt: string;
};

// 보유 종목 체크에서 같은 일별시세를 재사용할 수 있도록 bars도 함께 반환한다.
async function evaluateTicker(
  ticker: OverseasTicker,
): Promise<{ candidate: OverseasCandidate; bars: KisOverseasDailyBar[] } | null> {
  const bars = await getOverseasDailyChart(ticker.exchange, ticker.symbol, 90);
  if (bars.length < 61) return null;

  const closes = bars.map((b) => b.close);
  const volumes = bars.map((b) => b.volume);
  const latest = bars[bars.length - 1];

  const trend = scoreTrend(closes);
  const volume = scoreVolume(volumes);
  const total = Math.round(trend.score + volume.score);

  const exclusionReason = checkExclusion(latest.changePct);
  const reasons = [...trend.reasons, ...volume.reasons];
  if (exclusionReason) reasons.unshift(`⚠️ ${exclusionReason} — 주의 종목`);

  const rsiValue = rsi(closes);
  const gapPct = (latest.close / sma(closes, 20) - 1) * 100;
  if (rsiValue !== null) reasons.push(`RSI ${rsiValue.toFixed(0)}`);
  reasons.push(`20일선 대비 ${gapPct >= 0 ? "+" : ""}${gapPct.toFixed(1)}%`);
  const overheatReasons: string[] = [];
  if (latest.changePct >= SURGE_LIMIT_PCT) {
    overheatReasons.push(`당일 +${latest.changePct.toFixed(1)}% 급등`);
  }
  if (rsiValue !== null && rsiValue >= RSI_OVERHEAT) overheatReasons.push(`RSI ${rsiValue.toFixed(0)}`);
  if (gapPct >= MA20_GAP_OVERHEAT_PCT) overheatReasons.push(`20일선 대비 +${gapPct.toFixed(1)}% 이격`);

  const candidate: OverseasCandidate = {
    symbol: ticker.symbol,
    exchange: ticker.exchange,
    name: displayName(ticker),
    price: latest.close,
    changePct: latest.changePct,
    trend: closes.slice(-20),
    score: { trend: trend.score, volume: volume.score, total },
    reasons,
    caution: exclusionReason ?? undefined,
    overheat: overheatReasons.length > 0 ? overheatReasons.join(", ") : undefined,
  };
  return { candidate, bars };
}

// ── 보유 종목 추적 — 국내판(cospick.ts)과 같은 규칙: 익절/손절 기준 도달 시 매도, 종가가
// 20일선 위면 홀딩, 이탈하면 매도, 매도 신호 없이 MAX_HOLD_DAYS 거래일이 지나면 기간 만료 매도.
type OverseasPosition = {
  symbol: string;
  name: string;
  entryPrice: number; // 최초 추천 시점 종가(매수가로 가정)
  entryDate: string; // YYYYMMDD — 추천 근거가 된 일봉의 날짜(미국 현지 기준)
};

const OVERSEAS_POSITIONS_PATHNAME = "cospick-overseas-positions.json";

// 파일이 아직 없으면 null(최초 실행 → 직전 스냅샷으로 시드). 조회 오류는 삼키지 않고
// 그대로 던진다 — 빈 목록으로 오인해 추적 중이던 종목을 통째로 잃지 않기 위함.
async function getOverseasPositions(): Promise<OverseasPosition[] | null> {
  const result = await get(OVERSEAS_POSITIONS_PATHNAME, { access: "private" });
  if (!result) return null;
  if (result.statusCode !== 200) throw new Error("overseas positions blob not readable");
  const text = await new Response(result.stream).text();
  return JSON.parse(text) as OverseasPosition[];
}

async function saveOverseasPositions(positions: OverseasPosition[]) {
  await put(OVERSEAS_POSITIONS_PATHNAME, JSON.stringify(positions), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

async function buildOverseasSnapshot(): Promise<{
  snapshot: OverseasCospickSnapshot;
  positions: OverseasPosition[];
}> {
  const market = await getOverseasMarketStatus();
  const evaluated = await Promise.all(
    OVERSEAS_UNIVERSE.map(async (ticker) => {
      try {
        return await evaluateTicker(ticker);
      } catch (error) {
        console.error(`overseas cospick scoring failed for ${ticker.symbol}:`, error);
        return null;
      }
    }),
  );

  const scanned = evaluated.filter((e): e is NonNullable<typeof e> => e !== null);
  // 선정 방식은 그대로(점수순 상위 3개, 급락 주의 종목은 부족할 때만 보충).
  // 12/3부터 과열(당일 +5%↑·RSI 70↑·20일선 이격 10%↑) 종목은 후보 대신 "대기"로 보낸다.
  const all = scanned.map((e) => e.candidate);
  const results = all.filter((c) => !c.overheat);
  const surgeExcluded = all.filter((c) => c.changePct >= SURGE_LIMIT_PCT).length;
  const byScore = (a: OverseasCandidate, b: OverseasCandidate) => b.score.total - a.score.total;
  const clean = results.filter((c) => !c.caution).sort(byScore);
  const risky = results.filter((c) => c.caution).sort(byScore);

  // 시장(QQQ·SPY 둘 다 20일선 위)이 좋으면 매수, 아니면 분할매수. 급락 주의 종목은 항상 분할매수.
  const marketUp = market !== null && market.qqqAboveMa20 && market.spyAboveMa20;
  const marketNote =
    market === null
      ? "시장 데이터 조회 실패"
      : marketUp
        ? "QQQ·SPY 20일선 위"
        : `시장 약세(QQQ 20일선 ${market.qqqAboveMa20 ? "위" : "아래"}, SPY 20일선 ${
            market.spyAboveMa20 ? "위" : "아래"
          })`;
  const candidates = [...clean, ...risky].slice(0, 3).map((c): OverseasCandidate => {
    if (c.caution) {
      return { ...c, signal: "split", signalLabel: `급락 주의 종목 — 분할매수 후보(${marketNote})` };
    }
    return marketUp
      ? { ...c, signal: "buy", signalLabel: `${marketNote} — 매수 후보` }
      : { ...c, signal: "split", signalLabel: `${marketNote} — 분할매수 후보` };
  });
  const waitlist = all
    .filter((c) => c.overheat)
    .sort(byScore)
    .slice(0, WAIT_MAX)
    .map((c): OverseasCandidate => ({
      ...c,
      signal: "wait",
      signalLabel: `과열(${c.overheat}) — 추격 매수 말고 눌림 대기`,
    }));

  // 보유 종목 체크: 추적 중인 종목을, 오늘 스캔에서 이미 받아온 전체 유니버스 일별시세로
  // 재평가한다. 해외는 전일 종가 기준으로만 다루므로(장중 실시간 조회 없음) 국내처럼 별도
  // API 호출이 필요 없다 — 오늘 스캔 데이터를 그대로 재사용.
  const barsBySymbol = new Map(scanned.map((e) => [e.candidate.symbol, e.bars]));

  let positions = await getOverseasPositions();
  if (!positions) {
    const prev = await getOverseasCospickSnapshot();
    positions = (prev?.candidates ?? []).map((c) => {
      // 직전 스냅샷에는 일봉 날짜가 없어, 추천가와 종가가 일치하는 봉을 찾아 추천일로 삼는다.
      const bars = barsBySymbol.get(c.symbol) ?? [];
      const entryBar = [...bars].reverse().find((b) => b.close === c.price) ?? bars[bars.length - 2];
      return { symbol: c.symbol, name: c.name, entryPrice: c.price, entryDate: entryBar?.date ?? "" };
    });
  }

  const kept: OverseasPosition[] = [];
  const soldSymbols = new Set<string>();
  const exitCheck: OverseasExitItem[] = [];
  for (const position of positions) {
    const bars = barsBySymbol.get(position.symbol);
    if (!bars) {
      // 이번 스캔에서 시세 조회가 실패한 종목 — 목록에 남겨 다음 실행에서 재평가.
      kept.push(position);
      continue;
    }
    const price = bars[bars.length - 1].close;
    const ma20 = sma(
      bars.map((b) => b.close),
      20,
    );
    const heldDays = bars.filter((b) => b.date > position.entryDate).length;
    const pct = ((price - position.entryPrice) / position.entryPrice) * 100;
    const verdict = classifyHolding(price, position.entryPrice, ma20, heldDays);
    exitCheck.push({
      symbol: position.symbol,
      // 섹터 표기 도입(12/5) 전에 담긴 종목도 새 이름으로 보이게 유니버스에서 다시 찾는다
      name: DISPLAY_NAME_BY_SYMBOL.get(position.symbol) ?? position.name,
      entryPrice: position.entryPrice,
      currentPrice: price,
      changePct: Math.round(pct * 100) / 100,
      heldDays,
      ...verdict,
    });
    if (verdict.sell) soldSymbols.add(position.symbol);
    else kept.push(position);
  }
  // 알림/화면에서 매도 종목이 먼저 보이도록 정렬
  exitCheck.sort((a, b) => Number(b.sell) - Number(a.sell));

  // 이미 추적 중인 종목이 다시 추천되면 최초 추천가/추천일을 유지한다. 방금 매도 판정한
  // 종목은 같은 실행에서 다시 담지 않는다(다음 실행에서도 여전히 후보면 그때 새로 담긴다).
  const heldSymbols = new Set(kept.map((p) => p.symbol));
  const added = candidates
    .filter((c) => !heldSymbols.has(c.symbol) && !soldSymbols.has(c.symbol))
    .map((c) => {
      const bars = barsBySymbol.get(c.symbol) ?? [];
      return {
        symbol: c.symbol,
        name: c.name,
        entryPrice: c.price,
        entryDate: bars[bars.length - 1]?.date ?? "",
      };
    });

  return {
    snapshot: {
      candidates,
      exitCheck,
      scanned: OVERSEAS_UNIVERSE.length,
      surgeExcluded,
      waitlist,
      market,
      generatedAt: new Date().toISOString(),
    },
    positions: [...kept, ...added],
  };
}

const OVERSEAS_SNAPSHOT_PATHNAME = "cospick-overseas-snapshot-latest.json";

async function saveOverseasSnapshot(snapshot: OverseasCospickSnapshot) {
  await put(OVERSEAS_SNAPSHOT_PATHNAME, JSON.stringify(snapshot), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

// 방문자용 — KIS를 직접 부르지 않고 cron이 미리 저장해둔 Blob만 읽는다.
export async function getOverseasCospickSnapshot(): Promise<OverseasCospickSnapshot | null> {
  try {
    const result = await get(OVERSEAS_SNAPSHOT_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return null;
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as OverseasCospickSnapshot;
  } catch (error) {
    console.error("Failed to load overseas cospick snapshot:", error);
    return null;
  }
}

// cron 전용 — 실제로 KIS를 호출해 새로 스캔하고 Blob에 저장한다.
export async function refreshOverseasCospickSnapshot(): Promise<OverseasCospickSnapshot> {
  const { snapshot, positions } = await buildOverseasSnapshot();
  await saveOverseasSnapshot(snapshot);
  await saveOverseasPositions(positions);
  await appendOverseasCospickHistory(snapshot);
  return snapshot;
}

// ── 1주일 기록용 히스토리 (전일 종가 스캔 결과를 날짜별로 최대 7일 보관) ──────
export type OverseasCospickHistoryEntry = {
  date: string; // YYYY-MM-DD (한국시간 기준)
  generatedAt: string;
  candidates: {
    symbol: string;
    exchange: string;
    name: string;
    price: number;
    changePct: number;
    score: number;
  }[];
};

const OVERSEAS_HISTORY_PATHNAME = "cospick-overseas-history.json";
const OVERSEAS_HISTORY_DAYS = 7;

function toKstDateKey(iso: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date(iso));
}

async function getOverseasCospickHistoryRaw(): Promise<OverseasCospickHistoryEntry[]> {
  try {
    const result = await get(OVERSEAS_HISTORY_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return [];
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as OverseasCospickHistoryEntry[];
  } catch (error) {
    console.error("Failed to load overseas cospick history:", error);
    return [];
  }
}

// 같은 날짜에 여러 번 실행돼도(재배포 등) 그날 기록은 마지막 결과로 덮어쓴다.
// 배포 직후 1회성 백필 스크립트에서도 재사용할 수 있도록 export.
export async function appendOverseasCospickHistory(snapshot: OverseasCospickSnapshot) {
  const existing = await getOverseasCospickHistoryRaw();
  const date = toKstDateKey(snapshot.generatedAt);
  const entry: OverseasCospickHistoryEntry = {
    date,
    generatedAt: snapshot.generatedAt,
    candidates: snapshot.candidates.map((c) => ({
      symbol: c.symbol,
      exchange: c.exchange,
      name: c.name,
      price: c.price,
      changePct: c.changePct,
      score: c.score.total,
    })),
  };
  const updated = [...existing.filter((e) => e.date !== date), entry]
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, OVERSEAS_HISTORY_DAYS);
  await put(OVERSEAS_HISTORY_PATHNAME, JSON.stringify(updated), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

// 방문자용 — Blob만 읽는다.
export async function getOverseasCospickHistory(): Promise<OverseasCospickHistoryEntry[]> {
  return getOverseasCospickHistoryRaw();
}
