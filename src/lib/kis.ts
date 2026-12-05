const KIS_APP_KEY = process.env.KIS_APP_KEY;
const KIS_APP_SECRET = process.env.KIS_APP_SECRET;
const KIS_BASE = "https://openapi.koreainvestment.com:9443"; // 실전투자

// KIS 응답이 멈춘 채 돌아오지 않으면 그 요청 하나가 함수 실행 시간(maxDuration)을 통째로
// 잡아먹어 알림 없이 강제 종료된다 — 요청마다 상한을 둬서 해당 종목만 실패로 처리되게 한다.
const KIS_TIMEOUT_MS = 15_000;

let cachedToken:{ accessToken: string; expiresAt: number } | null = null;
let inFlightIssue: Promise<string> | null = null;

async function issueAccessToken() {
  if (!KIS_APP_KEY || !KIS_APP_SECRET) {
    throw new Error("KIS_APP_KEY / KIS_APP_SECRET is not set");
  }

  const res = await fetch(`${KIS_BASE}/oauth2/tokenP`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(KIS_TIMEOUT_MS),
    body: JSON.stringify({
      grant_type: "client_credentials",
      appkey: KIS_APP_KEY,
      appsecret: KIS_APP_SECRET,
    }),
  });
  if (!res.ok) {
    throw new Error(`KIS token issue error: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as { access_token: string; expires_in: number };

  cachedToken = {
    accessToken: data.access_token,
    // KIS 토큰은 1분당 1회 발급 제한이 있어 만료 1분 전까지 재사용
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
  return cachedToken.accessToken;
}

export async function getKisAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.accessToken;
  }
  // 동시 호출이 여러 번 토큰 발급을 시도하면 "1분당 1회" 제한에 걸리므로,
  // 진행 중인 발급 요청이 있으면 그 결과를 같이 기다린다.
  if (!inFlightIssue) {
    inFlightIssue = issueAccessToken().finally(() => {
      inFlightIssue = null;
    });
  }
  return inFlightIssue;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 실전투자 계정은 초당 호출 건수 제한이 빡빡해서(EGW00201), 요청을 한 번에
// 하나씩만 내보내도록 큐로 직렬화하고 호출 사이 최소 간격을 둔다.
const MIN_CALL_INTERVAL_MS = 800;
let requestQueue: Promise<void> = Promise.resolve();
let lastCallAt = 0;

function scheduleSlot(): Promise<void> {
  const slot = requestQueue.then(async () => {
    const wait = lastCallAt + MIN_CALL_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
  });
  requestQueue = slot;
  return slot;
}

async function rawKisFetch(
  path: string,
  trId: string,
  params: Record<string, string>,
) {
  const token = await getKisAccessToken();
  const url = new URL(`${KIS_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  await scheduleSlot();
  const res = await fetch(url, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      authorization: `Bearer ${token}`,
      appkey: KIS_APP_KEY!,
      appsecret: KIS_APP_SECRET!,
      tr_id: trId,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(KIS_TIMEOUT_MS),
  });
  const data = (await res.json()) as Record<string, unknown> & { rt_cd?: string };
  if (!res.ok || data.rt_cd === "1") {
    throw new Error(`KIS API error: ${res.status} ${JSON.stringify(data)}`);
  }
  return data;
}

export async function kisFetch(
  path: string,
  trId: string,
  params: Record<string, string>,
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await rawKisFetch(path, trId, params);
    } catch (error) {
      const isRateLimited =
        error instanceof Error && error.message.includes("EGW00201");
      if (!isRateLimited || attempt === 4) throw error;
      await sleep(1000 * (attempt + 1));
    }
  }
  throw new Error("unreachable");
}

export type KisCurrentPrice = {
  stck_prpr: string; // 현재가
  prdy_vrss: string; // 전일 대비
  prdy_ctrt: string; // 전일 대비율
  acml_vol: string; // 누적 거래량
};

export async function getCurrentPrice(stockCode: string) {
  const data = (await kisFetch(
    "/uapi/domestic-stock/v1/quotations/inquire-price",
    "FHKST01010100",
    { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: stockCode },
  )) as { output: KisCurrentPrice };
  return data.output;
}

export type KisDailyBar = { date: string; close: number; low: number; volume: number };

