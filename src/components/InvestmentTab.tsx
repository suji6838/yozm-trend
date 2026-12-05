"use client";

import type {
  CospickSnapshot,
  CospickCandidate,
  ExitCheckItem,
  CospickHistoryEntry,
} from "@/lib/cospick";
import {
  COSPICK_SCORE_MAX,
  MAX_HOLD_DAYS,
  SURGE_LIMIT_PCT,
  TAKE_PROFIT_PCT,
  STOP_LOSS_PCT,
} from "@/lib/cospick";
import type {
  OverseasCospickSnapshot,
  OverseasCandidate,
  OverseasExitItem,
  OverseasCospickHistoryEntry,
} from "@/lib/cospickOverseas";
import { OVERSEAS_SCORE_MAX } from "@/lib/cospickOverseas";

function formatHistoryDate(dateKey: string) {
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  const [y, m, d] = dateKey.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return `${m}.${d} (${days[date.getDay()]})`;
}

function CospickHistoryCard({ entry }: { entry: CospickHistoryEntry }) {
  return (
    <div className="rounded-2xl border border-zinc-100 bg-white p-4 shadow-sm">
      <p className="text-xs font-semibold text-zinc-500">{formatHistoryDate(entry.date)}</p>
      {entry.candidates.length === 0 ? (
        <p className="mt-2 text-xs text-zinc-300">추천 종목 없음</p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {entry.candidates.map((c) => {
            const rising = c.changePct >= 0;
            return (
              <span
                key={c.code}
                className="rounded-full bg-zinc-50 px-3 py-1 text-xs text-zinc-700"
              >
                {c.name} · {c.price.toLocaleString("ko-KR")}원 ·{" "}
                <span className={rising ? "text-red-600" : "text-blue-600"}>
                  {rising ? "+" : ""}
                  {c.changePct}%
                </span>{" "}
                · {c.score}점
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function OverseasCospickHistoryCard({ entry }: { entry: OverseasCospickHistoryEntry }) {
  return (
    <div className="rounded-2xl border border-zinc-100 bg-white p-4 shadow-sm">
      <p className="text-xs font-semibold text-zinc-500">{formatHistoryDate(entry.date)}</p>
      {entry.candidates.length === 0 ? (
        <p className="mt-2 text-xs text-zinc-300">추천 종목 없음</p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {entry.candidates.map((c) => {
            const rising = c.changePct >= 0;
            return (
              <span
                key={c.symbol}
                className="rounded-full bg-zinc-50 px-3 py-1 text-xs text-zinc-700"
              >
                {c.symbol} · ${c.price.toFixed(2)} ·{" "}
                <span className={rising ? "text-red-600" : "text-blue-600"}>
                  {rising ? "+" : ""}
                  {c.changePct}%
                </span>{" "}
                · {c.score}점
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Sparkline({ values }: { values: number[] }) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const width = 100;
  const height = 32;
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - ((v - min) / range) * height;
      return `${x},${y}`;
    })
    .join(" ");
  const rising = values[values.length - 1] >= values[0];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-8 w-full" preserveAspectRatio="none">
      <polyline
        points={points}
        fill="none"
        stroke={rising ? "#2563eb" : "#dc2626"}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CandidateCard({
  candidate,
  rank,
  watch = false,
}: {
  candidate: CospickCandidate;
  rank: number;
  watch?: boolean;
}) {
  const rising = candidate.changePct >= 0;
  return (
    <article className="flex flex-col gap-3 rounded-2xl border border-zinc-100 bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:shadow-lg hover:shadow-zinc-200/60">
      {candidate.signalLabel ? (
        <span
          className={`w-fit rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            candidate.signal === "buy"
              ? "bg-emerald-50 text-emerald-700"
              : candidate.signal === "split"
                ? "bg-amber-50 text-amber-700"
                : "bg-zinc-100 text-zinc-600"
          }`}
        >
          {candidate.signal === "buy" ? "🟢 매수" : candidate.signal === "split" ? "🟡 분할매수" : "⚪ 대기"}
          {" — "}
          {candidate.signalLabel}
        </span>
      ) : (
        watch && (
          <span className="w-fit rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-600">
            👀 관심 종목 — 매수 신호 아님
          </span>
        )
      )}
      {candidate.caution && (
        <span className="w-fit rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-semibold text-orange-600">
          ⚠️ 주의 종목 — {candidate.caution}
        </span>
      )}
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs text-zinc-400">
            {candidate.market} · {candidate.code}
          </p>
          <p className="mt-0.5 text-base font-semibold text-zinc-900">{candidate.name}</p>
        </div>
        <div className="flex flex-col items-end">
          <span className="rounded-full bg-blue-50 px-2 py-0.5 text-sm font-bold text-blue-700">
            {candidate.score.total}/{COSPICK_SCORE_MAX}
          </span>
          <span className="mt-0.5 text-[10px] text-zinc-400">1단계 스코어</span>
        </div>
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-lg font-bold text-zinc-900">
          {candidate.price.toLocaleString("ko-KR")}원
        </span>
        <span className={`text-xs font-semibold ${rising ? "text-red-600" : "text-blue-600"}`}>
          {rising ? "+" : ""}
          {candidate.changePct}%
        </span>
        <span className="text-xs text-zinc-400">거래대금 {candidate.tradingValueLabel}</span>
      </div>
      <Sparkline values={candidate.trend} />
      <ul className="space-y-1 border-t border-zinc-50 pt-2 text-[11px] text-zinc-500">
        {candidate.reasons.map((reason, i) => (
          <li key={i}>· {reason}</li>
        ))}
      </ul>
      <span className="text-[10px] font-medium text-zinc-300">#{rank}</span>
    </article>
  );
}

function formatUpdatedAt(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getMonth() + 1}.${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")} 기준`;
}

function ExitCheckRow({ item }: { item: ExitCheckItem }) {
  const rising = item.changePct >= 0;
  return (
    <div className="flex items-center justify-between border-t border-zinc-50 py-2 first:border-t-0">
      <div>
        <p className="text-sm font-semibold text-zinc-900">{item.name}</p>
        <p className="text-[11px] text-zinc-400">
          {item.entryPrice.toLocaleString("ko-KR")}원 → {item.currentPrice.toLocaleString("ko-KR")}원
        </p>
      </div>
      <div className="flex items-center gap-2">
        <span className={`text-sm font-semibold ${rising ? "text-red-600" : "text-blue-600"}`}>
          {rising ? "+" : ""}
          {item.changePct}%
        </span>
        <span className="rounded-full bg-zinc-50 px-2 py-1 text-xs font-medium text-zinc-700">
          {item.action}
        </span>
      </div>
    </div>
  );
}

function OverseasCandidateCard({
  candidate,
  rank,
}: {
  candidate: OverseasCandidate;
  rank: number;
}) {
  const rising = candidate.changePct >= 0;
  return (
    <article className="flex flex-col gap-3 rounded-2xl border border-zinc-100 bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:shadow-lg hover:shadow-zinc-200/60">
      {candidate.signalLabel && (
        <span
          className={`w-fit rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            candidate.signal === "buy"
              ? "bg-emerald-50 text-emerald-700"
              : candidate.signal === "split"
                ? "bg-amber-50 text-amber-700"
                : "bg-zinc-100 text-zinc-600"
          }`}
        >
          {candidate.signal === "buy" ? "🟢 매수" : candidate.signal === "split" ? "🟡 분할매수" : "⚪ 대기"}
          {" — "}
          {candidate.signalLabel}
        </span>
      )}
      {candidate.caution && (
        <span className="w-fit rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-semibold text-orange-600">
          ⚠️ 주의 종목 — {candidate.caution}
        </span>
      )}
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs text-zinc-400">{candidate.exchange}</p>
          <p className="mt-0.5 text-base font-semibold text-zinc-900">
            {candidate.symbol} · {candidate.name}
          </p>
        </div>
        <div className="flex flex-col items-end">
          <span className="rounded-full bg-blue-50 px-2 py-0.5 text-sm font-bold text-blue-700">
            {candidate.score.total}/{OVERSEAS_SCORE_MAX}
          </span>
        </div>
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-lg font-bold text-zinc-900">${candidate.price.toFixed(2)}</span>
        <span className={`text-xs font-semibold ${rising ? "text-red-600" : "text-blue-600"}`}>
          {rising ? "+" : ""}
          {candidate.changePct}%
        </span>
      </div>
      <Sparkline values={candidate.trend} />
      <ul className="space-y-1 border-t border-zinc-50 pt-2 text-[11px] text-zinc-500">
        {candidate.reasons.map((reason, i) => (
          <li key={i}>· {reason}</li>
        ))}
      </ul>
      <span className="text-[10px] font-medium text-zinc-300">#{rank}</span>
    </article>
  );
}

function OverseasExitRow({ item }: { item: OverseasExitItem }) {
  const rising = item.changePct >= 0;
  return (
    <div className="flex items-center justify-between border-t border-zinc-50 py-2 first:border-t-0">
      <div>
        <p className="text-sm font-semibold text-zinc-900">{item.name}</p>
        <p className="text-[11px] text-zinc-400">
          ${item.entryPrice.toFixed(2)} → ${item.currentPrice.toFixed(2)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <span className={`text-sm font-semibold ${rising ? "text-red-600" : "text-blue-600"}`}>
          {rising ? "+" : ""}
          {item.changePct}%
        </span>
        <span className="rounded-full bg-zinc-50 px-2 py-1 text-xs font-medium text-zinc-700">
          {item.action}
        </span>
      </div>
    </div>
  );
}

export default function InvestmentTab({
  cospick,
  exitCheck,
  overseasCospick,
  cospickHistory,
  overseasCospickHistory,
}: {
  cospick: CospickSnapshot | null;
  exitCheck: ExitCheckItem[];
  overseasCospick: OverseasCospickSnapshot | null;
  cospickHistory: CospickHistoryEntry[];
  overseasCospickHistory: OverseasCospickHistoryEntry[];
}) {
  if (!cospick) {
    return (
      <div className="mt-6 rounded-3xl border border-zinc-100 bg-white p-8 text-center text-sm text-zinc-400 shadow-sm">
        지금은 스크리닝 데이터를 불러올 수 없습니다. 잠시 후 다시 시도해주세요.
      </div>
    );
  }

  const { candidates, scanned, marketMood, generatedAt } = cospick;
  const watchlist = cospick.watchlist ?? [];

  return (
    <div className="mt-6">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-blue-600 via-indigo-600 to-violet-600 px-6 py-8 shadow-lg shadow-indigo-200 sm:px-8">
        <div className="pointer-events-none absolute -top-14 -right-14 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
        <p className="relative text-xs font-semibold tracking-wide text-blue-100">
          코스픽 · 14시 30분 매수 후보 스크리닝
        </p>
        <h2 className="relative mt-2 text-2xl font-bold text-white sm:text-3xl">
          코스피 시총 상위 50·코스닥 거래대금 상위 15, {scanned}개를 점검했습니다.
        </h2>
        <p className="relative mt-2 max-w-xl text-sm text-blue-100">
          MA20·MA60·거래량·RSI·추세 강도(만점 {COSPICK_SCORE_MAX}점)로 종목별 신호를 냅니다.
          최근 3거래일 안에 거래량을 동반해 20일선을 돌파한 종목을 가장 먼저 올리고(분할매수,
          시장·추세까지 좋으면 매수), 우상향 중인 60일선 +3% 안까지 최근 2거래일 안에 눌렸다가 거래량을 동반해 이틀 연속 오르는
          종목(60일선 터치, 이 종목은 60일선 이탈 시 매도)을 그다음으로 올립니다. 이미 20일선 위에서 상승 추세인 종목도 함께
          봅니다. 과열(급등
          +{SURGE_LIMIT_PCT}%↑, 돌파 종목은 +15%↑·RSI 70↑·20일선 이격 10%↑)이거나 추세가
          불확실하면 대기입니다.
          급락(-7%↓)·거래대금 300억 미만·20일선 아래 종목(60일선 터치 반등 제외)은 제외합니다. 수급·뉴스는 아직 반영 전이라
          참고용으로만 활용해주세요.
        </p>
        <div className="relative mt-4 inline-flex flex-wrap items-center gap-2 rounded-xl bg-white/10 px-4 py-2 text-xs text-blue-50">
          <span>코스피 20일선 {marketMood.kospiAboveMa20 ? "위 🟢" : "아래 🔴"}</span>
          <span>· 코스닥 20일선 {marketMood.kosdaqAboveMa20 ? "위 🟢" : "아래 🔴"}</span>
        </div>
      </div>

      <div className="mt-6 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-violet-600 text-xs">
            📊
          </span>
          <span className="text-xs font-semibold tracking-wide text-indigo-600">
            오늘의 매수 후보 {candidates.length}
          </span>
        </div>
        <span className="text-xs text-zinc-400">{formatUpdatedAt(generatedAt)}</span>
      </div>

      {candidates.length === 0 ? (
        <div className="mt-3 rounded-2xl border border-zinc-100 bg-white p-8 text-center text-sm text-zinc-400 shadow-sm">
          {watchlist.length > 0
            ? "지금은 매수·분할매수 신호가 난 종목이 없습니다. 아래 대기 종목이 눌림이나 추세 확인을 거쳐 신호가 나는지 지켜보세요."
            : "지금은 20일선 위에서 매수·분할매수 신호가 난 종목이 없습니다."}
        </div>
      ) : (
        (["코스피", "코스닥"] as const).map((market) => {
          const group = candidates.filter((c) => c.market === market);
          if (group.length === 0) return null;
          return (
            <div key={market} className="mt-3">
              <p className="text-xs font-semibold text-zinc-500">{market}</p>
              <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {group.map((candidate, i) => (
                  <CandidateCard key={candidate.code} candidate={candidate} rank={i + 1} />
                ))}
              </div>
            </div>
          );
        })
      )}

      {watchlist.length > 0 && (
        <div className="mt-6">
          <p className="text-xs font-semibold text-zinc-500">
            ⚪ 대기 종목 {watchlist.length} · 20일선 위지만 과열이거나 추세 확인이 더 필요한 종목
            (추격 매수 X, 보유 추적 대상 아님)
          </p>
          <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {watchlist.map((candidate, i) => (
              <CandidateCard key={candidate.code} candidate={candidate} rank={i + 1} watch />
            ))}
          </div>
        </div>
      )}

      <div className="mt-6 rounded-2xl border border-zinc-100 bg-white p-5 text-xs text-zinc-500 shadow-sm">
        <p className="font-semibold text-zinc-700">매도/홀딩 가이드 (참고용, 자동 실행 안 됨)</p>
        <ul className="mt-2 space-y-1">
          <li>추천된 종목은 매도 신호가 날 때까지 매 스캔마다 다시 체크합니다.</li>
          <li>추천가 대비 +{TAKE_PROFIT_PCT}% 이상 → 익절</li>
          <li>추천가 대비 {STOP_LOSS_PCT}% 이하 → 손절</li>
          <li>현재가가 20일선 위 → 홀딩</li>
          <li>현재가가 20일선 이탈 → 매도</li>
          <li>매도 신호 없이 {MAX_HOLD_DAYS}거래일 경과 → 기간 만료 매도</li>
        </ul>
      </div>

      {exitCheck.length > 0 && (
        <div className="mt-4 rounded-2xl border border-zinc-100 bg-white p-5 shadow-sm">
          <p className="text-xs font-semibold text-zinc-700">
            추적 중인 추천 종목 — 최초 추천가 대비 현재가 (스캔가 기준, 실제 체결가와 다를 수 있음)
          </p>
          <div className="mt-1">
            {exitCheck.map((item) => (
              <ExitCheckRow key={item.code} item={item} />
            ))}
          </div>
        </div>
      )}

      <div className="mt-8">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-blue-600 via-indigo-600 to-violet-600 px-6 py-8 shadow-lg shadow-indigo-200 sm:px-8">
          <div className="pointer-events-none absolute -top-14 -right-14 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
          <p className="relative text-xs font-semibold tracking-wide text-blue-100">
            해외 코스픽 · 전일 종가 기준 매수 후보 스크리닝
          </p>
          <h2 className="relative mt-2 text-2xl font-bold text-white sm:text-3xl">
            나스닥 상위 30 + S&P500 시가총액 상위 30 중 오늘의 후보를 골랐습니다.
          </h2>
          <p className="relative mt-2 max-w-xl text-sm text-blue-100">
            실시간 시세가 아니라 미국장 마감 후 전일 종가로 계산합니다(한국시간 20:00 스캔).
            추세·거래량(만점 {OVERSEAS_SCORE_MAX}점) 점수순으로 고르고, QQQ·SPY가 모두 20일선
            위면 매수, 아니면 분할매수로 표시합니다. 과열(급등 +{SURGE_LIMIT_PCT}%↑·RSI 70↑·20일선 이격
            10%↑) 종목은 후보 대신 대기로 보여주고, 급락(-7%↓) 종목은 후보가 3개 미만일 때만 주의
            배지와 함께 보충됩니다.
          </p>
          {overseasCospick?.market && (
            <div className="relative mt-4 inline-flex flex-wrap items-center gap-2 rounded-xl bg-white/10 px-4 py-2 text-xs text-blue-50">
              <span>QQQ 20일선 {overseasCospick.market.qqqAboveMa20 ? "위 🟢" : "아래 🔴"}</span>
              <span>· SPY 20일선 {overseasCospick.market.spyAboveMa20 ? "위 🟢" : "아래 🔴"}</span>
            </div>
          )}
        </div>

        {!overseasCospick ? (
          <div className="mt-6 rounded-3xl border border-zinc-100 bg-white p-8 text-center text-sm text-zinc-400 shadow-sm">
            지금은 해외 스크리닝 데이터를 불러올 수 없습니다. 잠시 후 다시 시도해주세요.
          </div>
        ) : (
          <>
            <div className="mt-6 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-violet-600 text-xs">
                  🌎
                </span>
                <span className="text-xs font-semibold tracking-wide text-indigo-600">
                  오늘의 해외 매수 후보 {overseasCospick.candidates.length}
                </span>
              </div>
              <span className="text-xs text-zinc-400">
                {formatUpdatedAt(overseasCospick.generatedAt)}
              </span>
            </div>

            {overseasCospick.candidates.length === 0 ? (
              <div className="mt-3 rounded-2xl border border-zinc-100 bg-white p-8 text-center text-sm text-zinc-400 shadow-sm">
                오늘은 조건을 만족하는 해외 매수 후보가 없습니다.
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {overseasCospick.candidates.map((candidate, i) => (
                  <OverseasCandidateCard key={candidate.symbol} candidate={candidate} rank={i + 1} />
                ))}
              </div>
            )}

            {(overseasCospick.waitlist ?? []).length > 0 && (
              <div className="mt-6">
                <p className="text-xs font-semibold text-zinc-500">
                  ⚪ 대기 종목 {overseasCospick.waitlist!.length} · 과열이라 눌림을 기다리는 종목
                  (추격 매수 X, 보유 추적 대상 아님)
                </p>
                <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {overseasCospick.waitlist!.map((candidate, i) => (
                    <OverseasCandidateCard key={candidate.symbol} candidate={candidate} rank={i + 1} />
                  ))}
                </div>
              </div>
            )}

            {overseasCospick.exitCheck.length > 0 && (
              <div className="mt-4 rounded-2xl border border-zinc-100 bg-white p-5 shadow-sm">
                <p className="text-xs font-semibold text-zinc-700">
                  추적 중인 추천 종목 — 최초 추천가 대비 최근 종가 (전일 종가 기준, 실제 체결가와 다를 수 있음)
                </p>
                <div className="mt-1">
                  {overseasCospick.exitCheck.map((item) => (
                    <OverseasExitRow key={item.symbol} item={item} />
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="mt-10">
        <p className="text-sm font-semibold text-zinc-700">📒 최근 1주일 매수 추천 기록 (국내)</p>
        {cospickHistory.length === 0 ? (
          <div className="mt-2 rounded-2xl border border-zinc-100 bg-white p-6 text-center text-xs text-zinc-400 shadow-sm">
            아직 쌓인 기록이 없습니다.
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {cospickHistory.map((entry) => (
              <CospickHistoryCard key={entry.date} entry={entry} />
            ))}
          </div>
        )}
      </div>

      <div className="mt-6">
        <p className="text-sm font-semibold text-zinc-700">📒 최근 1주일 매수 추천 기록 (해외)</p>
        {overseasCospickHistory.length === 0 ? (
          <div className="mt-2 rounded-2xl border border-zinc-100 bg-white p-6 text-center text-xs text-zinc-400 shadow-sm">
            아직 쌓인 기록이 없습니다.
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {overseasCospickHistory.map((entry) => (
              <OverseasCospickHistoryCard key={entry.date} entry={entry} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
