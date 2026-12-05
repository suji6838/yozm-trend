export function kstHHmm(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

// 한국시간 기준 자정 이후 경과 분(0~1439).
export function kstMinutesOfDay(date: Date = new Date()): number {
  const [h, m] = kstHHmm(date).split(":").map(Number);
  return (h % 24) * 60 + m;
}

// 크론 허용 시간대 — 이 안에서만 KIS를 호출한다. 밖에서 들어온 호출(늦게 도착한 예약 실행 등)은
// KIS를 부르지 않고 끝낸다. 반환값: 허용이면 그 시간대가 시작된 시각(Date), 아니면 null.
export function kstWindowStart(
  windows: { from: string; to: string }[],
  date: Date = new Date(),
): Date | null {
  const now = kstMinutesOfDay(date);
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  };
  for (const w of windows) {
    const from = toMin(w.from);
    if (now >= from && now < toMin(w.to)) {
      return new Date(date.getTime() - (now - from) * 60_000);
    }
  }
  return null;
}

// 오늘(한국시간) HH:mm 시각의 Date.
export function kstTodayAt(hhmm: string, date: Date = new Date()): Date {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(date.getTime() + (h * 60 + m - kstMinutesOfDay(date)) * 60_000 - (date.getTime() % 60_000));
}

// 알림 예약 시각: 지금이 deliverHHmm 직전 1시간 안이면 그 시각(오늘), 아니면 null(바로 발송).
export function kstScheduledDelivery(deliverHHmm: string, date: Date = new Date()): Date | null {
  const target = kstTodayAt(deliverHHmm, date);
  const ahead = target.getTime() - date.getTime();
  return ahead > 0 && ahead <= 60 * 60_000 ? target : null;
}
