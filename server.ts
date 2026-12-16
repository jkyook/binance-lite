import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import crypto from "crypto";
import fs from "fs";
import dotenv from "dotenv";
import { z } from "zod";
import { generateClaudeMarketInsights } from "./claudeInsightsBackend";
import { generateMarketInsights as generateGeminiMarketInsights } from "./geminiInsightsBackend";
import { generateGrokMarketInsights } from "./grokInsightsBackend";
import { chatWithClaude, chatWithGemini, chatWithGrok, type ChatMessage } from "./aiChatBackend";
import { computeScenarioLiq } from "./src/scenarioCalc";

dotenv.config();

// systemd 환경변수가 .env보다 먼저 있으면 dotenv는 덮어쓰지 않는다.
// 그 경우 오래된 XAI_API_KEY가 남아 Grok이 400(Incorrect API key)을 반환한다.
try {
  const envPath = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envPath)) {
    const parsed = dotenv.parse(fs.readFileSync(envPath));
    for (const name of ["XAI_API_KEY", "GROK_MODEL", "GEMINI_API_KEY", "CLAUDE_API_KEY", "AI_PROVIDER"]) {
      const fromFile = parsed[name];
      if (!fromFile) continue;
      if (process.env[name] !== fromFile) {
        console.warn(
          `[Server Init] ${name} process env differs from .env; using .env`
        );
        process.env[name] = fromFile;
      }
    }
  }
} catch (err) {
  console.warn("[Server Init] .env reparse skipped", err);
}

// 주문 입력 검증 스키마 — symbol/quantity/side/type 정합성 강제
const SymbolSchema = z
  .string()
  .trim()
  .min(1, "symbol은 비어 있을 수 없습니다.")
  .transform(s => s.toUpperCase())
  .refine(s => /^[A-Z0-9]+$/.test(s), {
    message: "symbol은 영문 대문자/숫자만 허용됩니다.",
  });

const QuantitySchema = z
  .union([z.number(), z.string()])
  .transform((v, ctx) => {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n) || n <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "quantity는 0보다 큰 유한한 숫자여야 합니다.",
      });
      return z.NEVER;
    }
    return n;
  });

const PriceSchema = z
  .union([z.number(), z.string()])
  .transform((v, ctx) => {
    const s = (typeof v === "number" ? v.toString() : String(v)).trim();
    if (!/^\d+(\.\d+)?$/.test(s) || !(Number(s) > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "price는 0보다 큰 유한한 숫자여야 합니다.",
      });
      return z.NEVER;
    }
    return s;
  });

const OrderSchema = z
  .object({
    symbol: SymbolSchema,
    side: z.enum(["BUY", "SELL"]),
    type: z.enum(["MARKET", "LIMIT"]),
    quantity: QuantitySchema,
    price: PriceSchema.optional(),
    reduceOnly: z.union([z.boolean(), z.string()]).optional(),
  })
  .superRefine((order, ctx) => {
    if (order.type === "LIMIT" && order.price === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["price"],
        message: "LIMIT 주문에는 price가 필수입니다.",
      });
    }
  });

const ModifyOrderSchema = z.object({
  symbol: SymbolSchema,
  orderId: z.union([z.number(), z.string()]),
  side: z.enum(["BUY", "SELL"]),
  quantity: QuantitySchema,
  price: PriceSchema,
});

const BatchOrderSchema = z.object({
  orders: z.array(OrderSchema).min(1, "orders는 최소 1건 이상이어야 합니다."),
});

const TelegramSendSchema = z.object({
  text: z.string().trim().min(1, "text는 비어 있을 수 없습니다.").max(3900, "텔레그램 메시지는 3900자 이하로 보내주세요."),
});

const BINANCE_API_KEY = process.env.BINANCE_API_KEY;
const BINANCE_API_SECRET = process.env.BINANCE_API_SECRET;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
function readSecret(name: string): string {
  let raw = (process.env[name] || "").trim();
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    raw = raw.slice(1, -1);
  }
  return raw;
}
const ORDER_PIN = readSecret("ORDER_PIN");

const BASE_URL = "https://fapi.binance.com";
const SPOT_BASE_URL = "https://api.binance.com";
const BAN_FILE = path.join(process.cwd(), "data", "binance_ban_until");

function readPersistedBanUntil(): number {
  const fromEnv = Number(process.env.BINANCE_BAN_UNTIL || 0);
  try {
    if (fs.existsSync(BAN_FILE)) {
      const n = Number(fs.readFileSync(BAN_FILE, "utf8").trim());
      if (Number.isFinite(n) && n > Date.now()) return Math.max(n, fromEnv || 0);
    }
  } catch {
    /* ignore */
  }
  return Number.isFinite(fromEnv) && fromEnv > Date.now() ? fromEnv : 0;
}

function persistBanUntil(until: number) {
  try {
    fs.mkdirSync(path.dirname(BAN_FILE), { recursive: true });
    fs.writeFileSync(BAN_FILE, String(until), "utf8");
  } catch (e) {
    console.warn("[Ban] persist failed:", (e as Error).message);
  }
}

let binanceBanUntil = readPersistedBanUntil();

// 정량적 거래 규칙(-4400) 제한: 신규 진입 주문 차단, reduceOnly만 허용.
const QUANT_RESTRICT_SHORT_MS = 5 * 60 * 1000;
const QUANT_RESTRICT_REPEAT_MS = 2 * 60 * 60 * 1000;
const QUANT_FILE = path.join(process.cwd(), "data", "quant_restriction.json");

function readQuantState(): { until: number; last: number; pending: boolean } {
  try {
    if (fs.existsSync(QUANT_FILE)) {
      const j = JSON.parse(fs.readFileSync(QUANT_FILE, "utf8"));
      return { until: Number(j.until) || 0, last: Number(j.last) || 0, pending: !!j.pending };
    }
  } catch {
    /* ignore */
  }
  return { until: 0, last: 0, pending: false };
}

function persistQuantState() {
  try {
    fs.mkdirSync(path.dirname(QUANT_FILE), { recursive: true });
    fs.writeFileSync(
      QUANT_FILE,
      JSON.stringify({ until: tradingRestrictedUntil, last: lastQuantViolationAt, pending: quantPending }),
      "utf8"
    );
  } catch (e) {
    console.warn("[Quant] persist failed:", (e as Error).message);
  }
}

const quantInit = readQuantState();
let tradingRestrictedUntil = quantInit.until;
let lastQuantViolationAt = quantInit.last;
// 해제 감시 대상 여부(제한이 걸린 뒤 아직 해제 확인·알림 전)
let quantPending = quantInit.pending;

function isReduceOnly(v: unknown): boolean {
  return v === true || (typeof v === "string" && v.toLowerCase() === "true");
}

function isQuantRuleError(code: unknown, msg: unknown): boolean {
  return code === -4400 || (typeof msg === "string" && /Quantitative Rules/i.test(msg));
}

function markQuantRestriction(): number {
  const now = Date.now();
  // 24h 내 반복 위반이면 2시간, 아니면 5분(바이낸스 공식 안내 기준)
  const repeated = lastQuantViolationAt > 0 && now - lastQuantViolationAt < 24 * 60 * 60 * 1000;
  lastQuantViolationAt = now;
  tradingRestrictedUntil = now + (repeated ? QUANT_RESTRICT_REPEAT_MS : QUANT_RESTRICT_SHORT_MS);
  quantPending = true;
  persistQuantState();
  return tradingRestrictedUntil;
}

function quantRestrictionError(): Error & Record<string, unknown> {
  const untilText = new Date(tradingRestrictedUntil).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  const error: any = new Error(
    `[-4400] Futures Trading Quantitative Rules 제한 중: ${untilText} KST까지 reduceOnly 주문만 허용됩니다. 신규/증가 주문 재시도를 차단했습니다.`
  );
  error.status = 423;
  error.code = -4400;
  error.restrictedUntil = tradingRestrictedUntil;
  return error;
}
if (binanceBanUntil > Date.now()) {
  console.warn(
    "[Server Init] Binance IP ban until",
    new Date(binanceBanUntil).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }),
    "KST (persisted)"
  );
}
// ── Binance REST 가중치 추적 · 자체 제한 ─────────────────────────────────────
// fapi IP 한도는 분당 2400 weight. 한도에 닿기 전(RATE_SOFT_LIMIT)에 읽기 요청을 스스로 지연시켜
// 418/-1003(IP 밴)을 피한다. 주문·취소(POST/DELETE)는 지연 없이 통과시킨다.
type RateGroup = "fapi" | "spot";
const RATE_LIMITS: Record<RateGroup, { hard: number; soft: number }> = {
  fapi: { hard: 2400, soft: Number(process.env.RATE_SOFT_LIMIT_FAPI || 1200) },
  spot: { hard: 6000, soft: Number(process.env.RATE_SOFT_LIMIT_SPOT || 3000) },
};
const RATE_MAX_WAIT_MS = 25_000;
const rateLog: Record<RateGroup, Array<{ t: number; w: number }>> = { fapi: [], spot: [] };
const rateHeader: Record<RateGroup, { used: number; at: number }> = {
  fapi: { used: 0, at: 0 },
  spot: { used: 0, at: 0 },
};
const rateEndpointStats = new Map<string, { count: number; weight: number; lastMin: Array<{ t: number; w: number }> }>();
let rateThrottleWaits = 0;
let rateThrottleRejects = 0;
let rateThrottleWaitedMs = 0;
const rateBootAt = Date.now();

function rateGroupOf(baseUrl: string): RateGroup {
  return baseUrl.includes("fapi.binance") ? "fapi" : "spot";
}

/** 엔드포인트별 IP weight (Binance 문서 기준). 주문 POST 는 IP weight 0. */
function endpointWeight(endpoint: string, method: string, params: Record<string, string> = {}): number {
  const hasSymbol = !!params.symbol;
  if (method === "POST") return endpoint.includes("batchOrders") ? 5 : 0;
  if (method === "DELETE") return 1;
  if (endpoint.includes("/fapi/v1/income")) return 30;
  if (endpoint.includes("/fapi/v1/userTrades")) return 5;
  if (endpoint.includes("/fapi/v2/account") || endpoint.includes("/fapi/v2/positionRisk")) return 5;
  if (endpoint.includes("/fapi/v1/openOrders")) return hasSymbol ? 1 : 40;
  if (endpoint.includes("/fapi/v1/premiumIndex")) return hasSymbol ? 1 : 10;
  if (endpoint.includes("/fapi/v1/apiTradingStatus")) return hasSymbol ? 1 : 10;
  if (endpoint.includes("/fapi/v1/ticker/bookTicker")) return hasSymbol ? 2 : 5;
  if (endpoint.includes("/fapi/v1/exchangeInfo")) return 1;
  if (endpoint.includes("/api/v3/account")) return 20;
  if (endpoint.includes("/api/v3/ticker/price")) return hasSymbol ? 2 : 4;
  if (endpoint.includes("/sapi/")) return 60;
  return 5;
}

function rateWindowWeight(g: RateGroup, now = Date.now()): number {
  const log = rateLog[g];
  while (log.length && now - log[0].t > 60_000) log.shift();
  let sum = 0;
  for (const e of log) sum += e.w;
  // 서버 헤더값(x-mbx-used-weight-1m)이 최근 것이면 더 큰 쪽을 신뢰 (다른 프로세스·브라우저 호출 포함)
  const h = rateHeader[g];
  return now - h.at < 15_000 ? Math.max(sum, h.used) : sum;
}

function rateRecord(g: RateGroup, endpoint: string, method: string, w: number) {
  const now = Date.now();
  rateLog[g].push({ t: now, w });
  const key = `${method} ${endpoint}`;
  let st = rateEndpointStats.get(key);
  if (!st) {
    st = { count: 0, weight: 0, lastMin: [] };
    rateEndpointStats.set(key, st);
  }
  st.count += 1;
  st.weight += w;
  st.lastMin.push({ t: now, w });
  while (st.lastMin.length && now - st.lastMin[0].t > 60_000) st.lastMin.shift();
}

function rateNoteHeaders(g: RateGroup, response: { headers: { get(n: string): string | null } }) {
  const raw = response.headers.get("x-mbx-used-weight-1m") || response.headers.get("x-mbx-used-weight");
  const used = Number(raw);
  if (Number.isFinite(used) && used >= 0) rateHeader[g] = { used, at: Date.now() };
}

