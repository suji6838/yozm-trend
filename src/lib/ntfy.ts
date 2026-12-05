const NTFY_TIMEOUT_MS = 10_000;
const NTFY_ATTEMPTS = 3;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ntfy JSON publish API 사용 — 헤더 방식(Title 헤더)은 한글 등 비ASCII 값에서
// 인코딩 문제가 생길 수 있어 JSON 본문으로 보낸다.
// 전송 성공 여부를 반환한다. ntfy.sh는 IP 단위로 호출을 제한하는데 Vercel은 여러 프로젝트가
// 같은 출구 IP를 공유해 간헐적으로 429가 날 수 있어, 실패 시 간격을 두고 재시도한다.
// 예외는 던지지 않는다 — 알림 실패가 크론 응답 자체를 500으로 만들지 않도록.
// deliverAt을 주면 ntfy 예약 발송(delay)으로 그 시각에 휴대폰에 도착한다. Vercel 무료 크론은
// 지정한 시각이 속한 1시간 안 아무 때나 실행돼 분 단위로 못 맞추므로, 한 시간 앞서 스캔하고
// 알림만 정각에 도착하게 하는 용도(12/5). 이미 지났거나 15초 안이면 바로 보낸다.
export async function sendNtfy(
  title: string,
  message: string,
  deliverAt?: Date | null,
): Promise<boolean> {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) {
    console.error("NTFY_TOPIC is not set, skipping notification");
    return false;
  }

  const delay =
    deliverAt && deliverAt.getTime() - Date.now() > 15_000
      ? String(Math.floor(deliverAt.getTime() / 1000))
      : null;

  for (let attempt = 1; attempt <= NTFY_ATTEMPTS; attempt++) {
    try {
      const res = await fetch("https://ntfy.sh/", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ topic, title, message, ...(delay ? { delay } : {}) }),
        signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
      });
      if (res.ok) return true;
      console.error(`ntfy send failed (attempt ${attempt}): ${res.status} ${await res.text()}`);
    } catch (error) {
      console.error(`ntfy send failed (attempt ${attempt}):`, error);
    }
    if (attempt < NTFY_ATTEMPTS) await sleep(2000 * attempt);
  }
  return false;
}
