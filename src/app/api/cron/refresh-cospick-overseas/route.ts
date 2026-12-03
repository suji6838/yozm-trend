import { NextRequest, NextResponse } from "next/server";
import { OVERSEAS_SCORE_MAX, refreshOverseasCospickSnapshot } from "@/lib/cospickOverseas";
import { beginCronRun, getCronRuns, hasRecentOkRun } from "@/lib/cronRunLog";
import { isUsMarketOpenToday } from "@/lib/kis";
import { sendNtfy } from "@/lib/ntfy";

// 50개 안팎 고정 종목 리스트를 순차 조회(약 800ms 간격)하므로 40~80초 정도 소요될 수 있어
// 여유있게 설정. 매수 후보 스캔과 보유 종목(매도/홀딩) 체크를 같은 요청에서 함께 처리한다
// (둘 다 전일 종가 기준이라 스캔에서 받은 일별시세를 그대로 재사용).
export const maxDuration = 120;

// 본 크론(20:00)이 누락/실패한 날을 위해 1시간 뒤 백업 크론이 같은 경로를 한 번 더 호출한다.
// 최근 이 시간 안에 성공한 실행이 있으면 백업은 아무것도 하지 않고 끝난다.
const SKIP_IF_OK_WITHIN_MS = 3 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // 백업 크론은 ?backup=1로 호출된다 — 본 크론과 수동 호출은 항상 실행한다.
  const isBackup = req.nextUrl.searchParams.get("backup") === "1";
  const runs = await getCronRuns("cospick-overseas");
  const finish = await beginCronRun("cospick-overseas", runs);
  if (isBackup && hasRecentOkRun(runs, SKIP_IF_OK_WITHIN_MS)) {
    await finish("skipped", "recent ok run");
    return NextResponse.json({ ok: true, skipped: true });
  }

  // 미국 휴장일에는 직전 거래일 데이터로 같은 추천이 반복될 뿐이라 스캔도 알림도 하지 않는다
  // (보유 종목 목록도 그대로 둔다).
  if (!(await isUsMarketOpenToday())) {
    await finish("skipped", "market closed");
    return NextResponse.json({ ok: true, skipped: true, reason: "market closed" });
  }

  let snapshot;
  try {
    snapshot = await refreshOverseasCospickSnapshot();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error("Failed to refresh overseas cospick snapshot:", error);
    const sent = await sendNtfy("해외 코스픽 20:00 스캔 실패", message);
    await finish("error", `${message} (ntfy ${sent ? "sent" : "failed"})`);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }

  // 국내판과 같이 매수 / 분할매수 / 대기를 항상 3개 섹션으로 보낸다(0개면 "없음").
  const buys = snapshot.candidates.filter((c) => c.signal !== "split");
  const splits = snapshot.candidates.filter((c) => c.signal === "split");
  const waits = snapshot.waitlist ?? [];
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${v}%`;
  const pickLine = (c: (typeof snapshot.candidates)[number]) =>
    `· ${c.symbol} ${c.name} $${c.price.toFixed(2)} (${pct(c.changePct)}) 점수 ${c.score.total}/${OVERSEAS_SCORE_MAX}${
      c.caution ? " ⚠️주의" : ""
    }`;
  const section = (title: string, lines: string[]) =>
    [`${title} ${lines.length}`, ...(lines.length > 0 ? lines : ["· 없음"])];
  const m = snapshot.market;
  const marketLine = m
    ? `시장: QQQ 20일선 ${m.qqqAboveMa20 ? "위" : "아래"} · SPY 20일선 ${m.spyAboveMa20 ? "위" : "아래"}`
    : "시장: QQQ·SPY 조회 실패 — 분할매수로 표시";
  const scanFailed = snapshot.candidates.length === 0 && waits.length === 0;
  const body = scanFailed
    ? ["스캔 실패로 추정 — KIS API 상태 확인 필요", marketLine]
    : [
        ...section("🟢 매수", buys.map(pickLine)),
        ...section("🟡 분할매수", splits.map(pickLine)),
        ...section(
          "⏸ 대기(추격 매수 X)",
          waits.map((c) => `· ${c.symbol} ${c.name} (${pct(c.changePct)}) ${c.signalLabel ?? ""}`),
        ),
        marketLine,
      ];
  const buySent = await sendNtfy(
    `해외 코스픽 매수 ${buys.length} · 분할 ${splits.length} · 대기 ${waits.length}`,
    body.join("\n"),
  );

  let exitSent: boolean;
  if (snapshot.exitCheck.length === 0) {
    exitSent = await sendNtfy("해외 코스픽 보유 종목 체크", "추적 중인 추천 종목이 없습니다.");
  } else {
    const lines = snapshot.exitCheck.map(
      (item) =>
        `${item.name} $${item.entryPrice.toFixed(2)}→$${item.currentPrice.toFixed(2)} (${
          item.changePct >= 0 ? "+" : ""
        }${item.changePct}%) ${item.action}`,
    );
    const sellCount = snapshot.exitCheck.filter((i) => i.sell).length;
    exitSent = await sendNtfy(
      `해외 코스픽 보유 종목 체크 (매도 ${sellCount} · 홀딩 ${snapshot.exitCheck.length - sellCount})`,
      lines.join("\n"),
    );
  }

  // 알림이 하나라도 안 나갔으면 "ok"로 남기지 않는다 — 백업 크론이 다시 시도하도록.
  const notified = buySent && exitSent;
  await finish(
    notified ? "ok" : "error",
    `candidates ${snapshot.candidates.length}, exit ${snapshot.exitCheck.length}, ntfy buy ${
      buySent ? "sent" : "failed"
    } / exit ${exitSent ? "sent" : "failed"}`,
  );

  return NextResponse.json({
    ok: true,
    notified,
    generatedAt: snapshot.generatedAt,
    scanned: snapshot.scanned,
    candidateCount: snapshot.candidates.length,
    exitCheckCount: snapshot.exitCheck.length,
  });
}
