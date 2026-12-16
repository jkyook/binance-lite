import { useEffect, useState } from 'react';

// 자동 축소 상태·토글 — 서버(/api/auto-reduce)가 30초마다 확인하고 주문한다. 화면을 닫아도 서버에서 돈다.
type Status = {
  enabled: boolean;
  rule: { ratio: number; triggerMult: number; stepDrop: number; stepRatio: number; confirmNeeded: number };
  lastOrderAt: number;
  ladder: { stage: number; anchor: number; firstPrice: number } | null;
  last: {
    at: number; status: string; mark?: number; liq?: number | null; trigger?: number | null; liqPct?: number | null;
    qty?: number; amt?: number; stage?: number; ratio?: number;
    plan?: Array<{ stage: number; price: number; ratio: number; sell: number; sellUsd: number; remain: number }>;
  };
  history: Array<{ at: number; kind: string; msg: string }>;
};

const usd = (n?: number) => (n != null && Number.isFinite(n) ? '$' + Math.round(n).toLocaleString('en-US') : '—');
const hm = (ms: number) =>
  new Date(ms).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

export default function AutoReducePanel() {
  const [st, setSt] = useState<Status | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const r = await fetch('/api/auto-reduce', { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) throw new Error(d?.error || String(r.status));
      setSt(d);
      setErr('');
    } catch (e: any) {
      setErr(e?.message || '상태 조회 실패');
    }
  };
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, []);

  const toggle = async () => {
    if (!st || busy) return;
    const next = !st.enabled;
    if (
      next &&
      !window.confirm(
        `청산방지 시스템을 켭니다.\n\n1) BTC 마크가가 시나리오 청산가의 ${st.rule.triggerMult}배 이하로 내려오면 BTCUSDT 매수 포지션의 ${Math.round(
          st.rule.ratio * 100
        )}%를 시장가로 매도합니다.\n2) 그 뒤로는 직전 매도 가격보다 ${Math.round(st.rule.stepDrop * 100)}% 내려갈 때마다 ${Math.round(
          st.rule.stepRatio * 100
        )}%씩 매도합니다.\n포지션을 줄이기만 하고 매도 포지션으로 넘어가지 않습니다.\n\n켤까요?`
      )
    )
      return;
    setBusy(true);
    try {
      const r = await fetch('/api/auto-reduce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d?.error || String(r.status));
      await load();
    } catch (e: any) {
      setErr(e?.message || '변경 실패');
    } finally {
      setBusy(false);
    }
  };

  const l = st?.last;
  const near = l?.mark && l?.trigger ? (l.mark / l.trigger - 1) * 100 : null;
  return (
    <div className="panel-soft p-2.5 mb-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[10px] text-ink-400">
            청산방지 시스템 · 청산가 ×{st?.rule.triggerMult ?? 1.2} 도달 {Math.round((st?.rule.ratio ?? 0.3) * 100)}% → 이후 {Math.round((st?.rule.stepDrop ?? 0.1) * 100)}% 하락마다 {Math.round((st?.rule.stepRatio ?? 0.2) * 100)}%
          </div>
          <div className="text-sm font-mono tabular-nums text-white">
            다음 매도 {usd(l?.trigger ?? undefined)}
            {l?.stage ? <span className="text-[11px] text-ink-400"> ({l.stage}단계 · {Math.round((l.ratio ?? 0) * 100)}%)</span> : null}
            <span className="ml-1.5 text-ink-400 text-[11px]">
              청산 {usd(l?.liq ?? undefined)} · 현재 {usd(l?.mark)}
              {near != null ? ` (${near >= 0 ? '+' : ''}${near.toFixed(1)}%)` : ''}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void toggle()}
          disabled={!st || busy}
          aria-pressed={!!st?.enabled}
          className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold border transition ${
            st?.enabled ? 'bg-danger/20 border-danger/50 text-danger' : 'bg-white/[0.04] border-white/10 text-ink-300'
          }`}
        >
          {st?.enabled ? '켜짐' : '꺼짐'}
        </button>
      </div>
      <div className="mt-1 text-[10px] font-mono text-ink-500 leading-snug">
        {err ? <span className="text-danger">{err}</span> : l ? `${l.status}${l.at ? ' · ' + hm(l.at) : ''}${l.qty ? ` · 축소 수량 ${l.qty} BTC` : ''}` : '불러오는 중…'}
      </div>
      {l?.plan && l.plan.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[10px] font-mono tabular-nums">
            <thead>
              <tr className="text-ink-500 text-left">
                <th className="font-normal py-0.5">단계</th>
                <th className="font-normal text-right">매도 시점(BTC)</th>
                <th className="font-normal text-right">현재가 대비</th>
                <th className="font-normal text-right">매도</th>
                <th className="font-normal text-right">금액</th>
                <th className="font-normal text-right">남는 BTC</th>
              </tr>
            </thead>
            <tbody>
              {l.plan.map((r) => (
                <tr key={r.stage} className="text-ink-300 border-t border-white/[0.04]">
                  <td className="py-0.5">{r.stage} · {Math.round(r.ratio * 100)}%</td>
                  <td className="text-right text-white">{usd(r.price)}</td>
                  <td className="text-right">{l.mark ? `${((r.price / l.mark - 1) * 100).toFixed(1)}%` : '—'}</td>
                  <td className="text-right text-danger">{r.sell} BTC</td>
                  <td className="text-right">{usd(r.sellUsd)}</td>
                  <td className="text-right">{r.remain}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-0.5 text-[9px] text-ink-500">가격이 계속 내린다고 가정 · 실제 다음 단계는 체결가에서 10% 아래 · 1단계 가격은 청산가에 따라 바뀜</div>
        </div>
      )}
      {st && st.history.filter((h) => h.kind !== 'info').length > 0 && (
        <div className="mt-1 text-[10px] font-mono text-ink-400 leading-snug space-y-0.5">
          {st.history
            .filter((h) => h.kind !== 'info')
            .slice(0, 3)
            .map((h) => (
              <div key={h.at} className={h.kind === 'error' ? 'text-danger' : ''}>
                {hm(h.at)} {h.msg}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
