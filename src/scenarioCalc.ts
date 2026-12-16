// 시나리오 청산가 계산 — 화면(App.tsx scenarioView)과 같은 계산을 서버 자동 축소에서 쓰기 위해 옮겨 둔 것.
// 모든 코인(금·ETF 제외)이 같은 비율로 움직인다고 보고, 순자산이 유지증거금 이하가 되는 하락률을 찾는다.
// 화면 쪽 계산을 바꾸면 이 파일도 같이 바꿀 것.

export const STABLE_ASSETS = new Set(["USDT", "USDC", "BUSD", "FDUSD", "BFUSD", "TUSD", "USD1", "DAI", "USDP"]);
export const ETF_FALLBACK_BASES = new Set(["DRAM", "KORU", "PAXG", "XAUT", "ARTY", "XBI", "XLE", "XAU", "TMF"]);
export const GOLD_TOKEN_BASES = new Set(["PAXG", "XAUT"]);

const positionBase = (symbol: string) => symbol.replace(/(USDT|USDC|BUSD)$/i, "").toUpperCase();
const isFuturesWalletName = (name: string) => /futures|usd.?s?-?m|coin.?-?m|usdⓈ|usdm|coinm/i.test(name);
const isShockCoin = (asset: string) => !GOLD_TOKEN_BASES.has(asset) && !ETF_FALLBACK_BASES.has(asset);

export function isEtfLikePosition(symbol: string, tradfi: Set<string>) {
  const sym = String(symbol || "").toUpperCase();
  if (!sym) return false;
  if (tradfi.has(sym)) return true;
  const base = positionBase(sym);
  if (GOLD_TOKEN_BASES.has(base)) return true;
  if (tradfi.size === 0 && ETF_FALLBACK_BASES.has(base)) return true;
  return false;
}

export type ScenarioInputs = {
  account: any; // /fapi/v2/account
  positions: any[]; // /fapi/v2/positionRisk
  walletsOverview: { totalUsdt: number; wallets: Array<{ name: string; balanceUsdt: number }> } | null;
  walletsDetails: { sections: Array<{ name: string; assets: Array<{ asset: string; usdt: number }> }> } | null;
  jupiter: { totalUsd: number; groups: Array<{ rows: Array<{ symbol: string; usd: number; side?: string }> }> } | null;
  tradfi: Set<string>;
  markOf: (asset: string) => number; // 코인 USDT 가격(없으면 NaN)
};

export type ScenarioLiq = {
  liqDownPct: number | null; // 청산까지 하락률(%) — 음수. 0 이면 이미 청산 구간
  liqUpPct: number | null; // 순매도 노출이라 상승해야 청산될 때
  baseExposure: number;
  equity0: number;
  binanceCoin: number;
  jupiterCoin: number;
  coinPosition: number;
};