/** 읽기 요청: 한도(soft) 여유가 생길 때까지 대기, 끝내 안 나면 밴 없이 429 로 거절. 주문(POST/DELETE)은 즉시 통과. */
async function rateAcquire(g: RateGroup, endpoint: string, method: string, w: number) {
  const bypass = method === "POST" || method === "DELETE" || w <= 0;
  if (!bypass) {
    const soft = RATE_LIMITS[g].soft;
    const startedAt = Date.now();
    let waited = false;
    while (rateWindowWeight(g) + w > soft) {
      if (Date.now() - startedAt > RATE_MAX_WAIT_MS) {
        rateThrottleRejects += 1;
        const err: any = new Error(
          `[자체제한] ${g} 분당 weight ${rateWindowWeight(g)}/${RATE_LIMITS[g].hard} (soft ${soft}) — ${endpoint} 요청을 보류했습니다. 잠시 후 다시 시도하세요.`
        );
        err.status = 429;
        err.selfThrottled = true;
        throw err;
      }
      if (!waited) {
        waited = true;
        rateThrottleWaits += 1;
        console.warn(`[RateLimit] ${g} ${rateWindowWeight(g)}+${w} > soft ${soft} — ${method} ${endpoint} 대기`);
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    if (waited) rateThrottleWaitedMs += Date.now() - startedAt;
  }
  rateRecord(g, endpoint, method, w);
}

function rateSnapshot() {
  const now = Date.now();
  const top = Array.from(rateEndpointStats.entries())
    .map(([k, v]) => ({
      endpoint: k,
      callsSinceBoot: v.count,
      weightSinceBoot: v.weight,
      callsLastMin: v.lastMin.filter((e) => now - e.t <= 60_000).length,
      weightLastMin: v.lastMin.filter((e) => now - e.t <= 60_000).reduce((a, e) => a + e.w, 0),
    }))
    .sort((a, b) => b.weightSinceBoot - a.weightSinceBoot)
    .slice(0, 15);
  return {
    uptimeSec: Math.round((now - rateBootAt) / 1000),
    fapi: { window1m: rateWindowWeight("fapi", now), soft: RATE_LIMITS.fapi.soft, hard: RATE_LIMITS.fapi.hard, headerUsed: rateHeader.fapi },
    spot: { window1m: rateWindowWeight("spot", now), soft: RATE_LIMITS.spot.soft, hard: RATE_LIMITS.spot.hard, headerUsed: rateHeader.spot },
    throttle: { waits: rateThrottleWaits, rejects: rateThrottleRejects, waitedSec: Math.round(rateThrottleWaitedMs / 1000) },
    banUntil: binanceBanUntil > now ? binanceBanUntil : 0,
    topEndpoints: top,
  };
}
setInterval(() => {
  const w = rateWindowWeight("fapi");
  if (w >= RATE_LIMITS.fapi.soft * 0.8) console.warn(`[RateLimit] fapi 분당 weight ${w}/${RATE_LIMITS.fapi.hard} (soft ${RATE_LIMITS.fapi.soft})`);
}, 15_000);

let spotTickerCache: { at: number; map: Record<string, number> } | null = null;
let bookTickerCache: {
  at: number;
  map: Record<string, { bidPrice: string; askPrice: string }>;
} | null = null;
const BOOK_TICKER_CACHE_MS = 2_000;
let walletOverviewCache: { at: number; data: any } | null = null;
let walletDetailsCache: { at: number; data: any } | null = null;
const WALLET_OVERVIEW_CACHE_MS = 180_000; // 3분
const WALLET_DETAILS_CACHE_MS = 180_000;
const WALLET_DETAIL_GAP_MS = 450; // 상세 API 사이 간격 (IP 제한 완화)
let trades24hCache: { at: number; data: any } | null = null;
const TRADES_24H_CACHE_MS = 300_000; // 5분 — 증분 스캔과 함께 userTrades 호출 최소화
let coinMarketCapCache: { at: number; caps: Record<string, number> } | null = null;
const COIN_MARKET_CAP_CACHE_MS = 15 * 60 * 1000;

async function loadCoinMarketCaps(): Promise<Record<string, number>> {
  if (coinMarketCapCache && Date.now() - coinMarketCapCache.at < COIN_MARKET_CAP_CACHE_MS) {
    return coinMarketCapCache.caps;
  }
  const url =
    "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&sparkline=false";
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    if (coinMarketCapCache) return coinMarketCapCache.caps;
    throw new Error(`시가총액 조회 실패 (${response.status})`);
  }
  const rows = await response.json();
  const caps: Record<string, number> = {};
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const sym = String(row?.symbol || "").trim().toUpperCase();
      const cap = Number(row?.market_cap);
      if (!sym || !(cap > 0) || caps[sym] != null) continue;
      caps[sym] = cap;
    }
  }
  if (Object.keys(caps).length < 20) {
    if (coinMarketCapCache) return coinMarketCapCache.caps;
    throw new Error("시가총액 데이터가 비어 있습니다.");
  }
  coinMarketCapCache = { at: Date.now(), caps };
  return caps;
}

const DEFAULT_JUPITER_WALLET = "8nX7ULNGGapgbYrJzFsgKyPYog8jXtKREcWEMyvSjZG9";
const JUPITER_WALLET = (process.env.JUPITER_WALLET || DEFAULT_JUPITER_WALLET).trim();
const JUPITER_PORTFOLIO_CACHE_MS = 60_000;
let jupiterPortfolioCache: { at: number; data: any } | null = null;
const jupiterSymbolCache: Record<string, string> = {
  "11111111111111111111111111111111": "SOL",
  So11111111111111111111111111111111111111112: "SOL",
};
const JUPITER_PLATFORM_NAMES: Record<string, string> = {
  "wallet-tokens": "Holdings",
  "jupiter-exchange": "Jupiter",
  "jupiter-governance": "Jupiter DAO",
  orca: "Orca",
  raydium: "Raydium",
  "native-stake": "Validators",
};

console.log("[Server Init] BINANCE_API_KEY is", BINANCE_API_KEY ? "CONFIGURED" : "MISSING");
console.log("[Server Init] BINANCE_API_SECRET is", BINANCE_API_SECRET ? "CONFIGURED" : "MISSING");
console.log("[Server Init] GEMINI_API_KEY is", process.env.GEMINI_API_KEY ? "CONFIGURED" : "MISSING");
console.log("[Server Init] CLAUDE_API_KEY is", process.env.CLAUDE_API_KEY ? "CONFIGURED" : "MISSING");
console.log("[Server Init] XAI_API_KEY is", process.env.XAI_API_KEY ? "CONFIGURED" : "MISSING");
console.log("[Server Init] TELEGRAM_BOT_TOKEN is", TELEGRAM_BOT_TOKEN ? "CONFIGURED" : "MISSING");
console.log("[Server Init] TELEGRAM_CHAT_ID is", TELEGRAM_CHAT_ID ? "CONFIGURED" : "MISSING");
console.log("[Server Init] JUPITER_WALLET is", JUPITER_WALLET ? JUPITER_WALLET.slice(0, 4) + "…" + JUPITER_WALLET.slice(-4) : "MISSING");
console.log("[Server Init] ORDER_PIN is", ORDER_PIN ? "CONFIGURED" : "MISSING — orders blocked");

let lastKnownIp = "unknown";
fetch("https://api.ipify.org?format=json")
  .then(res => res.json())
  .then(data => {
    lastKnownIp = data.ip;
    console.log("[Server Init] External IP:", lastKnownIp);
  })
  .catch(() => console.warn("[Server Init] Could not determine external IP"));

function jupiterPlatformName(id: string): string {
  if (JUPITER_PLATFORM_NAMES[id]) return JUPITER_PLATFORM_NAMES[id];
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function jupiterTokenQty(amount: any): number {
  if (!amount || typeof amount !== "object") return 0;
  const raw = Number(amount.raw);
  const decimals = Number(amount.decimals ?? 0);
  if (!Number.isFinite(raw) || !Number.isFinite(decimals)) return 0;
  return raw / Math.pow(10, decimals);
}

function jupiterTokenRows(
  list: any[] | undefined,
  side: "balance" | "stake" | "supply" | "borrow" | "reward"
): Array<{ mint: string; qty: number; usd: number; side: string }> {
  if (!Array.isArray(list)) return [];
  const rows: Array<{ mint: string; qty: number; usd: number; side: string }> = [];
  for (const item of list) {
    const data = item?.data || {};
    const mint = String(data.address || "");
    const usd = Number(item?.value);
    const qty = jupiterTokenQty(data.amount);
    if (!mint || !Number.isFinite(usd)) continue;
    if (Math.abs(usd) < 0.01 && Math.abs(qty) < 1e-9) continue;
    rows.push({ mint, qty, usd, side });
  }
  return rows;
}

async function lookupJupiterSymbols(mints: string[]): Promise<void> {
  const missing = Array.from(new Set(mints.filter((mint) => mint && !jupiterSymbolCache[mint])));
  for (let i = 0; i < missing.length; i += 20) {
    const chunk = missing.slice(i, i + 20);
    const url = `https://datapi.jup.ag/v1/assets/search?query=${encodeURIComponent(chunk.join(","))}`;
    try {
      const response = await fetch(url, { headers: { accept: "application/json" } });
      if (!response.ok) continue;
      const rows = await response.json();
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const id = String(row?.id || row?.address || "");
        const symbol = String(row?.symbol || "").trim();
        if (id && symbol) jupiterSymbolCache[id] = symbol;
      }
    } catch (err: any) {
      console.warn("[Jupiter] symbol lookup failed:", err?.message || err);
    }
  }
}

function requireOrderPin(req: express.Request, res: express.Response): boolean {
  if (hasValidSession(req)) return true;
  if (!ORDER_PIN) {
    res.status(503).json({ error: "ORDER_PIN이 설정되지 않아 주문이 차단되었습니다." });
    return false;
  }
  const given = String(req.get("x-order-pin") || "");
  const a = Buffer.from(given);
  const b = Buffer.from(ORDER_PIN);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ error: "주문 비밀번호가 올바르지 않습니다." });
    return false;
  }
  return true;
}

const SESSION_COOKIE = "bl_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const loginFailures = new Map<string, { count: number; lockUntil: number }>();

function sessionSecret(): Buffer {
  return crypto.createHash("sha256").update(`binance-lite-session-v1|${ORDER_PIN}`).digest();
}

function signSession(exp: number): string {
  const sig = crypto.createHmac("sha256", sessionSecret()).update(String(exp)).digest("hex");
  return `${exp}.${sig}`;
}

function hasValidSession(req: express.Request): boolean {
  if (!ORDER_PIN) return false;
  const raw = String(req.headers.cookie || "");
  let token = "";
  // x10 화면(다른 사이트)에서는 아이폰 Safari 가 쿠키를 막으므로, 같은 서명 토큰을 Authorization 헤더로도 받는다
  const auth = String(req.get("authorization") || "");
  if (auth.startsWith("Bearer ")) token = auth.slice(7).trim();
  if (!token) for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${SESSION_COOKIE}=`)) continue;
    token = decodeURIComponent(trimmed.slice(SESSION_COOKIE.length + 1));
    break;
  }
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = Number(token.slice(0, dot));
  const sig = token.slice(dot + 1);
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[0-9a-f]+$/i.test(sig)) return false;
  const expected = crypto.createHmac("sha256", sessionSecret()).update(String(exp)).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  return true;
}

function clientIp(req: express.Request): string {
  const cf = String(req.get("cf-connecting-ip") || "").trim();
  if (cf) return cf;
  const xff = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  return xff || req.ip || "local";
}

function pinMatches(given: string): boolean {
  if (!ORDER_PIN) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(ORDER_PIN);
  if (a.length !== b.length) {
    crypto.timingSafeEqual(b, b);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function writeSessionCookie(res: express.Response, secure: boolean): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const value = signSession(exp);
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    "HttpOnly",
    "Path=/",
    secure ? "SameSite=None" : "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push("Secure", "Partitioned");
  res.setHeader("Set-Cookie", parts.join("; "));
  return value;
}

function clearSessionCookie(res: express.Response) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=None; Secure; Partitioned; Max-Age=0`
  );
}

