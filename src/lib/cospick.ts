import { put, get } from "@vercel/blob";
import {
  getVolumeRankUniverse,
  getMarketCapUniverse,
  getIndexStatus,
  getDailyChart,
  getDailyChartWithPrice,
  KisIndexStatus,
  KisVolumeRankItem,
} from "./kis";

// ── 1단계 스코어링 범위 ──────────────────────────────────────────────
// 원 설계는 A(추세 20)+B(거래량 20, 수급 포함)+C(당일 장중흐름 25)+D(뉴스 20)+E(시장분위기 15) = 100점.
// 이번 단계에서는 일별 시세로 계산 가능한 것만 반영:
//   A 추세(20) 전부, B 거래량 중 수급 제외 2개 항목(10/20), E 시장분위기 중 지수 20일선(5/15)
// → 1단계 만점은 35점. 수급/장중분봉/뉴스는 2단계에서 추가 예정.
// 12/3: 모멘텀(RSI 건전 구간 5점)을 더해 만점 40점.
const TREND_MAX = 20;
const VOLUME_MAX = 10;
const MOMENTUM_MAX = 5;
const MARKET_MOOD_MAX = 5;
export const COSPICK_SCORE_MAX = TREND_MAX + VOLUME_MAX + MOMENTUM_MAX + MARKET_MOOD_MAX;

// 종목별 신호 판정 기준
const RSI_OVERHEAT = 70; // 이상이면 과열 → 추격 매수 대신 대기
const RSI_WEAK = 45; // 미만이면 20일선 위라도 힘이 약함 → 대기
const MA20_GAP_OVERHEAT_PCT = 10; // 20일선 대비 이격 +10% 이상 → 과열
const BREAKOUT_LOOKBACK = 3; // 최근 3거래일 안에 20일선을 상향 돌파했으면 "돌파 초기"
const BREAKOUT_VOLUME_RATIO = 1.0; // 돌파일 거래량이 20일 평균 이상이면 돌파로 인정
const BREAKOUT_SURGE_LIMIT_PCT = 15; // 돌파 종목은 당일 +15% 미만까지 과열로 보지 않음
// 60일선 터치 후 반등(12/5, 20일선 터치에서 교체): 최근 2거래일 안에 저가가 60일선 +3% 이내까지
// 내려왔다가 종가는 60일선 위로 지지됐고, 60일선이 우상향이며, 이틀 연속 상승 + 당일 거래량이
// 20일 평균 이상인 종목. 20일선 아래여도 인정하는 대신 이 종목들은 매도 기준을 20일선이 아닌
// 60일선 이탈로 본다. 눌림 구간이라 RSI는 45 대신 40까지 허용한다.
// (당일 상승만 보던 1차안은 60일선 근처에서 횡보하는 종목(KT&G)이 같은 신호를 반복해 강화함)
const TOUCH_LOOKBACK = 2;
const TOUCH_BAND_PCT = 3; // 12/5 사용자 요청으로 1% → 3%
const TOUCH_RSI_MIN = 40;
const TOUCH_VOLUME_RATIO = 1.0;
const PICKS_PER_MARKET = 3;
const WAIT_PER_MARKET = 3;
// 코스피는 시총 상위 50위 안에서만 고른다(12/5 사용자 요청). 코스닥은 기존대로 거래대금 상위 15개.
const KOSPI_MARKET_CAP_TOP = 50;

const TRADING_VALUE_MIN = 30_000_000_000; // 300억: 이 미만이면 매수금지
const TRADING_VALUE_GOOD = 100_000_000_000; // 1,000억: B 거래대금 가점 기준
// 당일 +5% 이상 급등 → 매수금지. 원래 +15%였으나 거래대금 상위 유니버스 특성상 당일 +6~14%
// 오른 종목이 계속 추천돼 고점 추격 매수가 되던 문제로 낮춤(해외판도 같은 값 사용).
export const SURGE_LIMIT_PCT = 5;
const CRASH_LIMIT_PCT = -7; // 당일 -7% 이하 급락 → 매수금지