function yyyymmdd(d: Date) {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

// 주말/공휴일 감안해 count의 2배(최소 60일) 범위로 조회 후 최근 거래일 count개만 사용
export async function getDailyChart(stockCode: string, count = 20) {
  return (await getDailyChartWithPrice(stockCode, count)).bars;
}

// 보유 종목 추적용 — 같은 응답의 output1에 현재가가 함께 내려오므로, 현재가 API를 따로
// 부르지 않고 일별시세와 현재가를 한 번의 호출로 받는다(초당 호출 제한 절약).
export async function getDailyChartWithPrice(stockCode: string, count = 20) {
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - Math.max(60, count * 2));

  const data = (await kisFetch(
    "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice",
    "FHKST03010100",
    {
      FID_COND_MRKT_DIV_CODE: "J",
      FID_INPUT_ISCD: stockCode,
      FID_INPUT_DATE_1: yyyymmdd(start),
      FID_INPUT_DATE_2: yyyymmdd(end),
      FID_PERIOD_DIV_CODE: "D",
      FID_ORG_ADJ_PRC: "0",
    },
  )) as {
    output1?: { stck_prpr?: string };
    output2: { stck_bsop_date: string; stck_clpr: string; stck_lwpr?: string; acml_vol: string }[];
  };

  // output2는 최신일→과거 순으로 내려오므로, 최근 count개를 골라 과거→최신 순으로 뒤집음
  const bars = data.output2
    .filter((d) => d.stck_bsop_date)
    .slice(0, count)
    .reverse()
    .map(
      (d): KisDailyBar => ({
        date: d.stck_bsop_date,
        close: Number(d.stck_clpr),
        // 저가가 비어 오면 종가로 대신(터치 판정에서 자연스럽게 빠짐)
        low: Number(d.stck_lwpr) || Number(d.stck_clpr),
        volume: Number(d.acml_vol),
      }),
    );

  // output1에 현재가가 없으면(0/누락) 가장 최근 일봉 종가로 대신한다.
  const currentPrice = Number(data.output1?.stck_prpr) || (bars[bars.length - 1]?.close ?? 0);
  return { bars, currentPrice };
}

export type KisVolumeRankItem = {
  code: string;
  name: string;
  price: number;
  changePct: number;
  volume: number;
  tradingValue: number; // 당일 누적 거래대금(원)
};

// 거래대금순 상위 종목 (관리종목/거래정지/ETF/ETN/SPAC 등 제외)
// market: "0000"=코스피+코스닥 통합, "0001"=코스피만, "1001"=코스닥만
export async function getVolumeRankUniverse(limit = 20, market: "0000" | "0001" | "1001" = "0000") {
  const data = (await kisFetch(
    "/uapi/domestic-stock/v1/quotations/volume-rank",
    "FHPST01710000",
    {
      FID_COND_MRKT_DIV_CODE: "J",
      FID_COND_SCR_DIV_CODE: "20171",
      FID_INPUT_ISCD: market,
      FID_DIV_CLS_CODE: "1",
      FID_BLNG_CLS_CODE: "3",
      FID_TRGT_CLS_CODE: "111111111",
      FID_TRGT_EXLS_CLS_CODE: "1111111101",
      FID_INPUT_PRICE_1: "",
      FID_INPUT_PRICE_2: "",
      FID_VOL_CNT: "",
      FID_INPUT_DATE_1: "",
    },
  )) as {
    output: {
      hts_kor_isnm: string;
      mksc_shrn_iscd: string;
      stck_prpr: string;
      prdy_ctrt: string;
      acml_vol: string;
      acml_tr_pbmn: string;
    }[];
  };

  return data.output.slice(0, limit).map(
    (d): KisVolumeRankItem => ({
      code: d.mksc_shrn_iscd,
      name: d.hts_kor_isnm,
      price: Number(d.stck_prpr),
      changePct: Number(d.prdy_ctrt),
      volume: Number(d.acml_vol),
      tradingValue: Number(d.acml_tr_pbmn),
    }),
  );
}

