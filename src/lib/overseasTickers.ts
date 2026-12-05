// 해외주식 코스픽 스캔 대상 — 나스닥 상위 30 + S&P500 시가총액 상위 30을 중복 제거해 고정.
// KIS 해외 API는 국내처럼 거래대금순위를 자동으로 뽑아주지 않아 직접 관리해야 한다.
// 시가총액 순위는 시간이 지나며 바뀌므로, 최신 구성으로 갱신하고 싶으면 이 배열만 고치면 된다.
// exchange는 KIS EXCD 파라미터 값(나스닥 NAS / 뉴욕 NYS).
// sector는 화면·알림에 "Honeywell (산업재)"처럼 이름 옆 괄호로 붙는다.
export type OverseasTicker = {
  symbol: string;
  exchange: "NAS" | "NYS";
  name: string;
  sector: string;
};

export const OVERSEAS_UNIVERSE: OverseasTicker[] = [
  // ── 나스닥 상위 30 ──────────────────────────────────────────────
  { symbol: "AAPL", exchange: "NAS", name: "Apple", sector: "IT하드웨어" },
  { symbol: "MSFT", exchange: "NAS", name: "Microsoft", sector: "소프트웨어" },
  { symbol: "NVDA", exchange: "NAS", name: "NVIDIA", sector: "반도체" },
  {
    symbol: "AMZN",
    exchange: "NAS",
    name: "Amazon",
    sector: "이커머스·클라우드",
  },
  { symbol: "GOOGL", exchange: "NAS", name: "Alphabet", sector: "인터넷·광고" },
  {
    symbol: "META",
    exchange: "NAS",
    name: "Meta Platforms",
    sector: "인터넷·광고",
  },
  { symbol: "AVGO", exchange: "NAS", name: "Broadcom", sector: "반도체" },
  { symbol: "TSLA", exchange: "NAS", name: "Tesla", sector: "전기차" },
  { symbol: "COST", exchange: "NAS", name: "Costco", sector: "유통" },
  { symbol: "NFLX", exchange: "NAS", name: "Netflix", sector: "미디어" },
  {
    symbol: "ASML",
    exchange: "NAS",
    name: "ASML Holding",
    sector: "반도체장비",
  },
  {
    symbol: "AMD",
    exchange: "NAS",
    name: "Advanced Micro Devices",
    sector: "반도체",
  },
  { symbol: "PEP", exchange: "NAS", name: "PepsiCo", sector: "음식료" },
  { symbol: "ADBE", exchange: "NAS", name: "Adobe", sector: "소프트웨어" },
  { symbol: "LIN", exchange: "NAS", name: "Linde", sector: "산업가스" },
  { symbol: "CSCO", exchange: "NAS", name: "Cisco", sector: "네트워크장비" },
  { symbol: "TMUS", exchange: "NAS", name: "T-Mobile US", sector: "통신" },
  { symbol: "INTU", exchange: "NAS", name: "Intuit", sector: "소프트웨어" },
  { symbol: "QCOM", exchange: "NAS", name: "Qualcomm", sector: "반도체" },
  {
    symbol: "TXN",
    exchange: "NAS",
    name: "Texas Instruments",
    sector: "반도체",
  },
  {
    symbol: "AMAT",
    exchange: "NAS",
    name: "Applied Materials",
    sector: "반도체장비",
  },
  {
    symbol: "ISRG",
    exchange: "NAS",
    name: "Intuitive Surgical",
    sector: "의료기기",
  },
  { symbol: "CMCSA", exchange: "NAS", name: "Comcast", sector: "미디어·통신" },
  { symbol: "HON", exchange: "NAS", name: "Honeywell", sector: "산업재" },
  { symbol: "BKNG", exchange: "NAS", name: "Booking Holdings", sector: "여행" },
  {
    symbol: "VRTX",
    exchange: "NAS",
    name: "Vertex Pharmaceuticals",
    sector: "제약·바이오",
  },
  {
    symbol: "PANW",
    exchange: "NAS",
    name: "Palo Alto Networks",
    sector: "사이버보안",
  },
  {
    symbol: "ADP",
    exchange: "NAS",
    name: "Automatic Data Processing",
    sector: "급여·인사관리",
  },
  {
    symbol: "GILD",
    exchange: "NAS",
    name: "Gilead Sciences",
    sector: "제약·바이오",
  },
  {
    symbol: "MU",
    exchange: "NAS",
    name: "Micron Technology",
    sector: "반도체",
  },

  // ── S&P500 시가총액 상위 30 중 나스닥 리스트와 겹치지 않는 종목 ──────
  {
    symbol: "BRKB",
    exchange: "NYS",
    name: "Berkshire Hathaway",
    sector: "지주·보험",
  },
  { symbol: "JPM", exchange: "NYS", name: "JPMorgan Chase", sector: "은행" },
  { symbol: "WMT", exchange: "NYS", name: "Walmart", sector: "유통" },
  { symbol: "LLY", exchange: "NYS", name: "Eli Lilly", sector: "제약" },
  { symbol: "V", exchange: "NYS", name: "Visa", sector: "결제" },
  { symbol: "ORCL", exchange: "NYS", name: "Oracle", sector: "소프트웨어" },
  { symbol: "MA", exchange: "NYS", name: "Mastercard", sector: "결제" },
  { symbol: "XOM", exchange: "NYS", name: "ExxonMobil", sector: "에너지" },
  {
    symbol: "JNJ",
    exchange: "NYS",
    name: "Johnson & Johnson",
    sector: "제약·헬스케어",
  },
  { symbol: "HD", exchange: "NYS", name: "Home Depot", sector: "유통" },
  {
    symbol: "PG",
    exchange: "NYS",
    name: "Procter & Gamble",
    sector: "생활용품",
  },
  { symbol: "ABBV", exchange: "NYS", name: "AbbVie", sector: "제약" },
  { symbol: "BAC", exchange: "NYS", name: "Bank of America", sector: "은행" },
  { symbol: "KO", exchange: "NYS", name: "Coca-Cola", sector: "음식료" },
  { symbol: "UNH", exchange: "NYS", name: "UnitedHealth", sector: "헬스케어" },
  { symbol: "CVX", exchange: "NYS", name: "Chevron", sector: "에너지" },
  { symbol: "WFC", exchange: "NYS", name: "Wells Fargo", sector: "은행" },
  { symbol: "CRM", exchange: "NYS", name: "Salesforce", sector: "소프트웨어" },
  { symbol: "IBM", exchange: "NYS", name: "IBM", sector: "IT서비스" },
  { symbol: "GE", exchange: "NYS", name: "GE Aerospace", sector: "항공우주" },
];