// 통화 무관 순수 함수라 해외판(cospickOverseas.ts)에서도 그대로 재사용한다.
export function sma(values: number[], period: number) {
  const slice = values.slice(-period);
  if (slice.length === 0) return 0;
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

export function scoreTrend(closes: number[]) {
  const reasons: string[] = [];
  let score = 0;

  if (closes.length < 61) {
    return { score: 0, reasons: ["일별 시세 데이터 부족(60일 미만)"] };
  }

  const last = closes[closes.length - 1];
  const ma20Now = sma(closes, 20);
  const ma20FiveDaysAgo = sma(closes.slice(0, -5), 20);
  const ma60 = sma(closes, 60);
  const close5DaysAgo = closes[closes.length - 6];

  if (ma20Now > ma20FiveDaysAgo) {
    score += 5;
    reasons.push("20일선 우상향");
  }
  if (last > ma60) {
    score += 5;
    reasons.push("60일선 위");
  }
  if (last > ma20Now) {
    score += 5;
    reasons.push("종가 20일선 위");
  }

  const return5d = (last / close5DaysAgo - 1) * 100;
  if (return5d >= 3 && return5d <= 10) {
    score += 5;
    reasons.push(`최근 5일 수익률 +${return5d.toFixed(1)}%`);
  }

  return { score, reasons };
}

// Wilder 방식 RSI(14). 데이터가 부족하면 null.
export function rsi(closes: number[], period = 14): number | null {
  if (closes.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function trendSignals(closes: number[], volumes: number[], lows: number[]) {
  const last = closes[closes.length - 1];
  const ma20Now = sma(closes, 20);
  const aboveMa20 = last > ma20Now;
  const ma60Now = sma(closes, 60);
  const aboveMa60 = last > ma60Now;
  // k거래일 전 봉의 저가가 그날 60일선 +3% 이내까지 내려왔는지(종가는 60일선 위 유지)
  let touch60DaysAgo: number | null = null;
  if (aboveMa60) {
    for (let k = 0; k < TOUCH_LOOKBACK; k++) {
      const end = closes.length - k;
      const ma = sma(closes.slice(0, end), 60);
      if (closes[end - 1] > ma && lows[end - 1] <= ma * (1 + TOUCH_BAND_PCT / 100)) {
        touch60DaysAgo = k;
        break;
      }
    }
  }
  // k거래일 전 종가가 그때의 20일선 아래였는지
  const wasBelowMa20 = (k: number) => {
    const past = closes.slice(0, closes.length - k);
    return past[past.length - 1] <= sma(past, 20);
  };
  let breakoutDaysAgo: number | null = null;
  if (aboveMa20) {
    for (let k = 1; k <= BREAKOUT_LOOKBACK; k++) {
      if (wasBelowMa20(k)) {
        breakoutDaysAgo = k - 1; // 0 = 오늘 돌파
        break;
      }
    }
  }
  const avgVolume20 = sma(volumes.slice(0, -1), 20);
  // 돌파한 그날의 거래량(직전 20일 평균 대비). 돌파 다음날 거래량이 줄어도 돌파 자체는 인정.
  let breakoutVolumeRatio = 0;
  if (breakoutDaysAgo !== null) {
    const j = volumes.length - 1 - breakoutDaysAgo;
    const avg = sma(volumes.slice(0, j), 20);
    breakoutVolumeRatio = avg > 0 ? volumes[j] / avg : 0;
  }
  return {
    aboveMa20,
    aboveMa60,
    ma20Rising: ma20Now > sma(closes.slice(0, -5), 20),
    ma60Rising: ma60Now > sma(closes.slice(0, -5), 60),
    ma20GapPct: (last / ma20Now - 1) * 100,
    breakoutDaysAgo,
    breakoutVolumeRatio,
    touch60DaysAgo,
    // 전일 종가가 그 전날보다 올랐는지(60일선 터치 반등을 "이틀 연속 상승"으로 확인)
    prevDayUp: closes[closes.length - 2] > closes[closes.length - 3],
    rsi: rsi(closes),
    volumeRatio: avgVolume20 > 0 ? volumes[volumes.length - 1] / avgVolume20 : 0,
    return20d: (last / closes[closes.length - 21] - 1) * 100,
  };
}

function scoreMomentum(rsiValue: number | null) {
  if (rsiValue === null) return { score: 0, reasons: [] as string[] };
  if (rsiValue >= 50 && rsiValue < RSI_OVERHEAT) {
    return { score: MOMENTUM_MAX, reasons: [`RSI ${rsiValue.toFixed(0)} — 건전한 상승 탄력`] };
  }
  return { score: 0, reasons: [`RSI ${rsiValue.toFixed(0)}`] };
}

export type CospickSignal = "buy" | "split" | "wait";

// 시장 추세와 종목 신호를 분리해서 판정한다. 시장이 약해도 종목 자체 상승 추세가 확인되면
// 후보로 올리되, 시장 약세일 땐 한 번에 사지 말고 분할매수로 낮춘다.
// 20일선 아래 종목은 null(보유 규칙상 다음 실행에 바로 매도되므로 추천하지 않음).
// 단, 60일선 터치 후 반등 종목은 예외 — 매도 기준을 60일선 이탈로 따로 추적한다.
function classifySignal(
  s: ReturnType<typeof trendSignals>,
  changePct: number,
  indexAboveMa20: boolean,
): { signal: CospickSignal; label: string; touch60?: boolean } | null {
  const touch60 =
    s.touch60DaysAgo !== null &&
    s.ma60Rising &&
    changePct > 0 &&
    s.prevDayUp &&
    s.volumeRatio >= TOUCH_VOLUME_RATIO &&
    (s.rsi ?? 50) >= TOUCH_RSI_MIN;
  if (!s.aboveMa20 && !touch60) return null;

  // 20일선 돌파 초기(최근 3거래일 내, 돌파일 거래량 평균 이상). 돌파일은 보통 크게 오르는
  // 날이라 일반 급등 기준(+5%)을 그대로 쓰면 돌파 종목을 전부 놓친다(11/30 일제 돌파 때
  // 실제로 그랬음). 그래서 돌파 종목은 +15% 미만이면 과열로 보지 않는다. 대신 20일선에서
  // 10% 이상 벌어졌거나 RSI 70 이상이면 이미 늦은 것으로 보고 대기.
  const breakout =
    s.breakoutDaysAgo !== null && s.breakoutVolumeRatio >= BREAKOUT_VOLUME_RATIO;
  const surgeLimit = breakout ? BREAKOUT_SURGE_LIMIT_PCT : SURGE_LIMIT_PCT;

  const overheatReasons: string[] = [];
  if (changePct >= surgeLimit) overheatReasons.push(`당일 +${changePct.toFixed(1)}% 급등`);
  if (s.rsi !== null && s.rsi >= RSI_OVERHEAT) overheatReasons.push(`RSI ${s.rsi.toFixed(0)}`);
  if (s.ma20GapPct >= MA20_GAP_OVERHEAT_PCT) {
    overheatReasons.push(`20일선 대비 +${s.ma20GapPct.toFixed(1)}% 이격`);
  }
  if (overheatReasons.length > 0) {
    return { signal: "wait", label: `과열(${overheatReasons.join(", ")}) — 추격 매수 말고 눌림 대기` };
  }

  const confirmedUptrend = s.aboveMa60 && s.ma20Rising && (s.rsi ?? 50) >= RSI_WEAK;

  if (breakout) {
    const when = s.breakoutDaysAgo === 0 ? "오늘" : `${s.breakoutDaysAgo}일 전`;
    const vol = `거래량 ${s.breakoutVolumeRatio.toFixed(1)}배`;
    return confirmedUptrend && indexAboveMa20
      ? { signal: "buy", label: `${when} 20일선 돌파(${vol}), 상승 추세 — 매수 후보` }
      : { signal: "split", label: `${when} 20일선 돌파(${vol}) 추세 초기 — 분할매수 후보` };
  }
  // 60일선 터치 후 반등. 우상향 중인 60일선까지 눌렸다가 거래량을 동반해 이틀 연속 오르는 자리.
  if (touch60) {
    const when = s.touch60DaysAgo === 0 ? "오늘" : "어제";
    const rebound = `${when} 60일선 터치 후 이틀 연속 반등(거래량 ${s.volumeRatio.toFixed(1)}배)`;
    return indexAboveMa20
      ? { signal: "buy", label: `${rebound} — 매수 후보`, touch60 }
      : { signal: "split", label: `${rebound}, 시장은 약세 — 분할매수 후보`, touch60 };
  }
  if (confirmedUptrend) {
    return indexAboveMa20
      ? { signal: "buy", label: "상승 추세 확인 — 매수 후보" }
      : { signal: "split", label: "종목 상승 추세 확인, 시장은 약세 — 분할매수 후보" };
  }

  const missing: string[] = [];
  if (!s.aboveMa60) missing.push("60일선 아래");
  if (!s.ma20Rising) missing.push("20일선 하향/횡보");
  if (s.rsi !== null && s.rsi < RSI_WEAK) missing.push(`RSI ${s.rsi.toFixed(0)} 약함`);
  if (s.breakoutDaysAgo !== null) missing.push("돌파 거래량 부족");
  return { signal: "wait", label: `추세 불확실(${missing.join(", ")}) — 확인 후 대기` };
}

function scoreVolume(volumes: number[], tradingValue: number) {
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

  if (tradingValue >= TRADING_VALUE_GOOD) {
    score += 5;
    reasons.push("거래대금 1,000억 이상");
  }

  return { score, reasons };
}

function scoreMarketMood(kospiAbove: boolean, kosdaqAbove: boolean) {
  const reasons: string[] = [];
  let score = 0;
  if (kospiAbove && kosdaqAbove) {
    score = 5;
    reasons.push("코스피·코스닥 모두 20일선 위");
  } else if (kospiAbove || kosdaqAbove) {
    score = 2.5;
    reasons.push(`${kospiAbove ? "코스피" : "코스닥"}만 20일선 위`);
  } else {
    reasons.push("코스피·코스닥 모두 20일선 아래");
  }
  return { score, reasons };
}

// 급등은 제외가 아니라 "과열 → 대기" 신호로 처리한다(classifySignal).
function checkExclusion(item: KisVolumeRankItem): string | null {
  if (item.changePct <= CRASH_LIMIT_PCT) {
    return `당일 ${item.changePct.toFixed(1)}% 급락 — 악재 가능성`;
  }
  if (item.tradingValue < TRADING_VALUE_MIN) {
    return "거래대금 300억 미만 — 유동성 부족";
  }
  return null;
}

function formatEok(won: number) {
  return `${Math.round(won / 100_000_000).toLocaleString("ko-KR")}억`;
}

export type CospickCandidate = {
  code: string;
  name: string;
  market: "코스피" | "코스닥";
  price: number;
  changePct: number;
  tradingValueLabel: string;
  trend: number[]; // 최근 20일 종가(스파크라인용)
  score: { trend: number; volume: number; momentum?: number; marketMood: number; total: number };
  reasons: string[];
  caution?: string; // 예전 스냅샷 호환용(급락/유동성 부족 주의 종목)
  signal?: CospickSignal; // 12/3 도입 — 매수/분할매수/대기
  signalLabel?: string;
  breakout?: boolean; // 최근 3거래일 내 거래량 동반 20일선 돌파
  touch?: boolean; // 60일선 터치 후 반등 — 보유 시 매도 기준이 60일선 이탈
};

export type CospickSnapshot = {
  candidates: CospickCandidate[]; // 매수·분할매수 후보(보유 추적 대상)
  watchlist?: CospickCandidate[]; // 대기 종목: 20일선 위지만 과열·추세 불확실(보유 추적 안 함)
  scanned: number;
  evaluated?: number; // 차트 조회에 성공한 종목 수(0이면 스캔 실패, 도입 전 스냅샷엔 없음)
  surgeExcluded?: number; // 당일 급등으로 후보에서 뺀 종목 수(이 필드 도입 전 스냅샷엔 없음)
  marketMood: { kospiAboveMa20: boolean; kosdaqAboveMa20: boolean };
  generatedAt: string;
};

type EvaluatedCandidate = {
  candidate: CospickCandidate;
  signals: ReturnType<typeof trendSignals>;
};

// 장중(09:00~15:30 KST) 실행이면 오늘 봉 거래량이 아직 일부만 쌓인 상태라, 경과 시간 비율로
// 하루치를 환산한다. 안 그러면 09시대 실행에선 거래량 조건(돌파·1.5배)이 사실상 항상 실패한다.
function projectTodayVolume(bars: { date: string; volume: number }[]): number[] {
  const volumes = bars.map((b) => b.volume);
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const today = kst.toISOString().slice(0, 10).replace(/-/g, "");
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes() - 9 * 60;
  const last = bars[bars.length - 1];
  if (!last || last.date !== today || minutes <= 0 || minutes >= 390) return volumes;
  volumes[volumes.length - 1] = last.volume * (390 / Math.max(minutes, 15));
  return volumes;
}

// 제외 대상 종목도 차트 데이터가 있으면 평가 결과를 반환한다(null은 데이터 조회 실패만).
async function evaluateCandidate(
  item: KisVolumeRankItem,
  market: "코스피" | "코스닥",
  mood: ReturnType<typeof scoreMarketMood>,
  index: KisIndexStatus,
): Promise<EvaluatedCandidate | null> {
  const chart = await getDailyChart(item.code, 90);
  if (chart.length < 61) return null;

  const closes = chart.map((d) => d.close);
  const volumes = projectTodayVolume(chart);
  const signals = trendSignals(
    closes,
    volumes,
    chart.map((d) => d.low),
  );

  const trend = scoreTrend(closes);
  const volume = scoreVolume(volumes, item.tradingValue);
  const momentum = scoreMomentum(signals.rsi);
  const total = Math.round(trend.score + volume.score + momentum.score + mood.score);

  const exclusionReason = checkExclusion(item);
  const verdict = exclusionReason ? null : classifySignal(signals, item.changePct, index.aboveMa20);

  const reasons = [...trend.reasons, ...volume.reasons, ...momentum.reasons];
  if (index.return20d !== null) {
    const stronger = signals.return20d > index.return20d;
    reasons.push(
      `20일 수익률 ${formatPct(signals.return20d)} (${market} ${formatPct(index.return20d)}) — 지수보다 ${
        stronger ? "강함" : "약함"
      }`,
    );
  }
  reasons.push(...mood.reasons);

  return {
    candidate: {
      code: item.code,
      name: item.name,
      market,
      price: item.price,
      changePct: item.changePct,
      tradingValueLabel: formatEok(item.tradingValue),
      trend: closes.slice(-20),
      score: {
        trend: trend.score,
        volume: volume.score,
        momentum: momentum.score,
        marketMood: mood.score,
        total,
      },
      reasons,
      caution: exclusionReason ?? undefined,
      signal: verdict?.signal,
      signalLabel: verdict?.label,
      breakout:
        signals.breakoutDaysAgo !== null && signals.breakoutVolumeRatio >= BREAKOUT_VOLUME_RATIO,
      touch: verdict?.touch60 ?? false,
    },
    signals,
  };
}

function formatPct(value: number) {
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

const SIGNAL_RANK: Record<CospickSignal, number> = { buy: 0, split: 1, wait: 2 };

// 시장별 스크리닝(12/3 개편). 예전엔 지수가 20일선 아래면 종목과 상관없이 매수 후보를 비웠는데
// (11/1), 그러면 개별 종목이 20일선을 뚫고 올라와도 "현금 보유"만 떠서 기회를 다 놓쳤다.
// 이제 시장 추세는 "얼마나 공격적으로 살지"만 정하고, 종목 선정은 종목 자체 신호로 한다.
//  - 매수: 20·60일선 위 + 20일선 우상향 + RSI 45~70 + 과열 아님, 지수도 20일선 위
//  - 분할매수: 위 조건인데 지수가 20일선 아래 / 또는 최근 3일 내 20일선 거래량 동반 돌파
//  - 60일선 터치 후 반등(12/5): 60일선 우상향 + 최근 2일 내 60일선 +3%까지 눌림 + 이틀 연속 상승·거래량
//    평균 이상 → 지수 위면 매수, 아래면 분할(20일선 아래여도 인정, 매도는 60일선 이탈 기준)
//  - 대기: 20일선 위지만 과열(급등·RSI 70↑·이격 10%↑)이거나 추세 불확실 — 추격 매수 금지
// 매수·분할매수는 시장별 상위 3개를 보유 추적하고, 대기는 화면/알림에만 표시한다.
async function pickMarketCandidates(
  universe: KisVolumeRankItem[],
  market: "코스피" | "코스닥",
  mood: ReturnType<typeof scoreMarketMood>,
  index: KisIndexStatus,
): Promise<{
  picks: CospickCandidate[];
  watchlist: CospickCandidate[];
  evaluated: number;
  surgeExcluded: number;
}> {
  const evaluated = await Promise.all(
    universe.map(async (item) => {
      try {
        return await evaluateCandidate(item, market, mood, index);
      } catch (error) {
        console.error(`cospick scoring failed for ${item.code}:`, error);
        return null;
      }
    }),
  );

  const scored = evaluated.filter((e): e is EvaluatedCandidate => e !== null);
  const surgeExcluded = scored.filter((e) => e.candidate.changePct >= SURGE_LIMIT_PCT).length;
  const ranked = scored
    .map((e) => e.candidate)
    .filter((c) => c.signal)
    .sort(
      (a, b) =>
        SIGNAL_RANK[a.signal!] - SIGNAL_RANK[b.signal!] ||
        Number(!!b.breakout) - Number(!!a.breakout) ||
        Number(!!b.touch) - Number(!!a.touch) ||
        b.score.total - a.score.total,
    );

  return {
    evaluated: scored.length,
    surgeExcluded,
    picks: ranked.filter((c) => c.signal !== "wait").slice(0, PICKS_PER_MARKET),
    watchlist: ranked.filter((c) => c.signal === "wait").slice(0, WAIT_PER_MARKET),
  };
}

// 코스피(시총 상위 50)/코스닥(거래대금 상위 15)을 각각 스캔해 3개씩(총 최대 6개) 후보를 뽑는다 — 통합 순위로 뽑으면
// 거래대금이 큰 코스피가 코스닥 종목을 밀어내던 문제의 수정.
export async function buildCospickSnapshot(): Promise<CospickSnapshot> {
  const [kospiUniverse, kosdaqUniverse, kospiIndex, kosdaqIndex] = await Promise.all([
    getMarketCapUniverse(KOSPI_MARKET_CAP_TOP, "0001"),
    getVolumeRankUniverse(15, "1001"),
    getIndexStatus("0001"),
    getIndexStatus("1001"),
  ]);

  const mood = scoreMarketMood(kospiIndex.aboveMa20, kosdaqIndex.aboveMa20);

  const [kospi, kosdaq] = await Promise.all([
    pickMarketCandidates(kospiUniverse, "코스피", mood, kospiIndex),
    pickMarketCandidates(kosdaqUniverse, "코스닥", mood, kosdaqIndex),
  ]);

  return {
    candidates: [...kospi.picks, ...kosdaq.picks],
    watchlist: [...kospi.watchlist, ...kosdaq.watchlist],
    scanned: kospiUniverse.length + kosdaqUniverse.length,
    evaluated: kospi.evaluated + kosdaq.evaluated,
    surgeExcluded: kospi.surgeExcluded + kosdaq.surgeExcluded,
    marketMood: { kospiAboveMa20: kospiIndex.aboveMa20, kosdaqAboveMa20: kosdaqIndex.aboveMa20 },
    generatedAt: new Date().toISOString(),
  };
}

const SNAPSHOT_PATHNAME = "cospick-snapshot-latest.json";

async function saveSnapshot(snapshot: CospickSnapshot) {
  await put(SNAPSHOT_PATHNAME, JSON.stringify(snapshot), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

// 방문자용 — KIS를 직접 부르지 않고 cron이 미리 저장해둔 Blob만 읽는다.
// (unstable_cache는 이 배포 환경에서 요청 간 재사용이 안 돼 매번 KIS를 다시 호출하는
// 문제가 있어 걷어냄 — Blob 직접 읽기로 대체)
export async function getCospickSnapshot(): Promise<CospickSnapshot | null> {
  try {
    const result = await get(SNAPSHOT_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return null;
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as CospickSnapshot;
  } catch (error) {
    console.error("Failed to load cospick snapshot:", error);
    return null;
  }
}

// cron 전용 — 실제로 KIS를 호출해 새로 스캔하고 Blob에 저장한다.
// 실패 시 기존에 저장돼 있던 마지막 성공 스냅샷을 그대로 유지(덮어쓰지 않음).
async function refreshCospickSnapshot(): Promise<CospickSnapshot> {
  const snapshot = await buildCospickSnapshot();
  await saveSnapshot(snapshot);
  await appendCospickHistory(snapshot);
  return snapshot;
}

// ── 1주일 기록용 히스토리 (14시 30분 스캔 결과를 날짜별로 최대 7일 보관) ──────
export type CospickHistoryEntry = {
  date: string; // YYYY-MM-DD (한국시간 기준)
  generatedAt: string;
  candidates: { code: string; name: string; price: number; changePct: number; score: number }[];
};

const HISTORY_PATHNAME = "cospick-history.json";
const HISTORY_DAYS = 7;

function toKstDateKey(iso: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date(iso));
}

async function getCospickHistoryRaw(): Promise<CospickHistoryEntry[]> {
  try {
    const result = await get(HISTORY_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return [];
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as CospickHistoryEntry[];
  } catch (error) {
    console.error("Failed to load cospick history:", error);
    return [];
  }
}

// 같은 날짜에 여러 번 실행돼도(재배포 등) 그날 기록은 마지막 결과로 덮어쓴다.
// 배포 직후 1회성 백필 스크립트에서도 재사용할 수 있도록 export.
export async function appendCospickHistory(snapshot: CospickSnapshot) {
  const existing = await getCospickHistoryRaw();
  const date = toKstDateKey(snapshot.generatedAt);
  const entry: CospickHistoryEntry = {
    date,
    generatedAt: snapshot.generatedAt,
    candidates: snapshot.candidates.map((c) => ({
      code: c.code,
      name: c.name,
      price: c.price,
      changePct: c.changePct,
      score: c.score.total,
    })),
  };
  const updated = [...existing.filter((e) => e.date !== date), entry]
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, HISTORY_DAYS);
  await put(HISTORY_PATHNAME, JSON.stringify(updated), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

// 방문자용 — Blob만 읽는다.
export async function getCospickHistory(): Promise<CospickHistoryEntry[]> {
  return getCospickHistoryRaw();
}

// ── 보유 종목 추적 (추천 종목을 매도 신호가 날 때까지 매번 매도/홀딩으로 판정) ──
// 매수 후보는 스캔할 때마다 바뀌므로, 한 번 추천된 종목은 별도 목록(positions)에 담아두고
// 이후 매 실행마다 다시 평가한다. 기준은 추세: 현재가가 20일선 위면 홀딩, 이탈하면 매도.
// 매도 신호 없이 MAX_HOLD_DAYS 거래일이 지나면 기간 만료로 매도 처리해 목록에서 뺀다.
// 추천가 대비 수익률이 TAKE_PROFIT_PCT 이상이면 익절, STOP_LOSS_PCT 이하이면 손절이 추세보다 우선.
export const MAX_HOLD_DAYS = 5;
export const TAKE_PROFIT_PCT = 5;
export const STOP_LOSS_PCT = -3;

export type ExitCheckItem = {
  code: string;
  name: string;
  entryPrice: number;
  currentPrice: number;
  changePct: number;
  action: string;
  sell: boolean;
  heldDays: number; // 최초 추천 이후 지난 거래일 수
};

// 통화 무관 순수 함수라 해외판(cospickOverseas.ts)에서도 그대로 재사용한다.
// exitMa/exitMaPeriod: 이탈 판정 이동평균(기본 20일선, 60일선 터치로 산 종목은 60일선).
export function classifyHolding(
  price: number,
  entryPrice: number,
  exitMa: number,
  heldDays: number,
  exitMaPeriod: 20 | 60 = 20,
) {
  const pct = ((price - entryPrice) / entryPrice) * 100;
  if (pct >= TAKE_PROFIT_PCT) return { sell: true, action: `🔴 익절 (+${TAKE_PROFIT_PCT}% 도달)` };
  if (pct <= STOP_LOSS_PCT) return { sell: true, action: `🔴 손절 (${STOP_LOSS_PCT}% 이탈)` };
  if (price < exitMa) return { sell: true, action: `🔴 매도 (${exitMaPeriod}일선 이탈)` };
  if (heldDays >= MAX_HOLD_DAYS) {
    return { sell: true, action: `🔴 매도 (${MAX_HOLD_DAYS}거래일 경과)` };
  }
  return {
    sell: false,
    action: heldDays === 0 ? "🔵 홀딩 (당일 추천)" : `🔵 홀딩 (${heldDays}일차)`,
  };
}

type CospickPosition = {
  code: string;
  name: string;
  entryPrice: number; // 최초 추천 시점 스캔가(매수가로 가정)
  entryDate: string; // YYYYMMDD (한국시간 기준)
  exitMa?: 60; // 60일선 터치 후 반등으로 담은 종목(12/5~) — 20일선 대신 60일선 이탈로 매도
};

const POSITIONS_PATHNAME = "cospick-positions.json";

function toKstYyyymmdd(iso: string) {
  return toKstDateKey(iso).replace(/-/g, "");
}

// 파일이 아직 없으면 null(최초 실행 → 직전 스냅샷으로 시드). 조회 오류는 삼키지 않고
// 그대로 던진다 — 빈 목록으로 오인해 추적 중이던 종목을 통째로 잃지 않기 위함.
async function getPositions(): Promise<CospickPosition[] | null> {
  const result = await get(POSITIONS_PATHNAME, { access: "private" });
  if (!result) return null;
  if (result.statusCode !== 200) throw new Error("cospick positions blob not readable");
  const text = await new Response(result.stream).text();
  return JSON.parse(text) as CospickPosition[];
}

async function savePositions(positions: CospickPosition[]) {
  await put(POSITIONS_PATHNAME, JSON.stringify(positions), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

async function evaluatePosition(position: CospickPosition, today: string): Promise<ExitCheckItem> {
  const base = {
    code: position.code,
    name: position.name,
    entryPrice: position.entryPrice,
  };
  try {
    const period = position.exitMa ?? 20;
    const { bars, currentPrice } = await getDailyChartWithPrice(position.code, period + 10);
    if (bars.length === 0 || currentPrice <= 0) throw new Error("no chart data");

    // 장중에는 오늘 일봉이 아직 확정 전이라, 오늘 봉은 빼고 현재가를 마지막 값으로 넣어
    // 이동평균을 계산한다(휴장일이면 오늘 봉이 없어 직전 거래일 기준 그대로).
    const pastCloses = bars.filter((b) => b.date < today).map((b) => b.close);
    const exitMa = sma([...pastCloses.slice(-(period - 1)), currentPrice], period);
    const heldDays = bars.filter((b) => b.date > position.entryDate).length;
    const pct = ((currentPrice - position.entryPrice) / position.entryPrice) * 100;

    return {
      ...base,
      currentPrice,
      changePct: Math.round(pct * 100) / 100,
      heldDays,
      ...classifyHolding(currentPrice, position.entryPrice, exitMa, heldDays, period),
    };
  } catch (error) {
    // 한 종목 조회 실패로 전체 체크가 죽지 않게 하고, 종목은 목록에 남겨 다음 실행에서 재평가.
    console.error(`cospick position check failed for ${position.code}:`, error);
    return {
      ...base,
      currentPrice: position.entryPrice,
      changePct: 0,
      heldDays: 0,
      sell: false,
      action: "⚠️ 시세 조회 실패 — 다음 체크로 이월",
    };
  }
}

const EXIT_CHECK_PATHNAME = "exit-check-latest.json";

async function saveExitCheck(items: ExitCheckItem[]) {
  await put(EXIT_CHECK_PATHNAME, JSON.stringify(items), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

// 방문자용 — Blob만 읽는다.
export async function getExitCheck(): Promise<ExitCheckItem[]> {
  try {
    const result = await get(EXIT_CHECK_PATHNAME, { access: "private" });
    if (!result || result.statusCode !== 200) return [];
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as ExitCheckItem[];
  } catch (error) {
    console.error("Failed to load exit check:", error);
    return [];
  }
}

// cron 전용 — 해외판(cospickOverseas.ts)과 동일하게, 보유 종목 체크와 매수스캔을 한 요청
// 안에서 순서대로 처리한다(두 크론을 따로 스케줄링해 실행 순서를 맞추던 방식은 타이밍
// 의존·누락 위험이 있어 쓰지 않는다). 순서: ① 추적 중인 종목 매도/홀딩 판정 →
// ② 매도된 종목을 목록에서 제거 → ③ 새 매수 후보 스캔 → ④ 새 후보를 목록에 추가.
export type CospickRefreshResult = {
  snapshot: CospickSnapshot;
  exitItems: ExitCheckItem[];
};

export async function refreshCospickAndExitCheck(): Promise<CospickRefreshResult> {
  const now = new Date().toISOString();
  const today = toKstYyyymmdd(now);

  let positions = await getPositions();
  if (!positions) {
    const prevSnapshot = await getCospickSnapshot();
    const seedDate = prevSnapshot ? toKstYyyymmdd(prevSnapshot.generatedAt) : today;
    positions = (prevSnapshot?.candidates ?? []).map((c) => ({
      code: c.code,
      name: c.name,
      entryPrice: c.price,
      entryDate: seedDate,
    }));
  }

  const evaluated = await Promise.all(positions.map((p) => evaluatePosition(p, today)));
  // 알림/화면에서 매도 종목이 먼저 보이도록 정렬
  const exitItems = [...evaluated].sort((a, b) => Number(b.sell) - Number(a.sell));
  await saveExitCheck(exitItems);

  // 스캔이 실패하더라도 이미 알린 매도 종목이 다음 실행에서 또 매도로 뜨지 않도록 먼저 저장.
  const soldCodes = new Set(exitItems.filter((i) => i.sell).map((i) => i.code));
  const kept = positions.filter((p) => !soldCodes.has(p.code));
  await savePositions(kept);

  const snapshot = await refreshCospickSnapshot();

  // 이미 추적 중인 종목이 다시 추천되면 최초 추천가/추천일을 유지한다. 방금 매도 판정한
  // 종목은 같은 실행에서 다시 담지 않는다(같은 알림에 매도와 신규 편입이 겹치는 모순 방지 —
  // 다음 실행에서도 여전히 후보면 그때 새로 담긴다).
  const heldCodes = new Set(kept.map((p) => p.code));
  const added = snapshot.candidates
    .filter((c) => !heldCodes.has(c.code) && !soldCodes.has(c.code))
    .map(
      (c): CospickPosition => ({
        code: c.code,
        name: c.name,
        entryPrice: c.price,
        entryDate: today,
        ...(c.touch ? { exitMa: 60 as const } : {}),
      }),
    );
  if (added.length > 0) await savePositions([...kept, ...added]);

  return { snapshot, exitItems };
}