// 시가총액 상위 API(FHPST01740000)는 한 번에 최대 30건만 주고 다음 조회가 안 된다.
// 그래서 가격대별로 나눠 각 구간의 시총 상위 30개를 받은 뒤 합쳐서 시총순으로 다시 자른다.
// 어떤 구간이 30건 꽉 찼는데 그 30위 시총이 최종 limit위보다 크면(=잘린 종목이 있을 수 있음)
// 경고 로그를 남긴다 — 그때는 구간을 더 잘게 나눠야 한다.
const MARKET_CAP_PRICE_BANDS: [string, string][] = [
  ["", "50000"],
  ["50000", "150000"],
  ["150000", "400000"],
  ["400000", ""],
];

export async function getMarketCapUniverse(
  limit = 50,
  market: "0001" | "1001" = "0001",
): Promise<KisVolumeRankItem[]> {
  type Row = {
    mksc_shrn_iscd: string;
    hts_kor_isnm: string;
    stck_prpr: string;
    prdy_ctrt: string;
    acml_vol: string;
    stck_avls: string; // 시가총액(억원)
  };
  const bands: Row[][] = [];
  for (const [min, max] of MARKET_CAP_PRICE_BANDS) {
    const data = (await kisFetch("/uapi/domestic-stock/v1/ranking/market-cap", "FHPST01740000", {
      fid_input_price_2: max,
      fid_cond_mrkt_div_code: "J",
      fid_cond_scr_div_code: "20174",
      fid_div_cls_code: "0",
      fid_input_iscd: market,
      fid_trgt_cls_code: "0",
      fid_trgt_exls_cls_code: "0",
      fid_input_price_1: min,
      fid_vol_cnt: "",
    })) as { output?: Row[] };
    bands.push(data.output ?? []);
  }

  const byCode = new Map<string, Row>();
  for (const row of bands.flat()) {
    // 우선주(종목코드 끝자리가 0이 아님: 005935 삼성전자우, 005387 현대차2우B 등)는 제외
    if (!row.mksc_shrn_iscd || !row.mksc_shrn_iscd.endsWith("0")) continue;
    byCode.set(row.mksc_shrn_iscd, row);
  }
  const ranked = [...byCode.values()].sort((a, b) => Number(b.stck_avls) - Number(a.stck_avls));
  const top = ranked.slice(0, limit);

  const cutoff = Number(top[top.length - 1]?.stck_avls ?? 0);
  bands.forEach((rows, i) => {
    if (rows.length >= 30 && Number(rows[rows.length - 1].stck_avls) > cutoff) {
      console.warn(`market-cap band ${MARKET_CAP_PRICE_BANDS[i].join("~")} may be truncated`);
    }
  });

  return top.map((d) => {
    const price = Number(d.stck_prpr);
    const volume = Number(d.acml_vol);
    return {
      code: d.mksc_shrn_iscd,
      name: d.hts_kor_isnm,
      price,
      changePct: Number(d.prdy_ctrt),
      volume,
      // 이 API엔 거래대금이 없어 누적거래량×현재가로 근사
      tradingValue: price * volume,
    };
  });
}

export type KisOverseasPrice = {
  last: string; // 현재가
  base: string; // 전일종가
  diff: string; // 대비
  rate: string; // 등락율
  tvol: string; // 거래량
};

export async function getOverseasCurrentPrice(excd: string, symb: string) {
  const data = (await kisFetch(
    "/uapi/overseas-price/v1/quotations/price",
    "HHDFS00000300",
    { AUTH: "", EXCD: excd, SYMB: symb },
  )) as { output: KisOverseasPrice };
  return data.output;
}

// 일자별 등락률(rate)이 output2 각 행에 이미 포함돼 있어, 현재가를 별도 호출하지 않고도
// 최근일 changePct를 구할 수 있다.
export type KisOverseasDailyBar = {
  date: string;
  close: number;
  volume: number;
  changePct: number;
};

// 미국 정규장 마감(16:00 ET) 전에는 일별시세 맨 앞에 당일 날짜 봉이 프리마켓/장중 가격과
// 그때까지의 거래량(프리마켓이면 평소의 0.1% 수준)으로 미리 내려온다. 이 봉을 종가로 쓰면
// "전일 종가 기준"이라는 전제가 깨지고 거래량 점수도 항상 0점이 되므로, 진행 중인 봉인지
// 판별해 걸러낸다.
// 미국 동부시간 기준 현재 날짜(YYYYMMDD)와 시각(HH:mm)
function usEasternNow() {
  const [date, time] = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/New_York",
    dateStyle: "short",
    timeStyle: "short",
  })
    .format(new Date())
    .split(" ");
  return { date: date.replace(/-/g, ""), time };
}