export function computeScenarioLiq(inp: ScenarioInputs): ScenarioLiq | null {
  const { account, positions, walletsOverview, walletsDetails, jupiter, tradfi, markOf } = inp;
  if (!account || !Array.isArray(account.assets)) return null;

  // ── 담보 구성 (App.tsx scenarioCollateral)
  const futuresWallet = parseFloat(account.totalWalletBalance || "0") || 0;
  let futuresStable = 0;
  for (const a of account.assets) {
    const sym = String(a.asset || "").toUpperCase();
    const cwb = parseFloat(a.crossWalletBalance ?? a.walletBalance ?? "0");
    if (!Number.isFinite(cwb) || Math.abs(cwb) < 1e-12) continue;
    if (STABLE_ASSETS.has(sym) && cwb > 0) futuresStable += cwb;
  }
  futuresStable = Math.max(0, Math.min(futuresStable, futuresWallet));
  const futuresVolatile = Math.max(0, futuresWallet - futuresStable);

  let extraStable = 0;
  let extraVolatile = 0;
  for (const sec of walletsDetails?.sections || []) {
    if (isFuturesWalletName(sec.name)) continue;
    for (const a of sec.assets || []) {
      const sym = String(a.asset || "").toUpperCase();
      const usdt = Number(a.usdt) || 0;
      if (Math.abs(usdt) < 1e-8) continue;
      if (STABLE_ASSETS.has(sym)) extraStable += usdt;
      else if (GOLD_TOKEN_BASES.has(sym) || ETF_FALLBACK_BASES.has(sym)) continue;
      else extraVolatile += usdt;
    }
  }

  let jupiterStable = 0;
  let jupiterVolatile = 0;
  let jupiterBorrow = 0;
  for (const g of jupiter?.groups || []) {
    for (const row of g.rows || []) {
      const sym = String(row.symbol || "").toUpperCase();
      const usd = Number(row.usd) || 0;
      if (!sym || Math.abs(usd) < 0.01) continue;
      if (row.side === "borrow") {
        jupiterBorrow -= Math.abs(usd);
        continue;
      }
      if (STABLE_ASSETS.has(sym)) jupiterStable += usd;
      else if (GOLD_TOKEN_BASES.has(sym) || ETF_FALLBACK_BASES.has(sym)) continue;
      else jupiterVolatile += usd;
    }
  }

  // ── 선물 지갑 코인 담보 평가 (App.tsx walletCollateralRows)
  let markedFutures = 0;
  let hasMarked = false;
  for (const a of account.assets) {
    const asset = String(a.asset || "").toUpperCase();
    if (STABLE_ASSETS.has(asset) || !isShockCoin(asset)) continue;
    const wallet = parseFloat(a.walletBalance || "0");
    const cross = parseFloat(a.crossWalletBalance ?? a.walletBalance ?? "0");
    const qty = Number.isFinite(cross) ? cross : Number.isFinite(wallet) ? wallet : 0;
    if (Math.abs(qty) <= 1e-12) continue;
    const mark = markOf(asset);
    const usdt = Number.isFinite(mark) ? qty * mark : 0;
    markedFutures += usdt;
    if (Math.abs(usdt) >= 1) hasMarked = true;
  }
  const futuresCoin = hasMarked ? markedFutures : futuresVolatile;
  const binanceCoin = futuresCoin + extraVolatile;
  const jupiterCoin = jupiterVolatile;

  // ── 포지션
  type Leg = { etf: boolean; mark: number; amt: number; mmr: number; signed0: number };
  const legs: Leg[] = [];
  for (const pos of positions || []) {
    const amt = parseFloat(pos.positionAmt);
    const mark = parseFloat(pos.markPrice);
    if (!Number.isFinite(amt) || Math.abs(amt) < 1e-12 || !(mark > 0)) continue;
    const etf = isEtfLikePosition(pos.symbol, tradfi);
    const posInfo = (account.positions || []).find((p: any) => p.symbol === pos.symbol);
    const currentMaint = parseFloat(posInfo?.maintMargin || "0") || 0;
    const absNotional = Math.abs(amt * mark);
    const mmr = absNotional > 0 ? currentMaint / absNotional : 0.004;
    const sideRaw = String(pos.positionSide || "").toUpperCase();
    let signed0 = amt * mark;
    if (sideRaw === "SHORT" && signed0 > 0) signed0 = -Math.abs(signed0);
    else if (sideRaw === "LONG" && signed0 < 0) signed0 = Math.abs(signed0);
    legs.push({ etf, mark, amt, mmr: mmr || 0.004, signed0 });
  }
  const coinPosition = legs.filter((l) => !l.etf).reduce((s, l) => s + l.signed0, 0);
  const baseExposure = binanceCoin + jupiterCoin + coinPosition;

  const futuresMargin0 = parseFloat(account.totalMarginBalance || "0") || 0;
  const futuresWalletRow = walletsOverview?.wallets?.find((w) => isFuturesWalletName(w.name));
  const otherWallets =
    walletsOverview && Number.isFinite(walletsOverview.totalUsdt)
      ? walletsOverview.totalUsdt - (futuresWalletRow ? futuresWalletRow.balanceUsdt : 0)
      : extraStable + extraVolatile;
  const jupiterNet =
    jupiter && Number.isFinite(jupiter.totalUsd) ? jupiter.totalUsd : jupiterStable + jupiterVolatile + jupiterBorrow;
  const equity0 = futuresMargin0 + otherWallets + jupiterNet;

  const liquidatedAt = (pct: number) => {
    const change = pct / 100;
    const factor = Math.max(0, 1 + change);
    let maint = 0;
    for (const leg of legs) {
      if (leg.etf) {
        maint += Math.abs(leg.amt * leg.mark) * leg.mmr;
        continue;
      }
      maint += Math.abs(leg.signed0 * factor) * leg.mmr;
    }
    const marginBalance = equity0 + baseExposure * change;
    const buffer = marginBalance - maint;
    const ratio = maint <= 0 ? 0 : marginBalance <= 0 ? 999 : (maint / marginBalance) * 100;
    return buffer <= 0 || ratio >= 100;
  };
  const refine = (safe: number, hit: number) => {
    for (let i = 0; i < 30; i += 1) {
      const mid = (safe + hit) / 2;
      if (liquidatedAt(mid)) hit = mid;
      else safe = mid;
    }
    return hit;
  };

  let liqDownPct: number | null = null;
  for (let step = 0; step <= 190; step += 1) {
    const pct = -step * 0.5;
    if (liquidatedAt(pct)) {
      liqDownPct = step === 0 ? 0 : refine(pct + 0.5, pct);
      break;
    }
  }
  let liqUpPct: number | null = null;
  if (liqDownPct == null) {
    for (let step = 1; step <= 600; step += 1) {
      const pct = step * 0.5;
      if (liquidatedAt(pct)) {
        liqUpPct = refine(pct - 0.5, pct);
        break;
      }
    }
  }
  return { liqDownPct, liqUpPct, baseExposure, equity0, binanceCoin, jupiterCoin, coinPosition };
}