async function fetchJupiterPortfolio() {
  const url = `https://api.jup.ag/portfolio/v2/positions/${encodeURIComponent(JUPITER_WALLET)}?unpriced=false`;
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      origin: "https://jup.ag",
      referer: "https://jup.ag/",
    },
  });
  if (!response.ok) {
    const text = await response.text();
    const error: any = new Error(`Jupiter portfolio ${response.status}: ${text.slice(0, 180)}`);
    error.status = response.status >= 400 && response.status < 600 ? response.status : 502;
    throw error;
  }
  const payload = await response.json();
  const groups = new Map<
    string,
    {
      id: string;
      name: string;
      usd: number;
      rows: Array<{ mint: string; qty: number; usd: number; side: string }>;
    }
  >();

  for (const fetcher of payload?.fetcherResults || []) {
    for (const element of fetcher?.elements || []) {
      const usd = Number(element?.value);
      if (!Number.isFinite(usd) || Math.abs(usd) < 0.01) continue;
      const id = String(element.platformId || fetcher.id || "other");
      let group = groups.get(id);
      if (!group) {
        group = { id, name: jupiterPlatformName(id), usd: 0, rows: [] };
        groups.set(id, group);
      }
      group.usd += usd;
      const data = element.data || {};
      const supply = jupiterTokenRows(data.suppliedAssets, "supply");
      const borrow = jupiterTokenRows(data.borrowedAssets, "borrow");
      const reward = jupiterTokenRows(data.rewardAssets, "reward").filter((row) => Math.abs(row.usd) >= 1);
      if (supply.length || borrow.length) {
        group.rows.push(...supply, ...borrow, ...reward);
      } else {
        const side = element.label === "Staked" ? "stake" : "balance";
        group.rows.push(...jupiterTokenRows(data.assets, side), ...reward);
      }
    }
  }

  await lookupJupiterSymbols(
    Array.from(groups.values()).flatMap((group) => group.rows.map((row) => row.mint))
  );

  const summarized = Array.from(groups.values())
    .map((group) => {
      const merged = new Map<string, { symbol: string; qty: number; usd: number; side: string }>();
      for (const row of group.rows) {
        const key = `${row.side}:${row.mint}`;
        const symbol = jupiterSymbolCache[row.mint] || `${row.mint.slice(0, 4)}…`;
        const prev = merged.get(key);
        if (prev) {
          prev.qty += row.qty;
          prev.usd += row.usd;
        } else {
          merged.set(key, { symbol, qty: row.qty, usd: row.usd, side: row.side });
        }
      }
      return {
        id: group.id,
        name: group.name,
        usd: group.usd,
        rows: Array.from(merged.values()).sort((a, b) => Math.abs(b.usd) - Math.abs(a.usd)),
      };
    })
    .filter((group) => Math.abs(group.usd) >= 0.01)
    .sort((a, b) => Math.abs(b.usd) - Math.abs(a.usd));

  return {
    address: JUPITER_WALLET,
    quote: "USD",
    totalUsd: summarized.reduce((sum, group) => sum + group.usd, 0),
    groups: summarized,
    updatedAt: Date.now(),
    cached: false,
    note: "Jupiter portfolio USD. Not included in Binance collateral.",
  };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Use JSON middleware at the top level
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  const x10Origin = "https://x10-azure.vercel.app";
  app.use((req, res, next) => {
    res.setHeader(
      "Content-Security-Policy",
      "frame-ancestors 'self' https://x10-azure.vercel.app"
    );
    if (req.get("origin") === x10Origin) {
      res.setHeader("Access-Control-Allow-Origin", x10Origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Vary", "Origin");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  const loginSecure = (req: express.Request) =>
    req.secure || String(req.get("x-forwarded-proto") || "").split(",")[0].trim() === "https";

  app.get("/api/session", (req, res) => {
    if (!hasValidSession(req)) {
      res.status(401).json({ ok: false });
      return;
    }
    res.json({ ok: true });
  });

  app.post("/api/login", (req, res) => {
    const asJson = String(req.get("accept") || "").includes("application/json");
    const deny = (status: number, error: string, redirect: string) => {
      if (asJson) {
        res.status(status).json({ ok: false, error });
        return;
      }
      res.redirect(303, redirect);
    };
    if (!ORDER_PIN) {
      res.status(503).json({ error: "ORDER_PIN이 설정되지 않았습니다." });
      return;
    }
    const ip = clientIp(req);
    const now = Date.now();
    const attempt = loginFailures.get(ip);
    if (attempt && attempt.lockUntil > now) {
      deny(429, "잠시 후 다시 시도해 주세요.", "/?login=lock");
      return;
    }
    const password = String(req.body?.password || "");
    if (!pinMatches(password)) {
      const count = (attempt && attempt.lockUntil <= now ? attempt.count : attempt?.count || 0) + 1;
      const lockUntil = count >= 8 ? now + 15 * 60 * 1000 : 0;
      loginFailures.set(ip, { count: lockUntil ? 0 : count, lockUntil });
      deny(401, "비밀번호가 맞지 않습니다.", "/?login=fail");
      return;
    }
    loginFailures.delete(ip);
    const token = writeSessionCookie(res, loginSecure(req));
    if (asJson) {
      // x10 화면용: 토큰은 x10 출처(CORS 허용된 곳)의 요청에만 돌려준다
      res.json(req.get("origin") === x10Origin ? { ok: true, token } : { ok: true });
      return;
    }
    res.redirect(303, "/");
  });

  app.post("/api/logout", (_req, res) => {
    clearSessionCookie(res);
    res.redirect(303, "/");
  });

  app.use("/api", (req, res, next) => {
    if (hasValidSession(req)) {
      next();
      return;
    }
    res.status(401).json({ error: "로그인이 필요합니다." });
  });

  // Logging middleware
  app.use((req, res, next) => {
    if (req.url.startsWith("/api")) {
      console.log(`[Incoming Request] ${req.method} ${req.url}`);
    }
    next();
  });

  const sendApiError = (res: express.Response, err: any) => {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    res.status(status).json({
      error: err?.message || "API request failed",
      ...(err?.banUntil ? { banUntil: err.banUntil } : {}),
      ...(err?.code ? { code: err.code } : {}),
      ...(err?.restrictedUntil ? { restrictedUntil: err.restrictedUntil } : {}),
    });
  };

  // AI 라우트는 Router보다 먼저 등록 (구버전 프로세스·라우팅 이슈 방지)
  app.post("/api/ai/market-insights", async (req, res) => {
    try {
      const { symbol, priceData } = req.body ?? {};
      if (!symbol || typeof symbol !== "string" || !Array.isArray(priceData)) {
        res.status(400).json({ error: "요청 본문에 symbol(문자열)과 priceData(배열)가 필요합니다." });
        return;
      }

      const sym = symbol.trim();
      const provider = selectAiProvider(req.body?.provider);

      // Helper: billing/quota errors can fall back to another configured provider.
      const isBillingError = (err: any) =>
        err?.status === 402 ||
        err?.status === 429 ||
        /credit balance|insufficient.*(credit|fund)|quota|billing|rate limit/i.test(err?.message ?? "");

      let insight;
      if (provider === "claude") {
        try {
          insight = await generateClaudeMarketInsights(requireEnv("CLAUDE_API_KEY"), sym, priceData);
        } catch (claudeErr: any) {
          if (isBillingError(claudeErr) && process.env.GEMINI_API_KEY) {
            // Claude 크레딧 부족 → Gemini로 자동 전환
            console.warn("[AI] Claude 크레딧 부족 – Gemini로 전환합니다.");
            insight = await generateGeminiMarketInsights(requireEnv("GEMINI_API_KEY"), sym, priceData);
          } else if (isBillingError(claudeErr)) {
            res.status(402).json({
              error: "Claude API 크레딧이 부족합니다. Anthropic Plans & Billing에서 크레딧을 충전하거나, .env에 GEMINI_API_KEY를 설정하세요."
            });
            return;
          } else {
            throw claudeErr;
          }
        }
      } else if (provider === "grok") {
        try {
          insight = await generateGrokMarketInsights(requireEnv("XAI_API_KEY"), sym, priceData);
        } catch (grokErr: any) {
          if (isBillingError(grokErr) && process.env.GEMINI_API_KEY) {
            console.warn("[AI] Grok 크레딧 부족 – Gemini로 전환합니다.");
            insight = await generateGeminiMarketInsights(requireEnv("GEMINI_API_KEY"), sym, priceData);
          } else if (isBillingError(grokErr) && process.env.CLAUDE_API_KEY) {
            console.warn("[AI] Grok 크레딧 부족 – Claude로 전환합니다.");
            insight = await generateClaudeMarketInsights(requireEnv("CLAUDE_API_KEY"), sym, priceData);
          } else if (isBillingError(grokErr)) {
            res.status(402).json({
              error: "Grok API 크레딧 또는 사용량 한도가 부족합니다. xAI Console에서 결제/한도를 확인하거나, .env에 GEMINI_API_KEY 또는 CLAUDE_API_KEY를 설정하세요."
            });
            return;
          } else {
            throw grokErr;
          }
        }
      } else {
        try {
          insight = await generateGeminiMarketInsights(requireEnv("GEMINI_API_KEY"), sym, priceData);
        } catch (geminiErr: any) {
          if (isBillingError(geminiErr) && process.env.CLAUDE_API_KEY) {
            console.warn("[AI] Gemini 크레딧 부족 – Claude로 전환합니다.");
            insight = await generateClaudeMarketInsights(requireEnv("CLAUDE_API_KEY"), sym, priceData);
          } else {
            throw geminiErr;
          }
        }
      }

      res.json(insight);
    } catch (err: any) {
      console.error("[AI market-insights]", err);
      const status = err.message?.includes("환경변수") ? 503 : 500;
      res.status(status).json({ error: err.message || "AI 분석에 실패했습니다." });
    }
  });

  app.post("/api/ai/chat", async (req, res) => {
    try {
      const { messages, context, symbol } = req.body ?? {};
      if (!Array.isArray(messages) || messages.length === 0) {
        res.status(400).json({ error: "messages 배열이 필요합니다." });
        return;
      }
      const normalized: ChatMessage[] = messages
        .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 8000) }))
        .slice(-20);
      if (normalized.length === 0 || normalized[normalized.length - 1].role !== "user") {
        res.status(400).json({ error: "마지막 메시지는 user여야 합니다." });
        return;
      }

      const provider = selectAiProvider(req.body?.provider);
      const ctx = [
        typeof symbol === "string" ? `심볼: ${symbol}` : "",
        typeof context === "string" ? context.slice(0, 4000) : "",
      ]
        .filter(Boolean)
        .join("\n");

      const isBillingError = (err: any) =>
        err?.status === 402 ||
        err?.status === 429 ||
        /credit balance|insufficient.*(credit|fund)|quota|billing|rate limit/i.test(err?.message ?? "");

      let reply = "";
      const run = async (p: "gemini" | "claude" | "grok") => {
        if (p === "claude") return chatWithClaude(requireEnv("CLAUDE_API_KEY"), normalized, ctx);
        if (p === "grok") return chatWithGrok(requireEnv("XAI_API_KEY"), normalized, ctx);
        return chatWithGemini(requireEnv("GEMINI_API_KEY"), normalized, ctx);
      };

      const fallbackOrder: Array<"gemini" | "claude" | "grok"> = ["gemini", "claude", "grok"].filter(
        (p) => p !== provider
      ) as Array<"gemini" | "claude" | "grok">;

      try {
        reply = await run(provider);
      } catch (err: any) {
        if (!isBillingError(err)) throw err;
        let lastErr: any = err;
        let ok = false;
        for (const alt of fallbackOrder) {
          const hasKey =
            (alt === "gemini" && process.env.GEMINI_API_KEY) ||
            (alt === "claude" && process.env.CLAUDE_API_KEY) ||
            (alt === "grok" && process.env.XAI_API_KEY);
          if (!hasKey) continue;
          try {
            console.warn(`[AI chat] ${provider} 한도 – ${alt}로 전환`);
            reply = await run(alt);
            ok = true;
            break;
          } catch (e2: any) {
            lastErr = e2;
            if (!isBillingError(e2)) throw e2;
          }
        }
        if (!ok) {
          res.status(402).json({
            error:
              "AI API 크레딧/한도가 부족합니다. Gemini(AI Studio)·Claude·Grok 중 하나 이상을 충전하거나 .env 키를 확인하세요.",
          });
          return;
        }
        void lastErr;
      }

      res.json({ reply });
    } catch (err: any) {
      console.error("[AI chat]", err);
      const status = err.message?.includes("환경변수") ? 503 : 500;
      res.status(status).json({ error: err.message || "AI 채팅에 실패했습니다." });
    }
  });

  const apiRouter = express.Router();

  apiRouter.get("/health", async (req, res) => {
    try {
      const ipRes = await fetch("https://api.ipify.org?format=json");
      const ipData = await ipRes.json().catch(() => ({ ip: lastKnownIp }));
      res.json({ status: "ok", ip: ipData.ip });
    } catch (e) {
      res.json({ status: "ok", ip: lastKnownIp });
    }
  });

  apiRouter.get("/telegram/status", async (req, res) => {
    res.json({
      configured: Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID),
      hasBotToken: Boolean(TELEGRAM_BOT_TOKEN),
      hasChatId: Boolean(TELEGRAM_CHAT_ID),
    });
  });

  apiRouter.get("/telegram/updates", async (req, res) => {
    try {
      const data = await telegramRequest("getUpdates");
      const chats = Array.isArray(data?.result)
        ? data.result
            .map((update: any) => update.message?.chat || update.channel_post?.chat)
            .filter(Boolean)
            .map((chat: any) => ({
              id: chat.id,
              type: chat.type,
              title: chat.title,
              username: chat.username,
              firstName: chat.first_name,
              lastName: chat.last_name,
            }))
        : [];
      res.json({ chats });
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.post("/telegram/send", async (req, res) => {
    const parsed = TelegramSendSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(i => `${i.path.join(".") || "body"}: ${i.message}`);
      res.status(400).json({ error: `요청 검증 실패: ${issues.join("; ")}` });
      return;
    }

    try {
      const data = await telegramRequest("sendMessage", {
        chat_id: requireTelegramChatId(),
        text: parsed.data.text,
        disable_web_page_preview: true,
      });
      res.json({ ok: true, messageId: data?.result?.message_id });
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/trading-status", async (_req, res) => {
    const local = {
      restricted: Date.now() < tradingRestrictedUntil,
      restrictedUntil: tradingRestrictedUntil > Date.now() ? tradingRestrictedUntil : 0,
    };
    try {
      const data = await binanceRequest("/fapi/v1/apiTradingStatus");
      const symbolRestricted = data?.indicators
        ? Object.values(data.indicators).some((arr: any) => Array.isArray(arr) && arr.some((i: any) => i?.isLocked))
        : false;
      res.json({ ...local, binance: data, binanceLocked: !!data?.isLocked || symbolRestricted });
    } catch (err: any) {
      // 상태 조회 실패는 로컬 상태만 돌려준다 (UI 폴링이 에러로 번지지 않게)
      res.json({ ...local, binance: null, binanceError: err?.message });
    }
  });

  apiRouter.post("/futures/batch-order", async (req, res) => {
    if (!requireOrderPin(req, res)) return;
    console.log("[Route Hit] POST /api/futures/batch-order");
    const parsed = BatchOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(i => `${i.path.join(".") || "body"}: ${i.message}`);
      res.status(400).json({ error: `요청 검증 실패: ${issues.join("; ")}` });
      return;
    }
    try {
      if (Date.now() < tradingRestrictedUntil && !parsed.data.orders.every(o => isReduceOnly(o.reduceOnly))) {
        throw quantRestrictionError();
      }
      const normalizedOrders = parsed.data.orders.map(o => {
        const out: Record<string, unknown> = {
          symbol: o.symbol,
          side: o.side,
          type: o.type,
          quantity: o.quantity.toString(),
        };
        if (o.price !== undefined) out.price = o.price;
        if (o.type === "LIMIT") out.timeInForce = "GTC";
        if (o.reduceOnly !== undefined) out.reduceOnly = o.reduceOnly.toString();
        return out;
      });

      const params: Record<string, string> = {
        batchOrders: JSON.stringify(normalizedOrders),
      };

      const data = await binanceRequest("/fapi/v1/batchOrders", "POST", params);
      // batchOrders는 HTTP 200이어도 항목별 {code,msg}로 -4400이 올 수 있다.
      if (Array.isArray(data) && data.some((r: any) => isQuantRuleError(r?.code, r?.msg))) {
        markQuantRestriction();
      }
      res.json(data);
    } catch (err: any) {
      console.error("[Batch Order Error]", err.message);
      sendApiError(res, err);
    }
  });

  apiRouter.post("/futures/order", async (req, res) => {
    if (!requireOrderPin(req, res)) return;
    console.log("[Route Hit] POST /api/futures/order");
    const parsed = OrderSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(i => `${i.path.join(".") || "body"}: ${i.message}`);
      res.status(400).json({ error: `요청 검증 실패: ${issues.join("; ")}` });
      return;
    }
    try {
      const { symbol, side, type, quantity, reduceOnly, price } = parsed.data;
      if (Date.now() < tradingRestrictedUntil && !isReduceOnly(reduceOnly)) {
        throw quantRestrictionError();
      }
      const params: Record<string, string> = {
        symbol,
        side,
        type,
        quantity: quantity.toString(),
      };
      if (reduceOnly !== undefined) params.reduceOnly = reduceOnly.toString();
      if (price !== undefined) params.price = price;
      if (type === "LIMIT") params.timeInForce = "GTC";

      const data = await binanceRequest("/fapi/v1/order", "POST", params);
      res.json(data);
    } catch (err: any) {
      console.error("[Order Error]", err.message);
      sendApiError(res, err);
    }
  });

  /** 지정가 미체결 주문의 가격/수량만 변경(취소 없이) — Binance Futures
   * "Modify Order"(PUT /fapi/v1/order). LIMIT 주문에만 적용 가능. */
  apiRouter.put("/futures/order", async (req, res) => {
    if (!requireOrderPin(req, res)) return;
    console.log("[Route Hit] PUT /api/futures/order");
    const parsed = ModifyOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(i => `${i.path.join(".") || "body"}: ${i.message}`);
      res.status(400).json({ error: `요청 검증 실패: ${issues.join("; ")}` });
      return;
    }
    try {
      const { symbol, orderId, side, quantity, price } = parsed.data;
      if (Date.now() < tradingRestrictedUntil) {
        throw quantRestrictionError();
      }
      const params: Record<string, string> = {
        symbol,
        orderId: orderId.toString(),
        side,
        quantity: quantity.toString(),
        price,
      };
      const data = await binanceRequest("/fapi/v1/order", "PUT", params);
      res.json(data);
    } catch (err: any) {
      console.error("[Modify Order Error]", err.message);
      sendApiError(res, err);
    }
  });

  apiRouter.delete("/futures/order", async (req, res) => {
    if (!requireOrderPin(req, res)) return;
    console.log("[Route Hit] DELETE /api/futures/order");
    try {
      const { symbol, orderId } = req.body;
      if (!symbol || !orderId) {
        res.status(400).json({ error: "symbol과 orderId가 필요합니다." });
        return;
      }

      const params: Record<string, string> = {
        symbol: symbol.toString().trim().toUpperCase(),
        orderId: orderId.toString(),
      };

      const data = await binanceRequest("/fapi/v1/order", "DELETE", params);
      res.json(data);
    } catch (err: any) {
      console.error("[Cancel Order Error]", err.message);
      sendApiError(res, err);
    }
  });

  apiRouter.post("/futures/cancel-order", async (req, res) => {
    if (!requireOrderPin(req, res)) return;
    console.log("[Route Hit] POST /api/futures/cancel-order");
    try {
      const { symbol, orderId } = req.body;
      if (!symbol || !orderId) {
        res.status(400).json({ error: "symbol과 orderId가 필요합니다." });
        return;
      }

      const params: Record<string, string> = {
        symbol: symbol.toString().trim().toUpperCase(),
        orderId: orderId.toString(),
      };

      const data = await binanceRequest("/fapi/v1/order", "DELETE", params);
      res.json(data);
    } catch (err: any) {
      console.error("[Cancel Order Error]", err.message);
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/account", async (req, res) => {
    try {
      const data = await binanceRequest("/fapi/v2/account");
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/positions", async (req, res) => {
    try {
      const data = await binanceRequest("/fapi/v2/positionRisk");
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/open-orders", async (req, res) => {
    try {
      const data = await binanceRequest("/fapi/v1/openOrders");
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/trades", async (req, res) => {
    try {
      const { symbol, startTime, endTime, fromId, limit } = req.query;
      const params: Record<string, string> = {};
      if (symbol) params.symbol = symbol as string;
      if (startTime) params.startTime = startTime as string;
      if (endTime) params.endTime = endTime as string;
      if (fromId) params.fromId = fromId as string;
      if (limit) params.limit = limit as string;
      const data = await binanceRequest("/fapi/v1/userTrades", "GET", params);
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  /** 지난 24시간 선물 체결 매수/매도 합계 — 심볼 순차 조회, 2분 캐시 */
  type Trade24h = {
    symbol: string;
    id: number;
    orderId: number;
    side: "BUY" | "SELL";
    price: number;
    qty: number;
    quoteQty: number;
    time: number;
    realizedPnl: number;
  };
  // 심볼별 24h 체결 캐시 — 새 income 이 생긴 심볼만 userTrades 를 다시 조회한다(증분).
  // 전체 재조회(심볼 수 × weight 5)가 분당 한도를 넘겨 IP 밴을 유발했던 문제의 대책.
  const trades24hBySymbol = new Map<string, Trade24h[]>();
  let trades24hLastScanAt = 0;
  let trades24hInflight: Promise<any> | null = null;
  const TRADES_24H_FULL_RESCAN_GAP_MS = 6 * 60 * 60 * 1000;
  const TRADES_24H_SYMBOL_GAP_MS = 250;

  async function computeTrades24h(full: boolean) {
    const endTime = Date.now();
    const startTime = endTime - 24 * 60 * 60 * 1000;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const isFull =
      full || trades24hLastScanAt === 0 || endTime - trades24hLastScanAt > TRADES_24H_FULL_RESCAN_GAP_MS;
    const incomeStart = isFull ? startTime : Math.max(startTime, trades24hLastScanAt - 5 * 60_000);
    let failed = false;

    const collectIncomeSymbols = async (incomeType: string) => {
      const found = new Set<string>();
      let windowStart = incomeStart;
      let windowEnd = endTime;
      for (let page = 0; page < 8; page++) {
        const rows = await binanceRequest("/fapi/v1/income", "GET", {
          incomeType,
          startTime: String(windowStart),
          endTime: String(windowEnd),
          limit: "1000",
        });
        const list = Array.isArray(rows) ? rows : [];
        for (const row of list) {
          if (row?.symbol) found.add(String(row.symbol));
        }
        if (list.length < 1000) break;
        const times = list.map((r: any) => Number(r.time) || 0).filter((n: number) => n > 0);
        if (!times.length) break;
        const newestFirst = (Number(list[0]?.time) || 0) >= (Number(list[list.length - 1]?.time) || 0);
        if (newestFirst) {
          windowEnd = Math.min(...times) - 1;
        } else {
          windowStart = Math.max(...times) + 1;
        }
        if (windowEnd <= windowStart) break;
        await sleep(120);
      }
      return found;
    };

    const symbols = new Set<string>();
    for (const incomeType of ["COMMISSION", "REALIZED_PNL"]) {
      try {
        const found = await collectIncomeSymbols(incomeType);
        for (const s of found) symbols.add(s);
      } catch (e: any) {
        failed = true;
        console.warn(`[trades-24h] income ${incomeType} failed:`, e?.message || e);
      }
    }

    const symbolList = Array.from(symbols).filter(Boolean);
    console.log(`[trades-24h] ${isFull ? "full" : "incremental"} scan — userTrades 조회 ${symbolList.length}개 심볼`);
    for (let i = 0; i < symbolList.length; i++) {
      const symbol = symbolList[i];
      try {
        const rows: Trade24h[] = [];
        const seen = new Set<number>();
        let fromId: string | undefined;
        for (let page = 0; page < 10; page++) {
          const params: Record<string, string> = {
            symbol,
            startTime: String(startTime),
            endTime: String(endTime),
            limit: "1000",
          };
          if (fromId) params.fromId = fromId;
          const raw = await binanceRequest("/fapi/v1/userTrades", "GET", params);
          const list = Array.isArray(raw) ? raw : [];
          for (const t of list) {
            const id = Number(t.id) || 0;
            if (seen.has(id)) continue;
            seen.add(id);
            const price = parseFloat(t.price || "0") || 0;
            const qty = parseFloat(t.qty || "0") || 0;
            const quoteQty = parseFloat(t.quoteQty || "") || price * qty;
            rows.push({
              symbol: String(t.symbol || symbol),
              id,
              orderId: Number(t.orderId) || 0,
              side: String(t.side || "").toUpperCase() === "SELL" ? "SELL" : "BUY",
              price,
              qty,
              quoteQty,
              time: Number(t.time) || 0,
              realizedPnl: parseFloat(t.realizedPnl || "0") || 0,
            });
          }
          if (list.length < 1000) break;
          const maxId = Math.max(...list.map((t: any) => Number(t.id) || 0));
          if (!Number.isFinite(maxId) || maxId <= 0) break;
          fromId = String(maxId + 1);
          await sleep(TRADES_24H_SYMBOL_GAP_MS);
        }
        trades24hBySymbol.set(symbol, rows);
      } catch (e: any) {
        failed = true;
        console.warn(`[trades-24h] ${symbol} failed:`, e?.message || e);
        if (e?.status === 429 && !e?.selfThrottled) break; // 실제 제한/밴이면 나머지 심볼 조회 중단
      }
      if (i < symbolList.length - 1) await sleep(TRADES_24H_SYMBOL_GAP_MS);
    }
    // 24h 밖으로 밀려난 체결 제거
    const mapped: Trade24h[] = [];
    for (const [sym, rows] of trades24hBySymbol) {
      const kept = rows.filter((t) => t.time >= startTime);
      if (kept.length) {
        trades24hBySymbol.set(sym, kept);
        mapped.push(...kept);
      } else {
        trades24hBySymbol.delete(sym);
      }
    }
    if (!failed) trades24hLastScanAt = endTime;

    mapped.sort((a, b) => b.time - a.time);
    const buy = mapped.filter((t) => t.side === "BUY");
    const sell = mapped.filter((t) => t.side === "SELL");
    return {
      startTime,
      endTime,
      buyUsd: buy.reduce((s, t) => s + t.quoteQty, 0),
      sellUsd: sell.reduce((s, t) => s + t.quoteQty, 0),
      buy,
      sell,
      symbols: Array.from(trades24hBySymbol.keys()),
      updatedAt: Date.now(),
      cached: false,
      scan: isFull ? "full" : "incremental",
    };
  }

  type WindowTrade = {
    symbol: string;
    id: number;
    orderId: number;
    side: "BUY" | "SELL";
    price: number;
    qty: number;
    quoteQty: number;
    time: number;
    realizedPnl: number;
  };
  async function collectTradesWindow(args: {
    startTime: number;
    endTime: number;
    hours: number;
    symbolsQuery: string;
    isStopped?: () => boolean;
  }) {
    const started = Date.now();
    const { startTime, endTime, hours } = args;
    const queue: string[] = [];
    const queued = new Set<string>();
    const trades: WindowTrade[] = [];
    const seen = new Set<string>();
    let partial = false;
    let stop = false;
    let incomeDone = false;
    let running = 0;
    let resolveDone = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const noteDone = () => {
      if (incomeDone && running === 0 && queue.length === 0) resolveDone();
    };
    const loadSymbol = async (symbol: string) => {
      let cursorStart = startTime;
      let cursorEnd = endTime;
      for (let page = 0; page < 40 && !stop && !args.isStopped?.(); page++) {
        if (cursorEnd <= cursorStart) break;
        const raw = await binanceRequest("/fapi/v1/userTrades", "GET", {
          symbol,
          startTime: String(cursorStart),
          endTime: String(cursorEnd),
          limit: "1000",
        });
        const list = Array.isArray(raw) ? raw : [];
        let added = 0;
        for (const t of list) {
          const time = Number(t.time) || 0;
          if (time < startTime || time > endTime) continue;
          const id = Number(t.id) || 0;
          const key = `${symbol}:${id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          added += 1;
          const price = parseFloat(t.price || "0") || 0;
          const qty = parseFloat(t.qty || "0") || 0;
          trades.push({
            symbol: String(t.symbol || symbol),
            id,
            orderId: Number(t.orderId) || 0,
            side: String(t.side || "").toUpperCase() === "SELL" ? "SELL" : "BUY",
            price,
            qty,
            quoteQty: parseFloat(t.quoteQty || "") || price * qty,
            time,
            realizedPnl: parseFloat(t.realizedPnl || "0") || 0,
          });
        }
        if (list.length < 1000) break;
        const times = list.map((t: any) => Number(t.time) || 0).filter((n: number) => n > 0);
        if (!times.length || added === 0) {
          partial = true;
          break;
        }
        const newestFirst = (Number(list[0]?.time) || 0) >= (Number(list[list.length - 1]?.time) || 0);
        if (newestFirst) {
          const nextEnd = Math.min(...times) - 1;
          if (nextEnd >= cursorEnd) {
            partial = true;
            break;
          }
          cursorEnd = nextEnd;
        } else {
          const nextStart = Math.max(...times) + 1;
          if (nextStart <= cursorStart) {
            partial = true;
            break;
          }
          cursorStart = nextStart;
        }
        if (page === 39) partial = true;
      }
    };
    const pump = () => {
      while (running < 5 && queue.length && !stop && !args.isStopped?.()) {
        const symbol = queue.shift() as string;
        running += 1;
        loadSymbol(symbol)
          .catch((e: any) => {
            partial = true;
            console.warn(`[trades-window] ${symbol} failed:`, e?.message || e);
            if (e?.status === 429 && !e?.selfThrottled) stop = true;
          })
          .finally(() => {
            running -= 1;
            if (stop) queue.length = 0;
            pump();
            noteDone();
          });
      }
      noteDone();
    };
    const enqueue = (symbol: string) => {
      const name = String(symbol || "").trim().toUpperCase();
      if (!/^[A-Z0-9]{5,20}$/.test(name) || queued.has(name) || stop) return;
      queued.add(name);
      queue.push(name);
      pump();
    };

    for (const s of args.symbolsQuery.split(",")) enqueue(s);
    const positionsPromise = binanceRequest("/fapi/v2/positionRisk")
      .then((positions) => {
        if (!Array.isArray(positions)) return;
        for (const p of positions) {
          if (Math.abs(parseFloat(p?.positionAmt || "0")) > 0 && p?.symbol) enqueue(String(p.symbol));
        }
      })
      .catch((e: any) => {
        console.warn("[trades-window] positions failed:", e?.message || e);
      });

    let windowStart = startTime;
    let windowEnd = endTime;
    try {
      for (let page = 0; page < 20 && !stop && !args.isStopped?.(); page++) {
        if (windowEnd <= windowStart) break;
        const rows = await binanceRequest("/fapi/v1/income", "GET", {
          incomeType: "COMMISSION",
          startTime: String(windowStart),
          endTime: String(windowEnd),
          limit: "1000",
        });
        const list = Array.isArray(rows) ? rows : [];
        for (const row of list) {
          if (row?.symbol) enqueue(String(row.symbol));
        }
        if (list.length < 1000) break;
        const times = list.map((r: any) => Number(r.time) || 0).filter((n: number) => n > 0);
        if (!times.length) break;
        const newestFirst = (Number(list[0]?.time) || 0) >= (Number(list[list.length - 1]?.time) || 0);
        if (newestFirst) windowEnd = Math.min(...times) - 1;
        else windowStart = Math.max(...times) + 1;
        if (page === 19) partial = true;
      }
    } catch (e: any) {
      partial = true;
      console.warn("[trades-window] income COMMISSION failed:", e?.message || e);
    }
    await positionsPromise;
    incomeDone = true;
    pump();
    await done;

    trades.sort((a, b) => b.time - a.time);
    const buyUsd = trades.filter((t) => t.side === "BUY").reduce((s, t) => s + t.quoteQty, 0);
    const sellUsd = trades.filter((t) => t.side === "SELL").reduce((s, t) => s + t.quoteQty, 0);
    const symbols = Array.from(queued);
    console.log(
      `[trades-window] ${hours}h symbols=${symbols.length} trades=${trades.length} ${Date.now() - started}ms partial=${partial}`
    );
    return {
      startTime,
      endTime,
      trades,
      count: trades.length,
      buyUsd,
      sellUsd,
      symbols,
      partial,
      hours,
    };
  }

  apiRouter.get("/futures/trades-window", async (req, res) => {
    try {
      const now = Date.now();
      let endTime = Number(req.query.endTime);
      if (!Number.isFinite(endTime) || endTime <= 0) endTime = now;
      if (endTime > now + 60_000) endTime = now;
      const requestedHours = Number(req.query.hours);
      const hours = requestedHours === 6 ? 6 : 12;
      const startTime = endTime - hours * 60 * 60 * 1000;
      let stopped = false;
      req.on("close", () => {
        if (!res.writableEnded) stopped = true;
      });
      const data = await collectTradesWindow({
        startTime,
        endTime,
        hours,
        symbolsQuery: String(req.query.symbols || ""),
        isStopped: () => stopped,
      });
      if (stopped || res.writableEnded) return;
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  // ── 실시간 체결: 바이낸스 User Data Stream(ORDER_TRADE_UPDATE)을 받아 메모리에 보관 ──
  // x10 은 /futures/fills-live 를 몇 초마다 읽기만 하므로 바이낸스 조회 한도를 쓰지 않는다.
  const LIVE_FILLS_MAX = 500;
  // 서버를 재시작해도 최근 실시간 체결이 남도록 파일에 보관(24시간분)
  const LIVE_FILLS_FILE = path.join(process.cwd(), "data", "live_fills.json");
  const liveFills: Trade24h[] = (() => {
    try {
      const arr = JSON.parse(fs.readFileSync(LIVE_FILLS_FILE, "utf8"));
      const cut = Date.now() - 24 * 60 * 60 * 1000;
      return Array.isArray(arr) ? arr.filter((f: any) => f && Number(f.time) >= cut).slice(-LIVE_FILLS_MAX) : [];
    } catch {
      return [];
    }
  })();
  let liveFillsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  function saveLiveFillsSoon() {
    if (liveFillsSaveTimer) return;
    liveFillsSaveTimer = setTimeout(() => {
      liveFillsSaveTimer = null;
      try {
        fs.mkdirSync(path.dirname(LIVE_FILLS_FILE), { recursive: true });
        fs.writeFileSync(LIVE_FILLS_FILE, JSON.stringify(liveFills), "utf8");
      } catch (e) {
        console.warn("[live-fill] 저장 실패:", (e as Error).message);
      }
    }, 2_000);
  }
  const liveStream = { connected: false, since: 0, lastEventAt: 0, error: "", reconnects: 0 };
  let liveKey = "";
  let liveKeepalive: ReturnType<typeof setInterval> | null = null;

  async function listenKeyCall(method: "POST" | "PUT"): Promise<string> {
    // listenKey 는 API 키만 필요(서명 불필요), weight 1
    const r = await fetch(`${BASE_URL}/fapi/v1/listenKey`, { method, headers: { "X-MBX-APIKEY": BINANCE_API_KEY || "" } });
    const body: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`listenKey ${method} ${r.status} ${body?.msg || ""}`);
    return String(body?.listenKey || liveKey);
  }

  async function openWebSocket(url: string): Promise<any> {
    const G: any = globalThis as any;
    if (typeof G.WebSocket === "function") return new G.WebSocket(url);
    const mod: any = await import("ws"); // Node 20 대비
    return new (mod.default || mod.WebSocket)(url);
  }

  function onUserEvent(raw: string) {
    let ev: any;
    try { ev = JSON.parse(raw); } catch { return; }
    liveStream.lastEventAt = Date.now();
    if (ev?.e && ev.e !== "ORDER_TRADE_UPDATE") console.log(`[live-fill] 이벤트 ${ev.e}`);
    if (ev?.e === "listenKeyExpired") {
      liveStream.error = "listenKey 만료 — 재연결";
      try { liveSocket?.close(); } catch {}
      return;
    }
    if (ev?.e !== "ORDER_TRADE_UPDATE" || ev?.o?.x !== "TRADE") return;
    const o = ev.o;
    const qty = Number(o.l), price = Number(o.L);
    if (!(qty > 0) || !(price > 0)) return;
    const fill: Trade24h = {
      symbol: String(o.s), id: Number(o.t), orderId: Number(o.i),
      side: o.S === "SELL" ? "SELL" : "BUY", price, qty, quoteQty: qty * price,
      time: Number(o.T || ev.T || Date.now()), realizedPnl: Number(o.rp) || 0,
    };
    if (liveFills.some((f) => f.symbol === fill.symbol && f.id === fill.id)) return;
    liveFills.push(fill);
    if (liveFills.length > LIVE_FILLS_MAX) liveFills.splice(0, liveFills.length - LIVE_FILLS_MAX);
    // 24시간 목록 캐시는 지우지 않는다: 지우면 새로고침마다 바이낸스 전체 조회가 돌아 느려지고 한도에 걸린다.
    // 실시간 체결은 /futures/trades-24h 응답에 합쳐서 내보낸다.
    saveLiveFillsSoon();
    console.log(`[live-fill] ${fill.symbol} ${fill.side} ${fill.qty}@${fill.price}`);
  }

  let liveSocket: any = null;
  async function startUserStream(delayMs = 0) {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (!BINANCE_API_KEY) { liveStream.error = "API 키 없음"; return; }
    if (Date.now() < binanceBanUntil) { startUserStream(binanceBanUntil - Date.now() + 5_000); return; }
    try {
      liveKey = await listenKeyCall("POST");
      // 2026-04-23 이후 옛 주소(/ws/<listenKey>)는 연결만 되고 체결 알림이 오지 않는다 → /private 주소 사용
      const ws = await openWebSocket(
        `wss://fstream.binance.com/private/ws?listenKey=${encodeURIComponent(liveKey)}&events=ORDER_TRADE_UPDATE/ACCOUNT_UPDATE`
      );
      liveSocket = ws;
      ws.onopen = () => {
        liveStream.connected = true; liveStream.since = Date.now(); liveStream.error = "";
        console.log("[live-fill] 바이낸스 실시간 체결 연결됨 (/private)");
      };
      ws.onmessage = (m: any) => onUserEvent(typeof m.data === "string" ? m.data : String(m.data));
      ws.onerror = (e: any) => { liveStream.error = String(e?.message || "websocket error"); };
      ws.onclose = (ev: any) => {
        liveStream.connected = false;
        console.warn(`[live-fill] 연결 끊김 code=${ev?.code ?? "?"} — 5초 뒤 재연결`);
        liveStream.reconnects++;
        if (liveSocket === ws) startUserStream(5_000); // 24시간 자동 종료·끊김 → 5초 뒤 재연결
      };
      // listenKey 는 60분 유효 — 30분마다 연장
      if (liveKeepalive) clearInterval(liveKeepalive);
      liveKeepalive = setInterval(() => {
        listenKeyCall("PUT").catch((e) => { liveStream.error = String(e?.message || e); try { ws.close(); } catch {} });
      }, 30 * 60_000);
    } catch (e: any) {
      liveStream.connected = false;
      liveStream.error = String(e?.message || e);
      console.warn("[live-fill] 연결 실패:", liveStream.error);
      startUserStream(60_000);
    }
  }
  startUserStream();

  apiRouter.get("/futures/fills-live", (_req, res) => {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    res.json({
      connected: liveStream.connected,
      since: liveStream.since,
      lastEventAt: liveStream.lastEventAt,
      reconnects: liveStream.reconnects,
      error: liveStream.error || undefined,
      fills: liveFills.filter((f) => f.time >= since),
    });
  });

  // 24시간 체결 목록(캐시)에 그 뒤 들어온 실시간 체결을 합친다
  function withLiveFills(data: any) {
    if (!data) return data;
    const cut = Date.now() - 24 * 60 * 60 * 1000;
    const seen = new Set<string>();
    const all: Trade24h[] = [];
    for (const t of [...liveFills, ...(data.buy || []), ...(data.sell || [])] as Trade24h[]) {
      const k = t.symbol + ":" + t.id;
      if (seen.has(k) || t.time < cut) continue;
      seen.add(k);
      all.push(t);
    }
    all.sort((a, b) => b.time - a.time);
    const buy = all.filter((t) => t.side === "BUY");
    const sell = all.filter((t) => t.side === "SELL");
    return {
      ...data,
      buy,
      sell,
      buyUsd: buy.reduce((s, t) => s + t.quoteQty, 0),
      sellUsd: sell.reduce((s, t) => s + t.quoteQty, 0),
      liveMerged: true,
    };
  }

  apiRouter.get("/futures/trades-24h", async (req, res) => {
    try {
      const force = String(req.query.refresh || "") === "1";
      const full = String(req.query.full || "") === "1";
      if (!force && trades24hCache && Date.now() - trades24hCache.at < TRADES_24H_CACHE_MS) {
        res.json({ ...withLiveFills(trades24hCache.data), cached: true });
        return;
      }
      // 동시에 여러 탭/요청이 와도 스캔은 한 번만
      if (!trades24hInflight) {
        trades24hInflight = computeTrades24h(full).finally(() => {
          trades24hInflight = null;
        });
      }
      const data = await trades24hInflight;
      trades24hCache = { at: Date.now(), data };
      res.json(withLiveFills(data));
    } catch (err: any) {
      if (trades24hCache?.data) {
        res.json({ ...withLiveFills(trades24hCache.data), cached: true, staleError: err?.message });
        return;
      }
      if (liveFills.length) {
        // 바이낸스 조회가 실패해도 실시간으로 받은 체결은 보여 준다
        res.json({ ...withLiveFills({ buy: [], sell: [], symbols: [], updatedAt: Date.now() }), partial: true, staleError: err?.message });
        return;
      }
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/funding", async (req, res) => {
    try {
      const { symbol } = req.query;
      const params: Record<string, string> = {};
      if (symbol) params.symbol = symbol as string;
      const data = await binanceRequest("/fapi/v1/premiumIndex", "GET", params);
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/income", async (req, res) => {
    try {
      const { symbol, incomeType, startTime, endTime, page, limit } = req.query;
      const params: Record<string, string> = {};
      if (symbol) params.symbol = symbol as string;
      if (incomeType) params.incomeType = incomeType as string;
      if (startTime) params.startTime = startTime as string;
      if (endTime) params.endTime = endTime as string;
      if (page) params.page = page as string;
      if (limit) params.limit = limit as string;

      const data = await binanceRequest("/fapi/v1/income", "GET", params);
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/book-ticker", async (req, res) => {
    try {
      if (Date.now() < binanceBanUntil) {
        const untilText = new Date(binanceBanUntil).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
        res.status(429).json({ error: `Binance IP ban active until ${untilText} KST` });
        return;
      }
      const now = Date.now();
      if (!bookTickerCache || now - bookTickerCache.at >= BOOK_TICKER_CACHE_MS) {
        await rateAcquire("fapi", "/fapi/v1/ticker/bookTicker", "GET", 5);
        const response = await fetch(`${BASE_URL}/fapi/v1/ticker/bookTicker`);
        rateNoteHeaders("fapi", response);
        const text = await response.text();
        let data: any = [];
        try {
          data = text ? JSON.parse(text) : [];
        } catch {
          data = { msg: text };
        }
        if (!response.ok) {
          const msg = String(data?.msg || data?.error || text || "bookTicker failed");
          if (response.status === 418 || data?.code === -1003) {
            const banUntilMatch = msg.match(/banned until (\d+)/i);
            const parsedBanUntil = banUntilMatch ? Number(banUntilMatch[1]) : 0;
            binanceBanUntil = Number.isFinite(parsedBanUntil) && parsedBanUntil > Date.now()
              ? parsedBanUntil
              : Date.now() + 60 * 60 * 1000;
            persistBanUntil(binanceBanUntil);
          }
          res.status(response.status === 418 || response.status === 429 ? 429 : response.status).json({ error: msg });
          return;
        }
        const rows = Array.isArray(data) ? data : [data];
        const map: Record<string, { bidPrice: string; askPrice: string }> = {};
        for (const row of rows) {
          const symbol = String(row?.symbol || "");
          const bidPrice = String(row?.bidPrice || "");
          const askPrice = String(row?.askPrice || "");
          if (!symbol || !(Number(bidPrice) > 0) || !(Number(askPrice) > 0)) continue;
          map[symbol] = { bidPrice, askPrice };
        }
        bookTickerCache = { at: now, map };
      }
      const symbol = String(req.query.symbol || "").trim().toUpperCase();
      if (symbol) {
        const row = bookTickerCache.map[symbol];
        if (!row) {
          res.status(404).json({ error: `${symbol} 호가를 찾지 못했습니다.` });
          return;
        }
        res.json({ symbol, bidPrice: row.bidPrice, askPrice: row.askPrice });
        return;
      }
      res.json({ tickers: bookTickerCache.map, updatedAt: bookTickerCache.at });
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/rate-stats", (_req, res) => {
    res.json(rateSnapshot());
  });

  apiRouter.get("/market/caps", async (_req, res) => {
    try {
      const caps = await loadCoinMarketCaps();
      res.json({ caps, updatedAt: coinMarketCapCache?.at || Date.now() });
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  apiRouter.get("/futures/exchange-info", async (req, res) => {
    try {
      await rateAcquire("fapi", "/fapi/v1/exchangeInfo", "GET", 1);
      const response = await fetch(`${BASE_URL}/fapi/v1/exchangeInfo`);
      rateNoteHeaders("fapi", response);
      const data = await response.json();
      res.json(data);
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  /** Spot/Earn/Funding 등 지갑 총액(USDT) — 호출 1회, 캐시로 IP 제한 완화 */
  async function getWalletsOverviewData(force = false): Promise<any> {
    try {
      if (!force && walletOverviewCache && Date.now() - walletOverviewCache.at < WALLET_OVERVIEW_CACHE_MS) {
        return { ...walletOverviewCache.data, cached: true };
      }
      const raw = await binanceRequest(
        "/sapi/v1/asset/wallet/balance",
        "GET",
        { quoteAsset: "USDT" },
        { baseUrl: SPOT_BASE_URL }
      );
      const wallets = (Array.isArray(raw) ? raw : [])
        .map((w: any) => ({
          name: String(w.walletName || w.name || "Unknown"),
          balanceUsdt: parseFloat(w.balance || "0") || 0,
          activate: w.activate !== false,
        }))
        .filter((w: any) => w.activate || Math.abs(w.balanceUsdt) > 1e-8)
        .sort((a: any, b: any) => Math.abs(b.balanceUsdt) - Math.abs(a.balanceUsdt));
      const totalUsdt = wallets.reduce((s: number, w: any) => s + w.balanceUsdt, 0);
      const futuresWallet = wallets.find((w: any) => /usd.?s?-?m|usdm|usdⓈ/i.test(w.name));
      const data = {
        quoteAsset: "USDT",
        totalUsdt,
        futuresUsdt: futuresWallet?.balanceUsdt ?? null,
        wallets,
        updatedAt: Date.now(),
        cached: false,
      };
      walletOverviewCache = { at: Date.now(), data };
      return data;
    } catch (err: any) {
      // 밴/오류 시 캐시가 있으면 그걸로 응답 (Exposed 유지)
      if (walletOverviewCache?.data) {
        return { ...walletOverviewCache.data, cached: true, staleError: err?.message };
      }
      throw err;
    }
  }
  apiRouter.get("/wallets/overview", async (req, res) => {
    try {
      res.json(await getWalletsOverviewData(String(req.query.refresh || "") === "1"));
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  /** Spot/Funding/Earn 세부만 (USD-M은 클라이언트가 이미 보유 — fapi 재호출 안 함) */
  async function getWalletsDetailsData(force = false): Promise<any> {
    try {
      if (!force && walletDetailsCache && Date.now() - walletDetailsCache.at < WALLET_DETAILS_CACHE_MS) {
        return { ...walletDetailsCache.data, cached: true };
      }

      const priceMap = await getSpotUsdtPriceMap();
      const errors: string[] = [];
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const soft = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
        try {
          return await fn();
        } catch (e: any) {
          errors.push(`${label}: ${e?.message || e}`);
          return fallback;
        }
      };

      // 병렬 폭주 대신 순차 + 간격
      const spotAssets = await soft("Spot", async () => {
        const acc = await binanceRequest("/api/v3/account", "GET", {}, { baseUrl: SPOT_BASE_URL });
        return valueBalances(
          (acc.balances || []).map((b: any) => ({
            asset: b.asset,
            qty: (parseFloat(b.free || "0") || 0) + (parseFloat(b.locked || "0") || 0),
          })),
          priceMap
        );
      }, []);
      await sleep(WALLET_DETAIL_GAP_MS);

      const fundingAssets = await soft("Funding", async () => {
        const rows = await binanceRequest(
          "/sapi/v1/asset/get-funding-asset",
          "POST",
          { needBtcValuation: "false" },
          { baseUrl: SPOT_BASE_URL }
        );
        return valueBalances(
          (Array.isArray(rows) ? rows : []).map((r: any) => ({
            asset: r.asset,
            qty:
              (parseFloat(r.free || "0") || 0) +
              (parseFloat(r.locked || "0") || 0) +
              (parseFloat(r.freeze || "0") || 0),
          })),
          priceMap
        );
      }, []);
      await sleep(WALLET_DETAIL_GAP_MS);

      const earnFlex = await soft("EarnFlexible", async () => {
        const data = await binanceRequest(
          "/sapi/v1/simple-earn/flexible/position",
          "GET",
          { size: "100" },
          { baseUrl: SPOT_BASE_URL }
        );
        const rows = data?.rows || data || [];
        return valueBalances(
          (Array.isArray(rows) ? rows : []).map((r: any) => ({
            asset: r.asset,
            qty: parseFloat(r.totalAmount || r.amount || "0") || 0,
          })),
          priceMap
        );
      }, []);
      await sleep(WALLET_DETAIL_GAP_MS);

      const earnLocked = await soft("EarnLocked", async () => {
        const data = await binanceRequest(
          "/sapi/v1/simple-earn/locked/position",
          "GET",
          { size: "100" },
          { baseUrl: SPOT_BASE_URL }
        );
        const rows = data?.rows || data || [];
        return valueBalances(
          (Array.isArray(rows) ? rows : []).map((r: any) => ({
            asset: r.asset,
            qty: parseFloat(r.amount || r.totalAmount || "0") || 0,
          })),
          priceMap
        );
      }, []);

      const earnMerged = mergeAssetRows([...earnFlex, ...earnLocked]);
      const sections = [
        { name: "Spot", assets: spotAssets, usdt: sumUsdt(spotAssets) },
        { name: "Funding", assets: fundingAssets, usdt: sumUsdt(fundingAssets) },
        { name: "Earn", assets: earnMerged, usdt: sumUsdt(earnMerged) },
      ].filter((s) => s.assets.length > 0 || Math.abs(s.usdt) > 0.01);

      const data = {
        quoteAsset: "USDT",
        sections,
        totalUsdt: sections.reduce((s, x) => s + x.usdt, 0),
        errors,
        updatedAt: Date.now(),
        cached: false,
        note: "USD-M 세부는 클라이언트 futures account 사용(중복 REST 생략)",
      };
      walletDetailsCache = { at: Date.now(), data };
      return data;
    } catch (err: any) {
      if (walletDetailsCache?.data) {
        return { ...walletDetailsCache.data, cached: true, staleError: err?.message };
      }
      throw err;
    }
  }
  apiRouter.get("/wallets/details", async (req, res) => {
    try {
      res.json(await getWalletsDetailsData(String(req.query.refresh || "") === "1"));
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  /** Jupiter portfolio (public wallet). USD 순자산 — 바이낸스 담보 합계에 넣지 않음. */
  async function getJupiterData(force = false): Promise<any> {
    try {
      if (!force && jupiterPortfolioCache && Date.now() - jupiterPortfolioCache.at < JUPITER_PORTFOLIO_CACHE_MS) {
        return { ...jupiterPortfolioCache.data, cached: true };
      }
      const data = await fetchJupiterPortfolio();
      jupiterPortfolioCache = { at: Date.now(), data };
      return data;
    } catch (err: any) {
      console.error("[Jupiter Portfolio Error]", err?.message || err);
      if (jupiterPortfolioCache?.data) {
        return { ...jupiterPortfolioCache.data, cached: true, staleError: err?.message };
      }
      throw err;
    }
  }
  apiRouter.get("/jupiter/portfolio", async (req, res) => {
    try {
      res.json(await getJupiterData(String(req.query.refresh || "") === "1"));
    } catch (err: any) {
      sendApiError(res, err);
    }
  });

  // ── 자동 축소 (BTCUSDT 매수 포지션) ──
  // 1단계: BTC 마크가 ≤ 시나리오 청산가 × 1.2 → 30% 시장가 매도, 그 가격을 기준가로 기억
  // 다음 단계: 마크가 ≤ 직전 매도 가격 × 0.9 → 20% 매도, 기준가를 그 가격으로 갱신(10% 내릴 때마다 반복)
  // 마크가가 1단계 매도 가격보다 10% 넘게 회복하거나 BTC 매수 포지션이 없어지면 처음(1단계)으로 돌아간다.
  // 매도는 reduceOnly(헤지 모드는 LONG 청산)·보유 수량 이하로만 → 반대(매도) 포지션으로 넘어가지 않는다.
  // 안전장치: 연속 2번(30초 간격) 조건 충족 때만 주문, 주문 실패 뒤 10분 대기,
  // 지갑 총액·Jupiter 를 못 읽으면(순자산이 낮게 잡혀 잘못 팔 수 있음) 건너뜀, 켜고 끄기는 로그인한 화면에서만.
  const AUTO_REDUCE_FILE = path.join(process.cwd(), "data", "auto_reduce.json");
  const AR = {
    symbol: "BTCUSDT", ratio: 0.3, triggerMult: 1.2, stepDrop: 0.1, stepRatio: 0.2,
    checkMs: 30_000, confirmNeeded: 2, errorWaitMs: 10 * 60_000, staleMs: 15 * 60_000,
  };
  type ArLadder = { stage: number; anchor: number; firstPrice: number; startedAt: number };
  type ArEvent = { at: number; kind: "order" | "error" | "info"; msg: string; qty?: number; mark?: number; liq?: number; trigger?: number; orderId?: number };
  const arState: { enabled: boolean; lastOrderAt: number; lastErrorAt: number; ladder: ArLadder | null; history: ArEvent[] } = (() => {
    try {
      const j = JSON.parse(fs.readFileSync(AUTO_REDUCE_FILE, "utf8"));
      const ladder = j.ladder && Number(j.ladder.anchor) > 0 ? (j.ladder as ArLadder) : null;
      return {
        enabled: !!j.enabled, lastOrderAt: Number(j.lastOrderAt) || 0, lastErrorAt: Number(j.lastErrorAt) || 0,
        ladder, history: Array.isArray(j.history) ? j.history.slice(-50) : [],
      };
    } catch {
      return { enabled: false, lastOrderAt: 0, lastErrorAt: 0, ladder: null, history: [] };
    }
  })();
  const arSave = () => {
    try {
      fs.mkdirSync(path.dirname(AUTO_REDUCE_FILE), { recursive: true });
      fs.writeFileSync(AUTO_REDUCE_FILE, JSON.stringify(arState), "utf8");
    } catch (e) {
      console.warn("[auto-reduce] 저장 실패:", (e as Error).message);
    }
  };
  const arLog = (ev: ArEvent) => {
    arState.history.push(ev);
    if (arState.history.length > 50) arState.history.splice(0, arState.history.length - 50);
    arSave();
    console.log(`[auto-reduce] ${ev.kind} ${ev.msg}`);
  };
  const arNotify = async (text: string) => {
    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
    try {
      await telegramRequest("sendMessage", { chat_id: TELEGRAM_CHAT_ID, text, disable_web_page_preview: true });
    } catch (e: any) {
      console.warn("[auto-reduce] telegram 실패:", e?.message);
    }
  };
  let arLast: any = { at: 0, status: "아직 확인 전" };
  let arHits = 0;
  let arBusy = false;
  // BTC 가 기초자산인 USDⓈ-M 무기한(BTCUSDT·BTCUSDC 등) — 분기물(BTCUSDT_250627 등)은 제외
  const isBtcPerp = (sym: string) => /^BTC(USDT|USDC|FDUSD|BUSD)$/.test(String(sym || "").toUpperCase());
  let arExchangeInfo: { at: number; tradfi: Set<string>; lots: Map<string, { step: number; minQty: number }> } | null = null;

  async function arGetExchangeInfo() {
    if (arExchangeInfo && Date.now() - arExchangeInfo.at < 6 * 60 * 60_000) return arExchangeInfo;
    await rateAcquire("fapi", "/fapi/v1/exchangeInfo", "GET", 1);
    const r = await fetch(`${BASE_URL}/fapi/v1/exchangeInfo`);
    rateNoteHeaders("fapi", r);
    const info: any = await r.json();
    const tradfi = new Set<string>();
    const lots = new Map<string, { step: number; minQty: number }>();
    for (const row of info?.symbols || []) {
      const sym = String(row?.symbol || "").toUpperCase();
      const kind = String(row?.underlyingType || "");
      if (sym && kind && kind !== "COIN") tradfi.add(sym);
      if (isBtcPerp(sym)) {
        const lot = (row.filters || []).find((f: any) => f.filterType === "MARKET_LOT_SIZE") || (row.filters || []).find((f: any) => f.filterType === "LOT_SIZE");
        lots.set(sym, { step: Number(lot?.stepSize) || 0.001, minQty: Number(lot?.minQty) || 0.001 });
      }
    }
    arExchangeInfo = { at: Date.now(), tradfi, lots };
    return arExchangeInfo;
  }

  async function arCheck(allowOrder: boolean) {
    if (arBusy) return;
    arBusy = true;
    const now = Date.now();
    const set = (status: string, extra: Record<string, unknown> = {}) => {
      arLast = { at: now, status, ...extra };
    };
    try {
      if (Date.now() < binanceBanUntil) { arHits = 0; set("바이낸스 조회 제한 중 — 대기"); return; }
      const [account, positions] = await Promise.all([binanceRequest("/fapi/v2/account"), binanceRequest("/fapi/v2/positionRisk")]);
      const posList: any[] = Array.isArray(positions) ? positions : [];
      // BTC 매수 포지션(BTCUSDT·BTCUSDC …) 모두 — 여러 개면 각각 같은 비율로 줄인다
      const btcLegs = posList.filter(
        (p: any) => isBtcPerp(p.symbol) && Number(p.positionAmt) > 0 && Number(p.markPrice) > 0 && String(p.positionSide || "BOTH") !== "SHORT"
      );
      if (!btcLegs.length) {
        arHits = 0;
        if (arState.ladder) { arState.ladder = null; arLog({ at: now, kind: "info", msg: "BTC 매수 포지션 없음 — 단계 초기화" }); }
        const held = posList
          .filter((p: any) => Number(p.positionAmt) !== 0)
          .map((p: any) => `${p.symbol} ${Number(p.positionAmt) > 0 ? "+" : ""}${Number(p.positionAmt)}${p.positionSide && p.positionSide !== "BOTH" ? "(" + p.positionSide + ")" : ""}`);
        set(`BTC 매수 포지션 없음${held.length ? " · 보유: " + held.slice(0, 8).join(", ") : " · 선물 포지션 없음"}`);
        return;
      }
      btcLegs.sort((a: any, b: any) => Math.abs(Number(b.notional) || 0) - Math.abs(Number(a.notional) || 0));
      const pos = btcLegs[0];
      const amt = btcLegs.reduce((s: number, p: any) => s + Number(p.positionAmt), 0);
      const mark = Number(pos.markPrice); // 가장 큰 BTC 포지션의 마크가로 판단
      // 1단계 매도 가격보다 10% 넘게 회복하면 처음으로(조금 반등했다고 단계가 풀리지 않게)
      if (arState.ladder && mark > arState.ladder.firstPrice * (1 + AR.stepDrop)) {
        arLog({ at: now, kind: "info", msg: `BTC $${mark.toFixed(0)} — 1단계 매도가 $${arState.ladder.firstPrice.toFixed(0)}보다 10% 넘게 회복, 처음(30% 규칙)으로` });
        arState.ladder = null;
        arHits = 0;
      }

      const info = await arGetExchangeInfo();
      const lotOf = (sym: string) => info.lots.get(String(sym).toUpperCase()) || { step: 0.001, minQty: 0.001 };
      const decOf = (step: number) => Math.max(0, Math.round(-Math.log10(step)));

      // 시나리오 청산가(화면 표시용 + 1단계 판단용)
      let liq: number | null = null;
      let liqPct: number | null = null;
      let scNote = "";
      {
        const [overview, details, jup, spot] = await Promise.all([
          getWalletsOverviewData().catch(() => null),
          getWalletsDetailsData().catch(() => null),
          getJupiterData().catch(() => null),
          getSpotUsdtPriceMap().catch(() => ({} as Record<string, number>)),
        ]);
        const fresh = (d: any) => d && Number.isFinite(Number(d.updatedAt)) && now - Number(d.updatedAt) < AR.staleMs;
        if (!fresh(overview)) scNote = "지갑 총액을 못 읽음";
        else if (JUPITER_WALLET && !fresh(jup)) scNote = "Jupiter 잔고를 못 읽음";
        else {
          const markOf = (asset: string) => {
            const p = (positions as any[]).find((x) => x.symbol === `${asset}USDT`);
            const px = p ? Number(p.markPrice) : Number(spot[`${asset}USDT`]);
            return px > 0 ? px : NaN;
          };
          const sc = computeScenarioLiq({
            account, positions, walletsOverview: overview, walletsDetails: details, jupiter: JUPITER_WALLET ? jup : null, tradfi: info.tradfi, markOf,
          });
          if (!sc) scNote = "시나리오 계산 실패";
          else if (sc.liqDownPct == null) scNote = sc.liqUpPct != null ? "순매도 노출 — 하락 청산 없음" : "−95%까지 청산 없음";
          else { liqPct = sc.liqDownPct; liq = mark * (1 + sc.liqDownPct / 100); }
        }
      }

      const ladder = arState.ladder;
      const stage = ladder ? ladder.stage + 1 : 1;
      const ratio = ladder ? AR.stepRatio : AR.ratio;
      const trigger = ladder ? ladder.anchor * (1 - AR.stepDrop) : liq != null ? liq * AR.triggerMult : null;
      // 포지션마다 보유 수량 이하로 내림(반대 포지션 방지), 최소 수량 미만인 포지션은 건너뜀
      const legOrders = btcLegs
        .map((p: any) => {
          const lot = lotOf(p.symbol);
          const have = Number(p.positionAmt);
          const q = Math.min(have, Math.floor((have * ratio) / lot.step + 1e-9) * lot.step);
          return { p, q, text: q.toFixed(decOf(lot.step)), ok: q >= lot.minQty && q > 0 };
        })
        .filter((o) => o.ok);
      const qty = legOrders.reduce((s, o) => s + o.q, 0);
      const base = {
        mark, amt, liq, liqPct, trigger, stage, ratio, qty: Number(qty.toFixed(6)), hits: arHits,
        symbols: btcLegs.map((p: any) => p.symbol),
        anchor: ladder?.anchor ?? null, firstPrice: ladder?.firstPrice ?? null,
      };
      // 앞으로의 단계표(가격이 계속 내린다고 가정, 체결가 = 기준가로 근사)
      const plan: Array<{ stage: number; price: number; ratio: number; sell: number; sellUsd: number; remain: number }> = [];
      if (trigger != null) {
        const rem = btcLegs.map((p: any) => ({ sym: String(p.symbol), have: Number(p.positionAmt) }));
        let price = trigger;
        for (let k = 0; k < 10; k++) {
          const stg = stage + k;
          const r = stg === 1 ? AR.ratio : AR.stepRatio;
          let sell = 0;
          for (const leg of rem) {
            const lot = lotOf(leg.sym);
            const q = Math.min(leg.have, Math.floor((leg.have * r) / lot.step + 1e-9) * lot.step);
            if (q >= lot.minQty && q > 0) { leg.have -= q; sell += q; }
          }
          if (sell <= 0) break;
          const remain = rem.reduce((t, l) => t + l.have, 0);
          plan.push({ stage: stg, price, ratio: r, sell: Number(sell.toFixed(6)), sellUsd: sell * price, remain: Number(remain.toFixed(6)) });
          price = price * (1 - AR.stepDrop);
        }
      }
      (base as any).plan = plan;
      if (trigger == null) { arHits = 0; set(scNote ? `${scNote} — 건너뜀` : "기준가 없음", base); return; }
      const hit = mark <= trigger;
      arHits = hit ? arHits + 1 : 0;
      base.hits = arHits;
      if (!hit) { set(`감시 중 · ${stage}단계`, base); return; }
      if (!arState.enabled || !allowOrder) { set(`${stage}단계 조건 충족 — 청산방지 시스템 꺼져 있음`, base); return; }
      if (arHits < AR.confirmNeeded) { set(`${stage}단계 조건 충족 — 다음 확인에서 한 번 더 맞으면 주문`, base); return; }
      if (now - arState.lastErrorAt < AR.errorWaitMs) { set(`${stage}단계 조건 충족 — 직전 주문 실패 뒤 10분 대기 중`, base); return; }
      if (!legOrders.length) { set(`${stage}단계 축소 수량이 최소 주문 수량보다 작음`, base); return; }

      arHits = 0;
      const done: string[] = [];
      const failed: string[] = [];
      let filled = mark;
      for (const o of legOrders) {
        const params: Record<string, string> = { symbol: o.p.symbol, side: "SELL", type: "MARKET", quantity: o.text };
        if (String(o.p.positionSide || "BOTH") === "LONG") params.positionSide = "LONG";
        else params.reduceOnly = "true";
        try {
          const res: any = await binanceRequest("/fapi/v1/order", "POST", params);
          if (o.p === pos && Number(res?.avgPrice) > 0) filled = Number(res.avgPrice);
          done.push(`${o.p.symbol} ${o.text}`);
        } catch (e: any) {
          failed.push(`${o.p.symbol} ${o.text}: ${e?.message || e}`);
        }
      }
      if (done.length) {
        // 하나라도 팔렸으면 단계를 넘긴다(같은 단계를 두 번 팔지 않게)
        arState.lastOrderAt = now;
        arState.ladder = ladder
          ? { ...ladder, stage, anchor: filled }
          : { stage: 1, anchor: filled, firstPrice: filled, startedAt: now };
        const why = ladder
          ? `직전 매도가 $${ladder.anchor.toFixed(0)}에서 10% 하락($${trigger.toFixed(0)})`
          : `청산가 $${(liq as number).toFixed(0)} × ${AR.triggerMult} = $${trigger.toFixed(0)} 도달`;
        const msg = `${stage}단계: ${done.join(", ")} 시장가 매도(보유의 ${Math.round(ratio * 100)}%) · 마크 $${mark.toFixed(0)} · ${why} · 다음 단계 $${(filled * (1 - AR.stepDrop)).toFixed(0)}`;
        arLog({ at: now, kind: "order", msg, qty, mark, liq: liq ?? undefined, trigger });
        void arNotify(`🔻 [binance-lite 청산방지] ${msg}`);
      }
      if (failed.length) {
        arState.lastErrorAt = now;
        const msg = `${stage}단계 주문 실패: ${failed.join(" / ")}`;
        arLog({ at: now, kind: "error", msg, qty, mark, liq: liq ?? undefined, trigger });
        void arNotify(`⚠️ [binance-lite 청산방지] ${msg}${done.length ? "" : " — 10분 뒤 다시 확인"}`);
      }
      set(done.length ? (failed.length ? "일부 주문 실패" : "주문 보냄") : "주문 실패", base);
    } catch (e: any) {
      arHits = 0;
      set(`확인 실패: ${e?.message || e}`);
    } finally {
      arBusy = false;
    }
  }
  setInterval(() => {
    if (arState.enabled) void arCheck(true);
  }, AR.checkMs);

  apiRouter.get("/auto-reduce", async (_req, res) => {
    // 꺼져 있어도 화면에서 기준가를 볼 수 있게, 열 때 1분에 한 번만 계산(주문은 안 함)
    if (!arState.enabled && Date.now() - arLast.at > 60_000) await arCheck(false);
    res.json({
      enabled: arState.enabled,
      rule: { symbol: "BTC 무기한(USDT·USDC)", ratio: AR.ratio, triggerMult: AR.triggerMult, stepDrop: AR.stepDrop, stepRatio: AR.stepRatio, confirmNeeded: AR.confirmNeeded },
      lastOrderAt: arState.lastOrderAt,
      ladder: arState.ladder,
      last: arLast,
      history: arState.history.slice(-10).reverse(),
    });
  });
  apiRouter.post("/auto-reduce", (req, res) => {
    if (!requireOrderPin(req, res)) return;
    const enabled = req.body?.enabled;
    if (typeof enabled !== "boolean") {
      res.status(400).json({ error: "enabled(true/false)가 필요합니다." });
      return;
    }
    if (arState.enabled !== enabled) {
      arState.enabled = enabled;
      arHits = 0;
      arLog({ at: Date.now(), kind: "info", msg: enabled ? "청산방지 시스템 켬" : "청산방지 시스템 끔" });
      void arNotify(`ℹ️ [binance-lite] 청산방지 시스템 ${enabled ? "켬" : "끔"}`);
      if (enabled) void arCheck(true);
    }
    res.json({ enabled: arState.enabled });
  });

  app.use("/api", apiRouter);

  // Router에서 처리되지 않은 /api 요청만 404 (Express 4에서 /api/* 패턴은 환경에 따라 비일관적일 수 있음)
  app.use("/api", (req, res) => {
    console.warn(`[API 404] ${req.method} ${req.originalUrl}`);
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  async function getSpotUsdtPriceMap(): Promise<Record<string, number>> {
    if (spotTickerCache && Date.now() - spotTickerCache.at < 60_000) return spotTickerCache.map;
    const response = await fetch(`${SPOT_BASE_URL}/api/v3/ticker/price`);
    const rows = await response.json();
    const map: Record<string, number> = {};
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const px = parseFloat(r.price);
        if (r.symbol && Number.isFinite(px) && px > 0) map[r.symbol] = px;
      }
    }
    spotTickerCache = { at: Date.now(), map };
    return map;
  }

  function valueBalances(
    rows: Array<{ asset: string; qty: number }>,
    priceMap: Record<string, number>,
    stables?: Set<string>
  ): Array<{ asset: string; qty: number; usdt: number }> {
    const STABLE =
      stables ||
      new Set(["USDT", "USDC", "BUSD", "FDUSD", "BFUSD", "TUSD", "USD1", "DAI", "USDP"]);
    const out: Array<{ asset: string; qty: number; usdt: number }> = [];
    for (const r of rows) {
      const asset = String(r.asset || "").toUpperCase();
      const qty = Number(r.qty) || 0;
      if (!asset || Math.abs(qty) < 1e-12) continue;
      let usdt = 0;
      if (STABLE.has(asset)) usdt = qty;
      else {
        const px = priceMap[`${asset}USDT`] || priceMap[`${asset}USDC`] || priceMap[`${asset}BUSD`];
        if (Number.isFinite(px) && px > 0) usdt = qty * px;
      }
      out.push({ asset, qty, usdt });
    }
    return out.sort((a, b) => Math.abs(b.usdt) - Math.abs(a.usdt));
  }

  function mergeAssetRows(
    rows: Array<{ asset: string; qty: number; usdt: number }>
  ): Array<{ asset: string; qty: number; usdt: number }> {
    const map = new Map<string, { asset: string; qty: number; usdt: number }>();
    for (const r of rows) {
      const prev = map.get(r.asset);
      if (!prev) map.set(r.asset, { ...r });
      else map.set(r.asset, { asset: r.asset, qty: prev.qty + r.qty, usdt: prev.usdt + r.usdt });
    }
    return Array.from(map.values()).sort((a, b) => Math.abs(b.usdt) - Math.abs(a.usdt));
  }

  function sumUsdt(rows: Array<{ usdt: number }>): number {
    return rows.reduce((s, r) => s + (r.usdt || 0), 0);
  }

  // Helper for signed Binance requests (futures fapi or spot/sapi)
  async function binanceRequest(
    endpoint: string,
    method: string = "GET",
    params: Record<string, string> = {},
    opts?: { baseUrl?: string }
  ) {
    const baseUrl = opts?.baseUrl || BASE_URL;
    if (Date.now() < binanceBanUntil) {
      const untilText = new Date(binanceBanUntil).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
      const error: any = new Error(`Binance IP ban active until ${untilText} KST. Skipping retry to avoid extending the ban.`);
      error.status = 429;
      error.banUntil = binanceBanUntil;
      throw error;
    }

    if (!BINANCE_API_KEY || !BINANCE_API_SECRET) {
      throw new Error("BINANCE_API_KEY and BINANCE_API_SECRET are required");
    }

    const timestamp = Date.now().toString();
    const signParams = new URLSearchParams({ ...params, timestamp, recvWindow: "60000" });
    const signature = crypto
      .createHmac("sha256", BINANCE_API_SECRET)
      .update(signParams.toString())
      .digest("hex");

    const rateG = rateGroupOf(baseUrl);
    await rateAcquire(rateG, endpoint, method, endpointWeight(endpoint, method, params));

    console.log(`[Binance Request] ${method} ${baseUrl}${endpoint} (with params: ${JSON.stringify(params)})`);

    let url: string;
    let fetchOptions: RequestInit;

    if (method === "GET" || method === "DELETE") {
      // For GET/DELETE: all params go in the query string
      url = `${baseUrl}${endpoint}?${signParams.toString()}&signature=${signature}`;
      fetchOptions = {
        method,
        headers: { "X-MBX-APIKEY": BINANCE_API_KEY },
      };
    } else {
      // For POST/PUT: send params in the request body (application/x-www-form-urlencoded)
      // Only timestamp, recvWindow, and signature go in the URL for authentication traceability
      const bodyParams = new URLSearchParams({ ...params, timestamp, recvWindow: "60000", signature });
      url = `${baseUrl}${endpoint}`;
      fetchOptions = {
        method,
        headers: {
          "X-MBX-APIKEY": BINANCE_API_KEY,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: bodyParams.toString(),
      };
    }

    try {
      const response = await fetch(url, fetchOptions);
      rateNoteHeaders(rateG, response);

      const responseText = await response.text();
      let responseData: any;
      try {
        responseData = responseText ? JSON.parse(responseText) : {};
      } catch (e) {
        console.error(`[Binance Error] Failed to parse JSON from ${endpoint}. Response:`, responseText);
        responseData = { msg: responseText || "Empty response from Binance" };
      }

      if (!response.ok) {
        console.error(`[Binance Error] ${method} ${endpoint}:`, {
          status: response.status,
          data: responseData,
        });
        
        let msg = responseData.msg || responseData.error || `Binance API error (${response.status})`;
        const banUntilMatch = typeof msg === "string" ? msg.match(/banned until (\d+)/i) : null;
        if (response.status === 418 || responseData.code === -1003) {
          const parsedBanUntil = banUntilMatch ? Number(banUntilMatch[1]) : 0;
          binanceBanUntil = Number.isFinite(parsedBanUntil) && parsedBanUntil > Date.now()
            ? parsedBanUntil
            : Date.now() + 60 * 60 * 1000;
          persistBanUntil(binanceBanUntil);
          const untilText = new Date(binanceBanUntil).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
          msg = `Binance rate limit/IP ban active until ${untilText} KST. 자동 재시도를 중단했습니다.`;
        }
        if (typeof msg === 'string' && msg.includes("API-key, IP, or permissions")) {
          msg = `[AUTH_ERROR] 바이낸스 API 설정에서 'Enable Futures' 체크 및 IP 화이트리스트(${lastKnownIp})를 확인하세요.`;
        }
        const error: any = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
        error.status = response.status === 418 || response.status === 429 ? 429 : response.status;
        if (binanceBanUntil > Date.now()) error.banUntil = binanceBanUntil;
        if (isQuantRuleError(responseData.code, responseData.msg)) {
          const until = markQuantRestriction();
          const untilText = new Date(until).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
          error.message = `[-4400] ${responseData.msg || "Quantitative Rules violated"} — ${untilText} KST까지 신규 주문을 차단합니다(reduceOnly만 허용).`;
          error.code = -4400;
          error.restrictedUntil = until;
        }
        throw error;
      }

      return responseData;
    } catch (err: any) {
      console.error(`[Binance Request Failed] ${method} ${endpoint}:`, err.message);
      throw err;
    }
  }

  async function telegramRequest(method: string, body?: Record<string, unknown>) {
    if (!TELEGRAM_BOT_TOKEN) {
      const error: any = new Error("TELEGRAM_BOT_TOKEN 환경변수가 필요합니다.");
      error.status = 503;
      throw error;
    }

    const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok || data?.ok === false) {
      const error: any = new Error(data?.description || `Telegram API error (${response.status})`);
      error.status = response.status || 502;
      throw error;
    }

    return data;
  }

  function requireTelegramChatId() {
    if (!TELEGRAM_CHAT_ID) {
      const error: any = new Error("TELEGRAM_CHAT_ID 환경변수가 필요합니다. 먼저 봇에게 메시지를 보낸 뒤 /api/telegram/updates에서 chat id를 확인하세요.");
      error.status = 503;
      throw error;
    }
    return TELEGRAM_CHAT_ID;
  }

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api")) return next();
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // LAN 노출 방지: 기본은 loopback만 바인딩, 의도적으로 외부 공개할 때만 LISTEN_HOST 설정
  const host = process.env.LISTEN_HOST || "127.0.0.1";

  // 제한 해제 감시: 걸려 있는 동안만 1분 주기로 확인, 시작/해제를 텔레그램으로 알린다.
  let quantNotifiedUntil = quantPending ? tradingRestrictedUntil : 0;
  const kst = (ms: number) => new Date(ms).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  const notifyTelegram = async (text: string) => {
    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
    try {
      await telegramRequest("sendMessage", { chat_id: TELEGRAM_CHAT_ID, text, disable_web_page_preview: true });
    } catch (e: any) {
      console.warn("[Quant] telegram notify failed:", e?.message);
    }
  };
  const quantWatchTick = async () => {
    if (!quantPending) return;
    const now = Date.now();
    if (quantNotifiedUntil !== tradingRestrictedUntil) {
      quantNotifiedUntil = tradingRestrictedUntil;
      void notifyTelegram(`⚠️ [binance-lite] 선물 정량적 거래 규칙(-4400) 제한 감지. ${kst(tradingRestrictedUntil)} KST까지 신규 주문 차단(reduceOnly만 허용).`);
    }
    if (now < tradingRestrictedUntil) return;
    try {
      const data = await binanceRequest("/fapi/v1/apiTradingStatus");
      const locked = !!data?.isLocked ||
        (data?.indicators ? Object.values(data.indicators).some((arr: any) => Array.isArray(arr) && arr.some((i: any) => i?.isLocked)) : false);
      if (locked) {
        tradingRestrictedUntil = now + QUANT_RESTRICT_SHORT_MS;
        quantNotifiedUntil = tradingRestrictedUntil;
        persistQuantState();
        console.log("[Quant] still locked per apiTradingStatus; extended to", kst(tradingRestrictedUntil));
        return;
      }
      quantPending = false;
      persistQuantState();
      void notifyTelegram("✅ [binance-lite] 선물 거래 제한 해제 확인. 신규 주문 가능합니다.");
      console.log("[Quant] restriction released");
    } catch (e: any) {
      console.warn("[Quant] status probe failed (will retry):", e?.message);
    }
  };
  setInterval(() => { void quantWatchTick(); }, 60_000);

  app.listen(PORT, host, () => {
    console.log(`Server running on http://localhost:${PORT} (bound to ${host})`);
  });
}

type AiProvider = "gemini" | "claude" | "grok";

function selectAiProvider(requestedProvider?: unknown): AiProvider {
  const rawProvider =
    typeof requestedProvider === "string" && requestedProvider.trim()
      ? requestedProvider
      : process.env.AI_PROVIDER || "auto";
  const provider = rawProvider.toLowerCase();

  if (provider === "claude" || provider === "anthropic") return "claude";
  if (provider === "gemini" || provider === "google") return "gemini";
  if (provider === "grok" || provider === "xai" || provider === "x.ai") return "grok";
  if (provider !== "auto") {
    throw new Error("AI_PROVIDER는 gemini, claude, grok, auto 중 하나여야 합니다.");
  }

  if (process.env.XAI_API_KEY) return "grok";
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.CLAUDE_API_KEY) return "claude";
  throw new Error("GEMINI_API_KEY, CLAUDE_API_KEY 또는 XAI_API_KEY 환경변수가 필요합니다.");
}

function requireEnv(name: "GEMINI_API_KEY" | "CLAUDE_API_KEY" | "XAI_API_KEY"): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name}가 서버 환경변수에 설정되지 않았습니다.`);
  }
  // strip quotes / accidental inline-comment junk from .env copies
  return String(value).trim().replace(/^["']|["']$/g, "").split(/\s+#/)[0].trim();
}

startServer().catch(err => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