function isUsSessionInProgress(xymd: string) {
  const now = usEasternNow();
  return xymd === now.date && now.time < "16:00";
}

// output2는 최신일→과거 순으로 내려온다. GUBN "0"=일봉, MODP "0"=수정주가 미반영.
async function fetchOverseasDailyRows(excd: string, symb: string) {
  const data = (await kisFetch(
    "/uapi/overseas-price/v1/quotations/dailyprice",
    "HHDFS76240000",
    { AUTH: "", EXCD: excd, SYMB: symb, GUBN: "0", BYMD: "", MODP: "0" },
  )) as { output2: { xymd: string; clos: string; tvol: string; rate: string; sign: string }[] };
  return data.output2.filter((d) => d.xymd);
}

// 미국 장이 오늘(동부시간) 열리는지 — 거래일이면 프리마켓(04:00 ET)부터 당일 날짜 봉이
// 내려오고, 휴장일이면 직전 거래일 봉이 맨 앞에 남는다. 조회가 실패하면 열린 것으로 보고
// 평소대로 진행한다(휴장 판별 실패 때문에 정상 거래일 알림까지 빠지지 않도록).
export async function isUsMarketOpenToday() {
  try {
    const rows = await fetchOverseasDailyRows("NAS", "AAPL");
    return rows[0]?.xymd === usEasternNow().date;
  } catch (error) {
    console.error("US market open check failed:", error);
    return true;
  }
}

// 국내 장이 오늘(한국시간) 열렸는지 — 거래일이면 개장 후 당일 날짜 봉이 생기고, 휴장일이면
// 직전 거래일 봉이 마지막에 남는다. 조회 실패 시 열린 것으로 본다(위와 같은 이유).
export async function isDomesticMarketOpenToday() {
  try {
    const bars = await getDailyChart("005930", 1);
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" })
      .format(new Date())
      .replace(/-/g, "");
    return bars[bars.length - 1]?.date === today;
  } catch (error) {
    console.error("Domestic market open check failed:", error);
    return true;
  }
}

// 해외주식은 국내와 달리 거래대금순위 조회 API가 없어 고정 종목 리스트를 순회하며
// 종목별 일별시세만 조회한다.
export async function getOverseasDailyChart(excd: string, symb: string, count = 90) {
  const rows = await fetchOverseasDailyRows(excd, symb);

  // 최근 count개를 골라 과거→최신 순으로 뒤집음
  // sign: 1/2=상승, 4/5=하락 — rate 절대값에 부호를 붙여준다.
  return rows
    .filter((d) => !isUsSessionInProgress(d.xymd))
    .slice(0, count)
    .reverse()
    .map((d): KisOverseasDailyBar => {
      const rate = Math.abs(Number(d.rate));
      const falling = d.sign === "4" || d.sign === "5";
      return {
        date: d.xymd,
        close: Number(d.clos),
        volume: Number(d.tvol),
        changePct: falling ? -rate : rate,
      };
    });
}

export type KisIndexStatus = {
  aboveMa20: boolean;
  return20d: number | null; // 20거래일 수익률(%), 일별 데이터가 부족하면 null
};

// 코스피(0001)/코스닥(1001) 지수가 20일 이격도 기준으로 20일선 위에 있는지와 20일 수익률.
// output2는 최신일→과거 순으로 내려온다.
export async function getIndexStatus(indexCode: "0001" | "1001"): Promise<KisIndexStatus> {
  const data = (await kisFetch(
    "/uapi/domestic-stock/v1/quotations/inquire-index-daily-price",
    "FHPUP02120000",
    {
      FID_PERIOD_DIV_CODE: "D",
      FID_COND_MRKT_DIV_CODE: "U",
      FID_INPUT_ISCD: indexCode,
      FID_INPUT_DATE_1: yyyymmdd(new Date()),
    },
  )) as { output1: { d20_dsrt: string }; output2?: { bstp_nmix_prpr: string }[] };

  const closes = (data.output2 ?? []).map((d) => Number(d.bstp_nmix_prpr)).filter((c) => c > 0);
  return {
    aboveMa20: Number(data.output1.d20_dsrt) >= 100,
    return20d: closes.length > 20 ? (closes[0] / closes[20] - 1) * 100 : null,
  };
}
