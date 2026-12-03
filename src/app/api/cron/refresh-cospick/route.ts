import { NextRequest, NextResponse } from "next/server";
import { COSPICK_SCORE_MAX, refreshCospickAndExitCheck } from "@/lib/cospick";
import { beginCronRun, getCronRuns, hasRecentOkRun } from "@/lib/cronRunLog";
import { isDomesticMarketOpenToday } from "@/lib/kis";
import { sendNtfy } from "@/lib/ntfy";
import { kstHHmm } from "@/lib/time";

// 30개 종목 스크리닝(거래량순위 2회 + 지수 2회 + 종목별 일별차트 최대 30회) +
// 추적 중인 보유 종목 체크(종목당 1회, 최대 5거래일치 누적)를 한 요청에서 800ms 간격으로
// 순차 처리하므로 여유있게 설정.
export const maxDuration = 300;

// 본 실행은 GitHub Actions(.github/workflows/cospick-domestic.yml)가 09:10/13:40(KST)에 예약
// 호출한다 — Vercel Hobby 크론은 설정한 시각이 속한 1시간 안 아무 때나 실행돼(09:10 설정 →
// 09:56 도착) 너무 늦기 때문. GitHub 호출과 vercel.json의 국내 크론(백업)은 모두 ?backup=1로
// 들어오고, 먼저 성공한 쪽이 있으면 나머지는 아무것도 하지 않고 끝난다. 창을 2시간으로 둬서
// 오전 실행(늦어도 ~11시)이 오후 13:40 실행을 막지 않게 한다.
const SKIP_IF_OK_WITHIN_MS = 2 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // 백업 크론은 ?backup=1로 호출된다 — 본 크론과 수동 호출은 항상 실행한다.
  const isBackup = req.nextUrl.searchParams.get("backup") === "1";
  const runs = await getCronRuns("cospick");
  const finish = await beginCronRun("cospick", runs);
  if (isBackup && hasRecentOkRun(runs, SKIP_IF_OK_WITHIN_MS)) {
    await finish("skipped", "recent ok run");
    return NextResponse.json({ ok: true, skipped: true });
  }

  // 휴장일에는 직전 거래일 데이터로 같은 추천이 반복될 뿐이라 스캔도 알림도 하지 않는다
  // (보유 종목 목록도 그대로 둔다).
  if (!(await isDomesticMarketOpenToday())) {
    await finish("skipped", "market closed");
    return NextResponse.json({ ok: true, skipped: true, reason: "market closed" });
  }

  const time = kstHHmm();

  let result;
  try {
    result = await refreshCospickAndExitCheck();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error("Failed to refresh cospick snapshot:", error);
    const sent = await sendNtfy(`코스픽 ${time} 스캔 실패`, message);
    await finish("error", `${message} (ntfy ${sent ? "sent" : "failed"})`);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }

  const { snapshot, exitItems } = result;

  const { kospiAboveMa20, kosdaqAboveMa20 } = snapshot.marketMood;
  const marketLine = `시장: 코스피 20일선 ${kospiAboveMa20 ? "위" : "아래"} · 코스닥 20일선 ${
    kosdaqAboveMa20 ? "위" : "아래"
  }`;
  // 매수 / 분할매수 / 대기를 항상 3개 섹션으로 보낸다(0개여도 "없음"으로 표시해서
  // 신호 체계가 돌고 있다는 걸 알림만 보고 알 수 있게).
  const buys = snapshot.candidates.filter((c) => c.signal !== "split");
  const splits = snapshot.candidates.filter((c) => c.signal === "split");
  const waits = snapshot.watchlist ?? [];
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${v}%`;
  const pickLine = (c: (typeof snapshot.candidates)[number]) =>
    `· [${c.market}] ${c.name} ${c.price.toLocaleString("ko-KR")}원 (${pct(c.changePct)}) 점수 ${
      c.score.total
    }/${COSPICK_SCORE_MAX}`;
  const section = (title: string, lines: string[]) =>
    [`${title} ${lines.length}`, ...(lines.length > 0 ? lines : ["· 없음"])];

  const body =
    snapshot.evaluated === 0
      ? ["스캔 실패로 추정 — KIS API 상태 확인 필요", marketLine]
      : [
          ...section("🟢 매수", buys.map(pickLine)),
          ...section("🟡 분할매수", splits.map(pickLine)),
          ...section(
            "⏸ 대기(추격 매수 X)",
            waits.map((c) => `· [${c.market}] ${c.name} (${pct(c.changePct)}) ${c.signalLabel ?? ""}`),
          ),
          marketLine,
        ];
  const buySent = await sendNtfy(
    `코스픽 ${time} 매수 ${buys.length} · 분할 ${splits.length} · 대기 ${waits.length}`,
    body.join("\n"),
  );

  let exitSent: boolean;
  if (exitItems.length === 0) {
    exitSent = await sendNtfy(`코스픽 ${time} 보유 종목 체크`, "추적 중인 추천 종목이 없습니다.");
  } else {
    const lines = exitItems.map(
      (i) =>
        `${i.name} ${i.entryPrice.toLocaleString("ko-KR")}→${i.currentPrice.toLocaleString(
          "ko-KR",
        )} (${i.changePct >= 0 ? "+" : ""}${i.changePct}%) ${i.action}`,
    );
    const sellCount = exitItems.filter((i) => i.sell).length;
    exitSent = await sendNtfy(
      `코스픽 ${time} 보유 종목 체크 (매도 ${sellCount} · 홀딩 ${exitItems.length - sellCount})`,
      lines.join("\n"),
    );
  }

  // 알림이 하나라도 안 나갔으면 "ok"로 남기지 않는다 — 백업 크론이 다시 시도하도록.
  const notified = buySent && exitSent;
  await finish(
    notified ? "ok" : "error",
    `candidates ${snapshot.candidates.length}, exit ${exitItems.length}, ntfy buy ${
      buySent ? "sent" : "failed"
    } / exit ${exitSent ? "sent" : "failed"}`,
  );

  return NextResponse.json({
    ok: true,
    notified,
    generatedAt: snapshot.generatedAt,
    scanned: snapshot.scanned,
    candidateCount: snapshot.candidates.length,
    exitCheckCount: exitItems.length,
  });
}
