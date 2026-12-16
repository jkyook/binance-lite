// 바이낸스 청산가 vs 직접 계산 비교 (읽기 전용, 주문 없음)
// 실행: npx tsx scripts/liq-compare.ts   (EC2 의 ~/binance-lite 에서, .env 의 API 키 사용)
import crypto from "crypto";
import fs from "fs";
import dotenv from "dotenv";
import { estimateCrossLiq, type Bracket } from "../src/liqEstimate";

dotenv.config();
const KEY = process.env.BINANCE_API_KEY || "";
const SECRET = process.env.BINANCE_API_SECRET || "";
if (!KEY || !SECRET) throw new Error("BINANCE_API_KEY / BINANCE_API_SECRET 없음");
try {
  const until = Number(fs.readFileSync("data/binance_ban_until", "utf8").trim());
  if (until > Date.now()) throw new Error(`바이낸스 조회 제한 중(${new Date(until).toISOString()}) — 나중에 실행`);
} catch (e: any) {
  if (String(e?.message || "").includes("제한")) throw e;
}

async function get(path: string, params: Record<string, string> = {}) {
  const q = new URLSearchParams({ ...params, timestamp: String(Date.now()), recvWindow: "60000" });
  const sig = crypto.createHmac("sha256", SECRET).update(q.toString()).digest("hex");
  const r = await fetch(`https://fapi.binance.com${path}?${q}&signature=${sig}`, { headers: { "X-MBX-APIKEY": KEY } });
  const body: any = await r.json();
  if (!r.ok) throw new Error(`${path} ${r.status} ${body?.msg || ""}`);
  return body;
}

const [account, risk, bracketsRaw, multi] = await Promise.all([
  get("/fapi/v2/account"),
  get("/fapi/v2/positionRisk"),
  get("/fapi/v1/leverageBracket"),
  get("/fapi/v1/multiAssetsMargin").catch(() => ({ multiAssetsMargin: "?" })),
]);
const brackets = new Map<string, Bracket[]>();
for (const b of bracketsRaw as any[]) {
  brackets.set(
    b.symbol,
    (b.brackets || []).map((x: any) => ({
      notionalFloor: Number(x.notionalFloor), notionalCap: Number(x.notionalCap),
      maintMarginRatio: Number(x.maintMarginRatio), cum: Number(x.cum),
    }))
  );
}

const f = (n: number | null) => (n == null ? "—" : n >= 100 ? n.toFixed(2) : n.toPrecision(6));
const pct = (a: number | null, b: number) => (a == null || !(b > 0) ? "" : ((a / b - 1) * 100).toFixed(2) + "%");
console.log(`멀티에셋 모드: ${multi.multiAssetsMargin}`);
console.log(
  `마진잔고(교차) ${(Number(account.totalCrossWalletBalance) + Number(account.totalCrossUnPnl)).toFixed(2)} · ` +
    `총 유지증거금 ${Number(account.totalMaintMargin).toFixed(2)} · 총 마진잔고 ${Number(account.totalMarginBalance).toFixed(2)}`
);
console.log("심볼 | 수량 | 현재가 | 바이낸스 청산가 | 직접(실효율) | 차이 | 직접(구간표) | 차이");
for (const p of (risk as any[]).filter((x) => Number(x.positionAmt) !== 0)) {
  const bin = Number(p.liquidationPrice);
  const eff = estimateCrossLiq(account, p.symbol).price;
  const exact = estimateCrossLiq(account, p.symbol, brackets.get(p.symbol)).price;
  console.log(
    [p.symbol, p.positionAmt, f(Number(p.markPrice)), bin > 0 ? f(bin) : "—(없음)", f(eff), pct(eff, bin), f(exact), pct(exact, bin), p.marginType === "isolated" ? "격리" : ""].join(" | ")
  );
}
