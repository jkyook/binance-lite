// 교차마진 청산가 직접 계산 — 바이낸스와 같은 가정(다른 포지션 가격·담보 평가액은 지금 그대로)
//
// 이 심볼 가격이 P 가 되면:  마진잔고 + S·(P − M) = 다른 포지션 유지증거금 + (|S|·P·mmr − cum)
//   → P = (다른 유지증거금 − cum − 마진잔고 + S·M) / (S − |S|·mmr)
// 마진잔고는 계정 전체 달러 값(totalCrossWalletBalance + totalCrossUnPnl)을 쓴다.
// 자산별 marginBalance 는 그 자산 단위(BTC 는 BTC 수량)라 더하면 안 된다(옛 계산의 오류).
// 유지증거금률 구간표(mmr·cum)가 없으면 지금 유지증거금 ÷ 명목가를 실효율로 쓴다(cum=0) — 근사.

export type Bracket = { notionalFloor: number; notionalCap: number; maintMarginRatio: number; cum: number };

const num = (v: any) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

export function estimateCrossLiq(
  account: any,
  symbol: string,
  brackets?: Bracket[] | null
): { price: number | null; isolated: boolean } {
  const legs: any[] = (account?.positions || []).filter((p: any) => num(p.positionAmt) !== 0);
  const mine = legs.filter((p) => p.symbol === symbol);
  if (!mine.length) return { price: null, isolated: false };
  if (mine.some((p) => p.isolated === true || p.isolated === "true")) return { price: null, isolated: true };

  const S = mine.reduce((s, p) => s + num(p.positionAmt), 0);
  if (S === 0) return { price: null, isolated: false };
  const notional = mine.reduce((s, p) => s + num(p.notional), 0);
  const M = Math.abs(notional / S);
  const mmNow = mine.reduce((s, p) => s + num(p.maintMargin), 0);

  const crossWallet = account?.totalCrossWalletBalance;
  const marginBalance =
    crossWallet != null && crossWallet !== ""
      ? num(crossWallet) + num(account.totalCrossUnPnl)
      : num(account?.totalMarginBalance);
  const otherMM = legs
    .filter((p) => p.symbol !== symbol && !(p.isolated === true || p.isolated === "true"))
    .reduce((s, p) => s + num(p.maintMargin), 0);

  const solve = (mmr: number, cum: number) => {
    const den = S - Math.abs(S) * mmr;
    if (den === 0) return null;
    const p = (otherMM - cum - marginBalance + S * M) / den;
    return Number.isFinite(p) && p > 0 ? p : null;
  };

  if (brackets && brackets.length) {
    // 청산 지점의 명목가가 속한 구간을 찾을 때까지 반복(보통 1~2번)
    let b = brackets.find((x) => Math.abs(notional) >= x.notionalFloor && Math.abs(notional) < x.notionalCap) || brackets[0];
    for (let i = 0; i < 5; i++) {
      const p = solve(b.maintMarginRatio, b.cum);
      if (p == null) return { price: null, isolated: false };
      const nAt = Math.abs(S) * p;
      const nb = brackets.find((x) => nAt >= x.notionalFloor && nAt < x.notionalCap);
      if (!nb || nb === b) return { price: p, isolated: false };
      b = nb;
    }
    return { price: solve(b.maintMarginRatio, b.cum), isolated: false };
  }
  const mmr = Math.abs(notional) > 0 ? mmNow / Math.abs(notional) : 0.004;
  return { price: solve(mmr || 0.004, 0), isolated: false };
}
