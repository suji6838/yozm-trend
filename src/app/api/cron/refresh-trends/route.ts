import { NextRequest, NextResponse } from "next/server";
import { refreshDailyAnalysis } from "@/lib/dailyAnalysis";
import { beginCronRun, getCronRuns } from "@/lib/cronRunLog";

// Gemini 재시도(최대 3회, 대기 5초·15초)까지 들어갈 수 있어 넉넉히 잡는다.
export const maxDuration = 300;

// 실행 기록은 Blob `cron-runs-trends.json`에 남는다 — 갱신이 빠지면 이 파일부터 볼 것
// (기록 없음=크론 미호출, "started"로 남음=중간에 죽음, "error"=detail에 실패 원인).
export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const finish = await beginCronRun("trends", await getCronRuns("trends"));
  try {
    const { analysis, status, detail } = await refreshDailyAnalysis();
    await finish(
      status === "refreshed" ? "ok" : status === "skipped" ? "skipped" : "error",
      detail,
    );
    return NextResponse.json({
      ok: status !== "failed",
      status,
      detail,
      generatedAt: analysis.generatedAt,
      trendCount: analysis.trends.length,
      topTrendCount: analysis.topTrends.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error("Failed to refresh daily analysis:", error);
    await finish("error", message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
