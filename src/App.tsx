import { useEffect, useState, useRef, useMemo, type ReactElement } from 'react';
import { estimateCrossLiq } from './liqEstimate';
import AutoReducePanel from './AutoReducePanel';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import {
  TrendingUp,
  TrendingDown,
  Activity,
  BarChart3,
  ShieldAlert,
  Zap,
  RefreshCw,
  Settings,
  Bell,
  ArrowRightLeft,
  ListFilter,
  DollarSign,
  PieChart,
  X,
} from 'lucide-react';
import { ResponsiveContainer, LineChart, ComposedChart, Line, Scatter, XAxis, YAxis, Tooltip, CartesianGrid, PieChart as RePieChart, Pie, Cell, Legend, ReferenceLine, useXAxisScale, useYAxisScale, useXAxisInverseScale, useYAxisInverseScale, usePlotArea } from 'recharts';
import { AssetStats, MarketInsight, FuturesPosition, FuturesOrder, FuturesTrade, FuturesTrades24h, FuturesTrade24hRow, HistoricalSnapshot, FuturesIncome } from './types';
import { BinanceService } from './services/binanceService';
import { AiProvider, AiChatMessage, getMarketInsights, sendAiChat } from './services/geminiService';

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];
const CONSTITUENT_CHART_RANGES = [
  { id: 'tick', label: '틱', kind: 'agg', ms: 0, interval: 'tick', limit: 400, bucketMs: 0, maxPages: 1 },
  { id: '1min', label: '1분봉', kind: 'candle', ms: 241 * 60 * 1000, interval: '1m', limit: 240, bucketMs: 0, maxPages: 1 },
  { id: '5min', label: '5분봉', kind: 'candle', ms: 289 * 5 * 60 * 1000, interval: '5m', limit: 288, bucketMs: 0, maxPages: 1 },
  { id: '10min', label: '10분봉', kind: 'candle', ms: 217 * 10 * 60 * 1000, interval: '5m', limit: 432, bucketMs: 0, maxPages: 1 },
  { id: '1h', label: '1시간봉', kind: 'candle', ms: 169 * 60 * 60 * 1000, interval: '1h', limit: 168, bucketMs: 0, maxPages: 1 },
  { id: '4h', label: '4시간봉', kind: 'candle', ms: 181 * 4 * 60 * 60 * 1000, interval: '4h', limit: 180, bucketMs: 0, maxPages: 1 },
  { id: '1d', label: '1일', kind: 'kline', ms: 24 * 60 * 60 * 1000, interval: '15m', limit: 96, bucketMs: 0, maxPages: 1 },
  { id: '1w', label: '1주일', kind: 'kline', ms: 7 * 24 * 60 * 60 * 1000, interval: '1h', limit: 168, bucketMs: 0, maxPages: 1 },
  { id: '1m', label: '1개월', kind: 'kline', ms: 31 * 24 * 60 * 60 * 1000, interval: '1d', limit: 366, bucketMs: 0, maxPages: 1 },
  { id: '3m', label: '3개월', kind: 'kline', ms: 92 * 24 * 60 * 60 * 1000, interval: '1d', limit: 366, bucketMs: 0, maxPages: 1 },
  { id: '6m', label: '6개월', kind: 'kline', ms: 183 * 24 * 60 * 60 * 1000, interval: '1d', limit: 366, bucketMs: 0, maxPages: 1 },
  { id: '1y', label: '1년', kind: 'kline', ms: 366 * 24 * 60 * 60 * 1000, interval: '1d', limit: 366, bucketMs: 0, maxPages: 1 },
] as const;
type ConstituentChartRange = typeof CONSTITUENT_CHART_RANGES[number]['id'];
type ConstituentChartRangeDef = typeof CONSTITUENT_CHART_RANGES[number];

const constituentChartRangeById = (id: string): ConstituentChartRangeDef =>
  CONSTITUENT_CHART_RANGES.find((item) => item.id === id) || CONSTITUENT_CHART_RANGES[10];

type ConstituentChartPoint = {
  t: number;
  price: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
};

const constituentChartKey = (symbol: string, range: ConstituentChartRangeDef) =>
  range.kind === 'kline' ? `${symbol}|${range.interval}|${range.limit}` : `${symbol}|${range.id}`;

const klineRowsToPoints = (rows: any[], bucketMs = 0): ConstituentChartPoint[] => {
  const buckets = new Map<number, ConstituentChartPoint>();
  (Array.isArray(rows) ? rows : []).forEach((k) => {
    const open = parseFloat(k[1]);
    const high = parseFloat(k[2]);
    const low = parseFloat(k[3]);
    const close = parseFloat(k[4]);
    const rawT = Number(k[0]);
    if (![rawT, open, high, low, close].every((n) => Number.isFinite(n)) || close <= 0) return;
    const t = bucketMs > 0 ? Math.floor(rawT / bucketMs) * bucketMs : rawT;
    const prev = buckets.get(t);
    if (!prev) {
      buckets.set(t, { t, price: close, open, high, low, close });
      return;
    }
    prev.high = Math.max(prev.high || high, high);
    prev.low = Math.min(prev.low || low, low);
    prev.close = close;
    prev.price = close;
  });
  return Array.from(buckets.values()).sort((a, b) => a.t - b.t);
};

const formatConstituentAxis = (id: string, value: number) => {
  const when = new Date(value);
  if (id === 'tick') {
    return when.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
  }
  if (id === '1min' || id === '5min' || id === '10min' || id === '1d') {
    return when.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
  }
  if (id === '1h' || id === '4h' || id === '1w') {
    return when.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
  }
  return when.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' });
};

const formatConstituentTooltip = (id: string, value: number) => {
  const when = new Date(value);
  if (id === 'tick') {
    return when.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
  }
  if (id === '1min' || id === '5min' || id === '10min' || id === '1h' || id === '4h' || id === '1d' || id === '1w') {
    return when.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
  }
  return when.toLocaleDateString('ko-KR', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' });
};
// 브라우저 탭 제목에 표시할 BTC 시세 (USDC 마켓)
const TITLE_SYMBOL = 'BTCUSDC';
// USD-M 주문 한도 300건/10초, 1200건/분. 450ms면 약 22건/10초라 한도에 닿지 않는다.
// 호가 전체 조회(가중치 5)는 8건마다 다시 받아 1호가가 오래 묵지 않게 한다.
const BULK_ORDER_GAP_MS = 450;
const BULK_BOOK_REFRESH_EVERY = 8;
const AI_PROVIDERS: { id: AiProvider; label: string }[] = [
  { id: 'grok', label: 'Grok' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'claude', label: 'Claude' },
];
const PORTFOLIO_COLORS = ['#3b82f6', '#10b981', '#f43f5e', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899', '#14b8a6', '#6366f1'];
const ETF_SLICE_COLOR = '#e8b86d';
const COIN_SLICE_COLOR = '#3ecfbf';
// exchangeInfo가 오기 전 임시. 로드되면 underlyingType !== COIN 이 우선이다.
const ETF_FALLBACK_BASES = new Set(['DRAM', 'KORU', 'PAXG', 'XAUT', 'ARTY', 'XBI', 'XLE', 'XAU', 'TMF']);
// PAXG·XAUT는 underlyingType이 COIN이지만 금 토큰이라 코인 하락률에서 뺀다.
const GOLD_TOKEN_BASES = new Set(['PAXG', 'XAUT']);

const positionBase = (symbol: string) => symbol.replace(/(USDT|USDC|BUSD)$/i, '').toUpperCase();

const tradfiSymbolSet = (exchangeInfo: any): Set<string> => {
  const set = new Set<string>();
  const rows = exchangeInfo?.symbols;
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const symbol = String(row?.symbol || '').toUpperCase();
      const kind = String(row?.underlyingType || '');
      if (symbol && kind && kind !== 'COIN') set.add(symbol);
    }
  }
  return set;
};

const isEtfLikePosition = (symbol: string, tradfi: Set<string>) => {
  const sym = String(symbol || '').toUpperCase();
  if (!sym) return false;
  if (tradfi.has(sym)) return true;
  const base = positionBase(sym);
  if (GOLD_TOKEN_BASES.has(base)) return true;
  if (tradfi.size === 0 && ETF_FALLBACK_BASES.has(base)) return true;
  return false;
};

function PositionMixDonut({
  etf,
  coin,
}: {
  etf: number;
  coin: number;
}) {
  const etfSize = Math.abs(etf);
  const coinSize = Math.abs(coin);
  const total = etfSize + coinSize;
  const rows = [
    { name: 'ETF', value: etfSize, signed: etf, color: ETF_SLICE_COLOR },
    { name: '코인', value: coinSize, signed: coin, color: COIN_SLICE_COLOR },
  ].filter((row) => row.value >= 1);
  const pct = (value: number) => (total > 0 ? Math.round((value / total) * 100) : 0);
  const signedUsd = (value: number) => {
    const n = Math.round(value);
    const body = Math.abs(n).toLocaleString();
    return n < 0 ? `−$${body}` : `$${body}`;
  };
  return (
    <div className="min-w-0 h-full flex flex-col justify-center">
      {total < 1 ? (
        <div className="h-[92px] flex items-center justify-center text-[9px] text-ink-500">없음</div>
      ) : (
        <div className="h-[92px]">
          <ResponsiveContainer width="100%" height="100%">
            <RePieChart>
              <Pie
                data={rows}
                dataKey="value"
                nameKey="name"
                innerRadius={26}
                outerRadius={40}
                paddingAngle={1}
                stroke="rgba(0,0,0,0)"
                isAnimationActive={false}
              >
                {rows.map((row) => (
                  <Cell key={row.name} fill={row.color} />
                ))}
              </Pie>
              <Tooltip
                contentStyle={{ backgroundColor: '#11151c', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '8px', fontSize: '11px' }}
                formatter={(value: number | string, name: string) => {
                  const n = Number(value);
                  const row = rows.find((item) => item.name === name);
                  if (!Number.isFinite(n) || total < 1 || !row) return ['—', name];
                  return [`${pct(n)}% · 순 ${signedUsd(row.signed)}`, name];
                }}
              />
            </RePieChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="text-[9px] text-center font-mono leading-tight">
        <span style={{ color: ETF_SLICE_COLOR }}>ETF {pct(etfSize)}%</span>
        <span className="text-ink-600"> · </span>
        <span style={{ color: COIN_SLICE_COLOR }}>코인 {pct(coinSize)}%</span>
      </div>
    </div>
  );
}
const ENABLE_USER_TRADES_SYNC = (import.meta as any).env?.VITE_ENABLE_USER_TRADES_SYNC === 'true';

type LiveTickerUpdate = Partial<AssetStats> & Pick<AssetStats, 'price'>;

const formatSeoulTime = (timestamp?: number) => {
  if (!timestamp) return '대기 중';

  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
};

const formatIncomeAmount = (raw: string | number) => {
  const v = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  const body = abs >= 1 ? v.toFixed(2) : abs >= 0.01 ? v.toFixed(4) : v.toFixed(6);
  return v > 0 ? `+${body}` : body;
};

const formatPct = (raw?: string | number | null) => {
  if (raw === undefined || raw === null || raw === '') return '—';
  const v = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(/%/g, ''));
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
};

const formatQty = (raw: string | number) => {
  const v = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  if (abs >= 100) return Math.round(v).toLocaleString();
  if (abs >= 1) return v.toFixed(2).replace(/\.?0+$/, '');
  if (abs >= 0.01) return v.toFixed(4).replace(/\.?0+$/, '');
  return v.toFixed(6).replace(/\.?0+$/, '');
};

const toDatetimeLocalValue = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

const formatUsdCompact = (raw: string | number) => {
  const v = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!Number.isFinite(v)) return '0';
  return Math.round(v).toLocaleString();
};

const formatSignedUsd = (raw: number) => {
  if (!Number.isFinite(raw)) return '$0';
  const rounded = Math.round(raw);
  const body = Math.abs(rounded).toLocaleString();
  if (rounded < 0) return `−$${body}`;
  if (rounded > 0) return `+$${body}`;
  return '$0';
};

type MarketBoardRow = {
  symbol: string;
  base: string;
  price: number;
  change: number;
  marketCap: number;
  quoteVolume: number;
};

const formatMarketCap = (value: number) => {
  if (!(value > 0)) return '—';
  if (value >= 1e12) return `$${(value / 1e12).toFixed(2)}T`;
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  return `$${Math.round(value).toLocaleString()}`;
};

const marketCapLookup = (base: string, caps: Record<string, number>) => {
  const direct = Number(caps[base]);
  if (direct > 0) return { cap: direct, key: base };
  const stripped = base.replace(/^(1000000|1000)/, '');
  if (stripped !== base && Number(caps[stripped]) > 0) return { cap: Number(caps[stripped]), key: stripped };
  if (base.startsWith('1M') && base.length > 2 && Number(caps[base.slice(2)]) > 0) {
    return { cap: Number(caps[base.slice(2)]), key: base.slice(2) };
  }
  return { cap: 0, key: base };
};

const buildMarketBoard = (
  tickers: Array<{ symbol?: string; lastPrice?: string; priceChangePercent?: string; quoteVolume?: string }>,
  caps: Record<string, number>,
  info: any,
  tradfi: Set<string>,
): MarketBoardRow[] => {
  const allowed = new Map<string, string>();
  const listed = info?.symbols;
  if (Array.isArray(listed)) {
    for (const row of listed) {
      if (row?.contractType !== 'PERPETUAL') continue;
      if (row?.status !== 'TRADING') continue;
      if (String(row?.quoteAsset || '').toUpperCase() !== 'USDT') continue;
      const kind = String(row?.underlyingType || '');
      if (kind && kind !== 'COIN') continue;
      const symbol = String(row?.symbol || '').toUpperCase();
      const base = String(row?.baseAsset || positionBase(symbol)).toUpperCase();
      if (!symbol || isEtfLikePosition(symbol, tradfi)) continue;
      allowed.set(symbol, base);
    }
  }
  const byKey = new Map<string, MarketBoardRow>();
  for (const raw of tickers) {
    const symbol = String(raw?.symbol || '').toUpperCase();
    let base = allowed.get(symbol);
    if (!base) {
      if (allowed.size > 0) continue;
      if (!symbol.endsWith('USDT') || symbol.includes('_')) continue;
      base = positionBase(symbol);
      if (isEtfLikePosition(symbol, tradfi)) continue;
    }
    const price = parseFloat(raw?.lastPrice || '');
    const change = parseFloat(raw?.priceChangePercent || '');
    const quoteVolume = parseFloat(raw?.quoteVolume || '');
    if (!(price > 0) || !Number.isFinite(change)) continue;
    const looked = marketCapLookup(base, caps);
    const next: MarketBoardRow = {
      symbol,
      base,
      price,
      change,
      marketCap: looked.cap,
      quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
    };
    const prev = byKey.get(looked.key);
    if (!prev) {
      byKey.set(looked.key, next);
      continue;
    }
    const nextExact = next.base === looked.key;
    const prevExact = prev.base === looked.key;
    if (nextExact && !prevExact) byKey.set(looked.key, next);
    else if (nextExact === prevExact && next.quoteVolume > prev.quoteVolume) byKey.set(looked.key, next);
  }
  return Array.from(byKey.values());
};

const formatTickerPrice = (raw?: string | number | null) => {
  const v = typeof raw === 'number' ? raw : parseFloat(String(raw ?? ''));
  if (!Number.isFinite(v) || v <= 0) return null;
  const abs = Math.abs(v);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits });
};

const CONSTITUENT_FILL_WEEK_MS = 7 * 24 * 60 * 60 * 1000 - 1000;

const constituentFillSide = (row: FuturesTrade): 'LONG' | 'SHORT' => {
  const pos = String((row as FuturesTrade & { positionSide?: string }).positionSide || '').toUpperCase();
  if (pos === 'SHORT') return 'SHORT';
  if (pos === 'LONG') return 'LONG';
  return row.side === 'SELL' ? 'SHORT' : 'LONG';
};

const ConstituentCandles = ({ points }: { points: ConstituentChartPoint[] }) => {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  if (!xScale || !yScale) return null;
  return (
    <g>
      {points.map((point, index) => {
        if (point.open == null || point.high == null || point.low == null || point.close == null) return null;
        const x = xScale(point.t);
        const yHigh = yScale(point.high);
        const yLow = yScale(point.low);
        const yOpen = yScale(point.open);
        const yClose = yScale(point.close);
        if (![x, yHigh, yLow, yOpen, yClose].every((n) => Number.isFinite(n))) return null;
        const next = points[index + 1];
        const gap = next ? Math.abs(xScale(next.t) - x) : 8;
        const half = Math.max(1.2, Math.min(5, gap * 0.32));
        const up = point.close >= point.open;
        const color = up ? '#10b981' : '#f43f5e';
        const top = Math.min(yOpen, yClose);
        const height = Math.max(1, Math.abs(yClose - yOpen));
        return (
          <g key={point.t}>
            <line x1={x} x2={x} y1={yHigh} y2={yLow} stroke={color} strokeWidth={1} />
            <rect x={x - half} y={top} width={half * 2} height={height} fill={color} />
          </g>
        );
      })}
    </g>
  );
};

const nearestConstituentPoint = (points: ConstituentChartPoint[], t: number) => {
  if (!points.length || !Number.isFinite(t)) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const right = points[lo];
  const left = points[lo - 1];
  if (!left) return right;
  return Math.abs(left.t - t) <= Math.abs(right.t - t) ? left : right;
};

const readAxisScale = (scale: ((value: number) => unknown) | undefined, value: number) => {
  if (!scale || !Number.isFinite(value)) return NaN;
  const out = scale(value);
  const n = typeof out === 'number' ? out : Number(out);
  return Number.isFinite(n) ? n : NaN;
};

const ConstituentPointer = ({ points, rangeId }: { points: ConstituentChartPoint[]; rangeId: string }) => {
  const plot = usePlotArea();
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const xInv = useXAxisInverseScale() as ((value: number) => unknown) | undefined;
  const yInv = useYAxisInverseScale() as ((value: number) => unknown) | undefined;
  const groupRef = useRef<SVGGElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const svg = groupRef.current ? groupRef.current.ownerSVGElement : null;
    if (!svg) return undefined;
    const move = (event: MouseEvent) => {
      const box = svg.getBoundingClientRect();
      setPos({ x: event.clientX - box.left, y: event.clientY - box.top });
    };
    const leave = () => setPos(null);
    svg.addEventListener('mousemove', move);
    svg.addEventListener('mouseleave', leave);
    return () => {
      svg.removeEventListener('mousemove', move);
      svg.removeEventListener('mouseleave', leave);
    };
  }, [points, plot]);

  const inside = pos && plot && pos.x >= plot.x && pos.x <= plot.x + plot.width && pos.y >= plot.y && pos.y <= plot.y + plot.height;
  let body: ReactElement | null = null;
  if (inside && pos && plot && xScale && yScale && xInv && yInv) {
    const xAtLeft = readAxisScale(xInv, plot.x);
    const xAtRight = readAxisScale(xInv, plot.x + plot.width);
    const xPixel = Number.isFinite(xAtLeft) && Number.isFinite(xAtRight) ? pos.x : pos.x - plot.x;
    const yAtTop = readAxisScale(yInv, plot.y);
    const yAtBottom = readAxisScale(yInv, plot.y + plot.height);
    const yPixel = Number.isFinite(yAtTop) && Number.isFinite(yAtBottom) ? pos.y : pos.y - plot.y;
    const atTime = readAxisScale(xInv, xPixel);
    const atPrice = readAxisScale(yInv, yPixel);
    const point = nearestConstituentPoint(points, atTime);
    if (point && Number.isFinite(atPrice)) {
      const priceText = (value?: number) => {
        const text = formatTickerPrice(value);
        return text ? `$${text}` : '—';
      };
      const lines = point.open != null && point.high != null && point.low != null && point.close != null
        ? [
            formatConstituentTooltip(rangeId, point.t),
            `시 ${priceText(point.open)}  종 ${priceText(point.close)}`,
            `고 ${priceText(point.high)}  저 ${priceText(point.low)}`,
            `포인터 ${priceText(atPrice)}`,
          ]
        : [
            formatConstituentTooltip(rangeId, point.t),
            `가격 ${priceText(point.price)}`,
            `포인터 ${priceText(atPrice)}`,
          ];
      const boxW = 196;
      const boxH = 8 + lines.length * 15;
      let boxX = pos.x + 14;
      let boxY = pos.y - boxH - 10;
      if (boxX + boxW > plot.x + plot.width) boxX = pos.x - boxW - 14;
      if (boxY < plot.y) boxY = pos.y + 14;
      boxX = Math.max(plot.x, Math.min(boxX, plot.x + plot.width - boxW));
      boxY = Math.max(plot.y, Math.min(boxY, plot.y + plot.height - boxH));
      body = (
        <g>
          <line x1={pos.x} x2={pos.x} y1={plot.y} y2={plot.y + plot.height} stroke="rgba(255,255,255,0.45)" strokeDasharray="3 3" />
          <line x1={plot.x} x2={plot.x + plot.width} y1={pos.y} y2={pos.y} stroke="rgba(255,255,255,0.45)" strokeDasharray="3 3" />
          <rect x={boxX} y={boxY} width={boxW} height={boxH} rx={6} fill="#11151c" stroke="rgba(255,255,255,0.14)" />
          {lines.map((line, index) => (
            <text key={line + index} x={boxX + 8} y={boxY + 16 + index * 15} fill={index === 0 ? '#8b98ad' : '#ffffff'} fontSize={11} fontFamily="ui-monospace, monospace">
              {line}
            </text>
          ))}
        </g>
      );
    }
  }
  return <g ref={groupRef}>{body}</g>;
};

const ConstituentFillArrow = (props: {
  cx?: number;
  cy?: number;
  payload?: { side?: string; qty?: number; price?: number; t?: number };
}) => {
  const cx = props.cx;
  const cy = props.cy;
  if (cx == null || cy == null || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  const long = props.payload?.side !== 'SHORT';
  const color = long ? '#10b981' : '#f43f5e';
  const price = formatTickerPrice(props.payload?.price);
  const when = props.payload?.t ? formatSeoulTime(props.payload.t) : '';
  const tip = `${long ? '롱' : '숏'} ${formatQty(props.payload?.qty || 0)}${price ? ` @ $${price}` : ''}${when ? ` ${when}` : ''}`;
  const d = long
    ? `M ${cx} ${cy} L ${cx - 5} ${cy + 10} L ${cx - 1.7} ${cy + 10} L ${cx - 1.7} ${cy + 15} L ${cx + 1.7} ${cy + 15} L ${cx + 1.7} ${cy + 10} L ${cx + 5} ${cy + 10} Z`
    : `M ${cx} ${cy} L ${cx - 5} ${cy - 10} L ${cx - 1.7} ${cy - 10} L ${cx - 1.7} ${cy - 15} L ${cx + 1.7} ${cy - 15} L ${cx + 1.7} ${cy - 10} L ${cx + 5} ${cy - 10} Z`;
  return (
    <g>
      <title>{tip}</title>
      <path d={d} fill={color} stroke={color} strokeWidth={0.6} />
    </g>
  );
};

/** KPI: 위 USD, 아래 KRW */
const KpiDualMoney = ({
  usd,
  rate,
  signed,
  valueClassName = 'text-white',
}: {
  usd: number;
  rate: number | null;
  signed?: boolean;
  valueClassName?: string;
}) => {
  const n = Number.isFinite(usd) ? usd : 0;
  const sign = signed && n >= 0 ? '+' : '';
  return (
    <div className="flex flex-col gap-0.5 leading-tight">
      <span className={`text-[16px] font-mono tabular-nums ${valueClassName}`}>
        {sign}${formatUsdCompact(n)}
      </span>
      {rate != null && Number.isFinite(rate) ? (
        <span className={`text-[11px] font-mono tabular-nums text-ink-400 ${signed ? (n >= 0 ? 'text-ok/70' : 'text-danger/70') : ''}`}>
          {sign}₩{formatUsdCompact(n * rate)}
        </span>
      ) : null}
    </div>
  );
};

const isRateLimitError = (msg?: string | null) =>
  !!msg && /ip ban|banned until|rate limit|418|-1003|too many requests/i.test(msg);

const isQuantRuleMessage = (msg?: string | null) =>
  !!msg && /-4400|Quantitative Rules|reduceOnly 주문만/i.test(msg);

const historyRangeLabel = (days: number) => (days === 92 ? '3M' : `${days}D`);

type IncomeListFilter = 'ALL' | 'REALIZED_PNL' | 'FUNDING_FEE' | 'COMMISSION';

export default function App() {
  const [stats, setStats] = useState<Record<string, AssetStats & { history: number[] }>>({});
  const [insights, setInsights] = useState<Record<string, MarketInsight>>({});
  const [activeSymbol, setActiveSymbol] = useState('BTCUSDT');
  const [aiProvider, setAiProvider] = useState<AiProvider>('grok');
  const [isAnalysing, setIsAnalysing] = useState(false);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [aiChatInput, setAiChatInput] = useState('');
  const [aiChatBusy, setAiChatBusy] = useState(false);
  const [aiChatMessages, setAiChatMessages] = useState<AiChatMessage[]>([]);
  const aiChatListRef = useRef<HTMLDivElement | null>(null);
  const [positions, setPositions] = useState<FuturesPosition[]>([]);
  const [openOrders, setOpenOrders] = useState<FuturesOrder[]>([]);
  const [trades, setTrades] = useState<FuturesTrade[]>([]);
  const [incomeHistory, setIncomeHistory] = useState<FuturesIncome[]>([]);
  const [incomeRange, setIncomeRange] = useState<{ start: number; end: number } | null>(null);
  const [accountBalance, setAccountBalance] = useState('0.00');
  const [accountInfo, setAccountInfo] = useState<any>(null);
  const [walletAssetsOpen, setWalletAssetsOpen] = useState(false);
  const walletChipRef = useRef<HTMLDivElement | null>(null);
  const [positionExposureOpen, setPositionExposureOpen] = useState(false);
  const positionChipRef = useRef<HTMLDivElement | null>(null);
  const [allWalletsOpen, setAllWalletsOpen] = useState(false);
  const allWalletsChipRef = useRef<HTMLDivElement | null>(null);
  const [allWalletsOverview, setAllWalletsOverview] = useState<{
    totalUsdt: number;
    wallets: Array<{ name: string; balanceUsdt: number; activate: boolean }>;
  } | null>(null);
  const [allWalletsDetails, setAllWalletsDetails] = useState<{
    sections: Array<{ name: string; usdt: number; assets: Array<{ asset: string; qty: number; usdt: number }> }>;
    errors?: string[];
  } | null>(null);
  const [allWalletsLoading, setAllWalletsLoading] = useState(false);
  const [allWalletsError, setAllWalletsError] = useState<string | null>(null);
  const [expandedWalletSection, setExpandedWalletSection] = useState<string | null>(null);
  const [cashOpen, setCashOpen] = useState(false);
  const cashChipRef = useRef<HTMLDivElement | null>(null);
  const [exposedOpen, setExposedOpen] = useState(false);
  const exposedChipRef = useRef<HTMLDivElement | null>(null);
  const [expandedExposedSection, setExpandedExposedSection] = useState<string | null>(null);
  const [jupiterOpen, setJupiterOpen] = useState(false);
  const jupiterChipRef = useRef<HTMLDivElement | null>(null);
  const [trades24h, setTrades24h] = useState<FuturesTrades24h | null>(null);
  const [trades24hOpen, setTrades24hOpen] = useState(false);
  const [trades24hSection, setTrades24hSection] = useState<'BUY' | 'SELL' | null>(null);
  const [trades24hLoading, setTrades24hLoading] = useState(false);
  const [trades24hError, setTrades24hError] = useState<string | null>(null);
  const trades24hChipRef = useRef<HTMLDivElement | null>(null);
  const trades24hAtRef = useRef(0);
  const TRADES_24H_GAP_MS = 300_000;
  const [marketBoardOpen, setMarketBoardOpen] = useState(false);
  const [marketBoardSort, setMarketBoardSort] = useState<'mcap' | 'gain'>('mcap');
  const [marketBoardRows, setMarketBoardRows] = useState<MarketBoardRow[]>([]);
  const [marketBoardLoading, setMarketBoardLoading] = useState(false);
  const [marketBoardError, setMarketBoardError] = useState<string | null>(null);
  const [marketCapsReady, setMarketCapsReady] = useState(true);
  const marketBoardRef = useRef<HTMLDivElement | null>(null);
  const marketBoardAtRef = useRef(0);
  const marketBoardHadInfoRef = useRef(false);
  const MARKET_BOARD_GAP_MS = 20_000;
  const [upbitBtcKrw, setUpbitBtcKrw] = useState<number | null>(null);
  const [jupiterPortfolio, setJupiterPortfolio] = useState<{
    address: string;
    totalUsd: number;
    groups: Array<{
      id: string;
      name: string;
      usd: number;
      rows: Array<{ symbol: string; qty: number; usd: number; side: string }>;
    }>;
    updatedAt?: number;
  } | null>(null);
  const [jupiterLoading, setJupiterLoading] = useState(false);
  const [jupiterError, setJupiterError] = useState<string | null>(null);
  const [expandedJupiterGroup, setExpandedJupiterGroup] = useState<string | null>(null);
  const allWalletsOverviewAtRef = useRef(0);
  const allWalletsDetailsAtRef = useRef(0);
  const ALL_WALLETS_OVERVIEW_GAP_MS = 300_000; // 자동 갱신 5분
  const ALL_WALLETS_DETAILS_GAP_MS = 180_000; // 클릭 상세 최소 3분
  const [fundingRates, setFundingRates] = useState<Record<string, any>>({});
  const [history, setHistory] = useState<HistoricalSnapshot[]>([]);
  const [historicalPrices, setHistoricalPrices] = useState<Record<string, { time: number, price: number }[]>>({});
  const [exchangeInfo, setExchangeInfo] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const dismissedErrorRef = useRef<string | null>(null);
  const [expandedPosition, setExpandedPosition] = useState(false);
  const [expandedOrders, setExpandedOrders] = useState(false);
  const [expandedTrades, setExpandedTrades] = useState(false);
  const [expandedIncome, setExpandedIncome] = useState(false);
  const [constituentSymbol, setConstituentSymbol] = useState<string | null>(null);
  const [constituentTrades, setConstituentTrades] = useState<Record<string, FuturesTrade[]>>({});
  const [constituentTradesLoading, setConstituentTradesLoading] = useState(false);
  const [constituentTradesError, setConstituentTradesError] = useState<string | null>(null);
  const constituentTradesAtRef = useRef<Record<string, number>>({});
  const [constituentKlines, setConstituentKlines] = useState<Record<string, ConstituentChartPoint[]>>({});
  const [constituentKlinesLoading, setConstituentKlinesLoading] = useState(false);
  const [constituentChartRange, setConstituentChartRange] = useState<ConstituentChartRange>('6m');
  const [showConstituentOrders, setShowConstituentOrders] = useState(true);
  const [showConstituentFills, setShowConstituentFills] = useState(false);
  const constituentKlinesRef = useRef(constituentKlines);
  const constituentKlinesAtRef = useRef<Record<string, number>>({});
  const [selectedOpenOrderKey, setSelectedOpenOrderKey] = useState<string | null>(null);
  const [cancellingOrderKey, setCancellingOrderKey] = useState<string | null>(null);
  const [placingBuyOrderKey, setPlacingBuyOrderKey] = useState<string | null>(null);
  const [showLimitBuyForm, setShowLimitBuyForm] = useState(false);
  const [limitBuyPrice, setLimitBuyPrice] = useState('');
  const [limitBuyQty, setLimitBuyQty] = useState('');
  const [showCoinDetails, setShowCoinDetails] = useState(false);
  const [tradeSort, setTradeSort] = useState<'time' | 'pnl'>('time');
  const [showScenarios, setShowScenarios] = useState(false);
  const [orderPercent, setOrderPercent] = useState(0.1);
  const [bulkAllPositions, setBulkAllPositions] = useState(false);
  const [bulkReduceOnly, setBulkReduceOnly] = useState(false);
  const [tradingStatus, setTradingStatus] = useState<{ restricted: boolean; restrictedUntil: number; binanceLocked?: boolean; binance?: any } | null>(null);
  const [usdKrwRate, setUsdKrwRate] = useState<number | null>(null);
  const [serverIp, setServerIp] = useState<string | null>(null);
  const [sendingTelegram, setSendingTelegram] = useState(false);
  // Stores cleanup functions returned by getLiveTicker (not raw WebSocket refs)
  const wsRefs = useRef<Record<string, () => void>>({});
  const [wsConnected, setWsConnected] = useState<Record<string, boolean>>({});
  const [priceFlash, setPriceFlash] = useState<Record<string, 'up' | 'down' | null>>({});
  const [lastPriceUpdatedAt, setLastPriceUpdatedAt] = useState<Record<string, number>>({});
  const prevPrices = useRef<Record<string, string>>({});
  const positionsRef = useRef<FuturesPosition[]>([]);
  const activeSymbolRef = useRef(activeSymbol);

  useEffect(() => { positionsRef.current = positions; }, [positions]);
  useEffect(() => { activeSymbolRef.current = activeSymbol; }, [activeSymbol]);

  const applyLiveTickerUpdate = (symbol: string, update: LiveTickerUpdate) => {
    setLastPriceUpdatedAt(prev => ({ ...prev, [symbol]: Date.now() }));

    const prev = prevPrices.current[symbol];
    if (prev && prev !== update.price) {
      const dir = parseFloat(update.price) > parseFloat(prev) ? 'up' : 'down';
      setPriceFlash(f => ({ ...f, [symbol]: dir }));
      setTimeout(() => setPriceFlash(f => ({ ...f, [symbol]: null })), 600);
    }
    prevPrices.current[symbol] = update.price;

    setStats(currentStats => {
      const current = currentStats[symbol];
      if (current && current.price === update.price) return currentStats;

      const newHistory = current?.history ? [...current.history] : [];
      if (newHistory.length > 0) {
        newHistory[newHistory.length - 1] = parseFloat(update.price);
      }

      const base = current || {
        symbol,
        price: update.price,
        change24h: '0',
        high24h: '0',
        low24h: '0',
        volume: '0',
        history: newHistory
      };

      return {
        ...currentStats,
        [symbol]: { ...base, ...update, symbol, history: newHistory }
      };
    });
  };

  const fetchExchangeRate = () => {
    fetch('https://api.exchangerate-api.com/v4/latest/USD')
      .then(res => res.json())
      .then(data => {
        if (data.rates && data.rates.KRW) {
          setUsdKrwRate(data.rates.KRW);
        }
      })
      .catch(err => console.error("Exchange rate fetch failed:", err));
  };

  // Check health and IP
  useEffect(() => {
    fetchExchangeRate();
    fetch('/api/health')
      .then(res => res.json())
      .then(data => {
        if (data.ip) setServerIp(data.ip);
      })
      .catch(err => console.error("Health check failed:", err));
  }, []);

  // Fetch Exchange Info
  useEffect(() => {
    fetch('/api/futures/exchange-info')
      .then(res => res.json())
      .then(data => setExchangeInfo(data))
      .catch(err => console.error("Exchange info failed:", err));
  }, []);

  const formatQuantity = (symbol: string, quantity: number) => {
    if (!exchangeInfo) return quantity.toFixed(3);
    const symInfo = exchangeInfo.symbols?.find((s: any) => s.symbol === symbol);
    if (!symInfo) return quantity.toFixed(3);
    
    const lotSizeFilter = symInfo.filters?.find((f: any) => f.filterType === 'LOT_SIZE');
    if (!lotSizeFilter) return quantity.toFixed(3);
    
    const stepSize = lotSizeFilter.stepSize;
    // Safely calculate precision from stepSize string
    const stepStr = parseFloat(stepSize).toString();
    const fixedPrecision = stepStr.indexOf('.') === -1 ? 0 : stepStr.split('.')[1].length;
    
    const factor = Math.pow(10, fixedPrecision);
    const formatted = (Math.floor(quantity * factor) / factor).toFixed(fixedPrecision);
    
    // Check against minQty. If calculated quantity is less than minQty, return minQty
    if (parseFloat(formatted) < parseFloat(lotSizeFilter.minQty)) {
      return lotSizeFilter.minQty;
    }
    
    return formatted;
  };

  const ceilToStep = (quantity: number, stepSize: string) => {
    const step = parseFloat(stepSize);
    if (!(step > 0) || !(quantity > 0)) return '';
    const trimmed = String(stepSize).replace(/0+$/, '');
    const decimals = trimmed.includes('.') ? (trimmed.split('.')[1] || '').length : 0;
    const steps = Math.ceil(quantity / step - 1e-10);
    return (steps * step).toFixed(decimals);
  };

  // 보유 비율이 최소 수량·최소 주문금액보다 작으면 주문 가능한 최소 수량으로 올린다.
  const bulkQuantity = (symbol: string, rawQty: number, price: string) => {
    const symInfo = exchangeInfo?.symbols?.find((s: any) => s.symbol === symbol);
    const lot = symInfo?.filters?.find((f: any) => f.filterType === 'LOT_SIZE');
    const notionalFilter = symInfo?.filters?.find((f: any) => f.filterType === 'MIN_NOTIONAL' || f.filterType === 'NOTIONAL');
    const minQty = parseFloat(lot?.minQty || '0');
    const minNotional = parseFloat(notionalFilter?.notional || notionalFilter?.minNotional || '0');
    const px = parseFloat(price);
    let need = rawQty;
    if (minQty > need) need = minQty;
    if (minNotional > 0 && px > 0 && minNotional / px > need) need = minNotional / px;
    if (!lot?.stepSize) return formatQuantity(symbol, need);
    let qty = ceilToStep(need, String(lot.stepSize));
    const step = parseFloat(lot.stepSize);
    if (minNotional > 0 && px > 0 && step > 0 && parseFloat(qty) * px < minNotional) {
      qty = ceilToStep(parseFloat(qty) + step, String(lot.stepSize));
    }
    return qty;
  };

  const alignToStep = (raw: string, step: string) => {
    const trimmed = String(step).replace(/0+$/, '');
    const decimals = trimmed.includes('.') ? (trimmed.split('.')[1] || '').length : 0;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return '';
    const factor = Math.pow(10, decimals);
    const snapped = Math.floor(n * factor + 1e-8) / factor;
    if (!(snapped > 0)) return '';
    return snapped.toFixed(decimals);
  };

  const formatLimitPrice = (symbol: string, raw: string) => {
    const symInfo = exchangeInfo?.symbols?.find((s: any) => s.symbol === symbol);
    const tick = symInfo?.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')?.tickSize;
    if (!tick) return Number(raw) > 0 ? String(raw) : '';
    return alignToStep(raw, String(tick));
  };

  const [bulkOrderResults, setBulkOrderResults] = useState<{ symbol: string, side: string, quantity: string, price?: string, status: 'success' | 'fail', error?: string }[] | null>(null);
  const [manualOrderSymbol, setManualOrderSymbol] = useState('BTCUSDT');
  const heldSymbols = useMemo(
    () => Array.from(new Set(positions.map(p => p.symbol).filter(Boolean))).sort(),
    [positions],
  );
  useEffect(() => {
    if (!heldSymbols.length) return;
    if (!heldSymbols.includes(manualOrderSymbol)) setManualOrderSymbol(heldSymbols[0]);
  }, [heldSymbols, manualOrderSymbol]);
  const [manualOrderQty, setManualOrderQty] = useState('0.001');
  const [manualOrderPrice, setManualOrderPrice] = useState('');
  const [manualOrderSide, setManualOrderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [submittingManualOrder, setSubmittingManualOrder] = useState(false);
  const [debugLog, setDebugLog] = useState<{ msg: string, time: string }[]>([]);

  // Income 표시 기간 (3/30/90/3M). 3M은 Binance 보존 한계(약 3개월) 근사값 92일.
  const [historyDays, setHistoryDays] = useState<number>(3);
  const historyDaysRef = useRef(historyDays);
  useEffect(() => { historyDaysRef.current = historyDays; }, [historyDays]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyProgress, setHistoryProgress] = useState<{ iter: number; collected: number }>({ iter: 0, collected: 0 });
  const [incomeListFilter, setIncomeListFilter] = useState<IncomeListFilter>('REALIZED_PNL');
  const [tradeWindowOpen, setTradeWindowOpen] = useState(false);
  const [tradeWindowEnd, setTradeWindowEnd] = useState('');
  const [tradeWindowRows, setTradeWindowRows] = useState<FuturesTrade24hRow[]>([]);
  const [tradeWindowLoading, setTradeWindowLoading] = useState(false);
  const [tradeWindowError, setTradeWindowError] = useState('');
  const [tradeWindowRange, setTradeWindowRange] = useState<{ start: number; end: number; buyUsd: number; sellUsd: number } | null>(null);
  const [tradeWindowPartial, setTradeWindowPartial] = useState(false);
  const [tradeWindowListOpen, setTradeWindowListOpen] = useState(false);
  const [tradeWindowHours, setTradeWindowHours] = useState<6 | 12>(12);
  const tradeWindowAbortRef = useRef<AbortController | null>(null);
  const tradeWindowReqRef = useRef(0);

  const loadTradeWindow = async (endMs: number, hours: 6 | 12) => {
    tradeWindowAbortRef.current?.abort();
    const controller = new AbortController();
    tradeWindowAbortRef.current = controller;
    const reqId = ++tradeWindowReqRef.current;
    setTradeWindowHours(hours);
    setTradeWindowRows([]);
    setTradeWindowRange(null);
    setTradeWindowPartial(false);
    setTradeWindowListOpen(false);
    setTradeWindowLoading(true);
    setTradeWindowError('');
    try {
      const symbols = positions
        .filter((p) => p.symbol && Math.abs(parseFloat(String(p.positionAmt || '0'))) > 0)
        .map((p) => p.symbol);
      const data = await BinanceService.getFuturesTradesWindow(endMs, symbols, hours, controller.signal);
      if (reqId !== tradeWindowReqRef.current) return;
      setTradeWindowRows(data.trades || []);
      setTradeWindowPartial(Boolean(data.partial));
      setTradeWindowRange({
        start: data.startTime,
        end: data.endTime,
        buyUsd: data.buyUsd,
        sellUsd: data.sellUsd,
      });
    } catch (err: unknown) {
      if (controller.signal.aborted || reqId !== tradeWindowReqRef.current) return;
      const message = err instanceof Error ? err.message : '체결 조회 실패';
      setTradeWindowError(message);
      setTradeWindowRows([]);
      setTradeWindowPartial(false);
    } finally {
      if (reqId === tradeWindowReqRef.current) setTradeWindowLoading(false);
    }
  };

  const tradeWindowBySymbol = useMemo(() => {
    const grouped = new Map<string, { symbol: string; buyUsd: number; sellUsd: number; realized: number; count: number }>();
    for (const row of tradeWindowRows) {
      const current = grouped.get(row.symbol) || { symbol: row.symbol, buyUsd: 0, sellUsd: 0, realized: 0, count: 0 };
      if (row.side === 'BUY') current.buyUsd += row.quoteQty;
      else current.sellUsd += row.quoteQty;
      current.realized += row.realizedPnl;
      current.count += 1;
      grouped.set(row.symbol, current);
    }
    return Array.from(grouped.values()).sort((a, b) => (b.buyUsd + b.sellUsd) - (a.buyUsd + a.sellUsd));
  }, [tradeWindowRows]);

  const tradeWindowMaxUsd = tradeWindowBySymbol.reduce((max, row) => Math.max(max, row.buyUsd + row.sellUsd), 0);
  // 동시 fetch 방지 + stale 응답 차단용 id
  const historyFetchIdRef = useRef(0);
  const historyFetchPromiseRef = useRef<Promise<void> | null>(null);
  const historyInFlightDaysRef = useRef<number | null>(null);

  const addLog = (msg: string) => {
    setDebugLog(prev => [{ msg, time: new Date().toLocaleTimeString() }, ...prev].slice(0, 10));
  };

  // Scenario — USD-M 담보 + Spot/Funding/Earn 등 (선물 지갑 제외해 이중계산 방지)
  const scenarioCollateral = useMemo(() => {
    const STABLE_ASSETS = new Set([
      'USDT', 'USDC', 'BUSD', 'FDUSD', 'BFUSD', 'TUSD', 'USD1', 'DAI', 'USDP',
    ]);
    const isFuturesWalletName = (name: string) =>
      /futures|usd.?s?-?m|coin.?-?m|usdⓈ|usdm|coinm/i.test(name);

    let futuresStable = 0;
    let futuresVolatile = 0;
    let futuresWallet = 0;
    const stableSet = new Set<string>();
    const volatileSet = new Set<string>();

    if (accountInfo?.assets) {
      futuresWallet = parseFloat(accountInfo.totalWalletBalance || '0') || 0;
      accountInfo.assets.forEach((asset: any) => {
        const sym = String(asset.asset || '').toUpperCase();
        const cwb = parseFloat(asset.crossWalletBalance ?? asset.walletBalance ?? '0');
        if (!Number.isFinite(cwb) || Math.abs(cwb) < 1e-12) return;
        if (STABLE_ASSETS.has(sym)) {
          if (cwb > 0) {
            futuresStable += cwb;
            stableSet.add(sym);
          }
        } else {
          volatileSet.add(sym);
        }
      });
      futuresStable = Math.max(0, Math.min(futuresStable, futuresWallet));
      futuresVolatile = Math.max(0, futuresWallet - futuresStable);
    }

    let extraStable = 0;
    let extraVolatile = 0;
    const extraByWallet: Array<{ name: string; stable: number; volatile: number }> = [];

    if (allWalletsDetails?.sections?.length) {
      for (const sec of allWalletsDetails.sections) {
        if (isFuturesWalletName(sec.name)) continue;
        let s = 0;
        let v = 0;
        for (const a of sec.assets || []) {
          const sym = String(a.asset || '').toUpperCase();
          const usdt = Number(a.usdt) || 0;
          if (Math.abs(usdt) < 1e-8) continue;
          if (STABLE_ASSETS.has(sym)) {
            s += usdt;
            stableSet.add(sym);
          } else if (GOLD_TOKEN_BASES.has(sym) || ETF_FALLBACK_BASES.has(sym)) {
            // 금·ETF 토큰은 코인 노출에서 뺀다.
          } else {
            v += usdt;
            volatileSet.add(sym);
          }
        }
        extraStable += s;
        extraVolatile += v;
        if (s + v > 0.01) extraByWallet.push({ name: sec.name, stable: s, volatile: v });
      }
    }

    const stableUsdt = futuresStable + extraStable;
    const volatileUsdt = futuresVolatile + extraVolatile;

    let jupiterStable = 0;
    let jupiterVolatile = 0;
    let jupiterBorrow = 0;
    if (jupiterPortfolio?.groups?.length) {
      for (const group of jupiterPortfolio.groups) {
        for (const row of group.rows) {
          const sym = String(row.symbol || '').toUpperCase();
          const usd = Number(row.usd) || 0;
          if (!sym || Math.abs(usd) < 0.01) continue;
          if (row.side === 'borrow') {
            jupiterBorrow -= Math.abs(usd);
            continue;
          }
          if (STABLE_ASSETS.has(sym)) {
            jupiterStable += usd;
            stableSet.add(sym);
          } else if (GOLD_TOKEN_BASES.has(sym) || ETF_FALLBACK_BASES.has(sym)) {
            // 금·ETF 토큰은 코인 노출에서 뺀다.
          } else {
            jupiterVolatile += usd;
            volatileSet.add(sym);
          }
        }
      }
    }
    // JLP는 Jupiter API 순자산에 들어 있다. 대출은 기준 노출(가격 충격)에서 빼고 순자산에만 둔다.
    if (Math.abs(jupiterStable) + Math.abs(jupiterVolatile) + Math.abs(jupiterBorrow) > 0.01) {
      extraByWallet.push({ name: 'Jupiter', stable: jupiterStable + jupiterBorrow, volatile: jupiterVolatile });
    }

    return {
      stableUsdt: stableUsdt + jupiterStable,
      volatileUsdt: volatileUsdt + jupiterVolatile,
      totalWallet: stableUsdt + volatileUsdt + jupiterStable + jupiterVolatile + jupiterBorrow,
      futuresWallet,
      futuresStable,
      futuresVolatile,
      extraStable,
      extraVolatile,
      extraWallet: extraStable + extraVolatile + jupiterStable + jupiterVolatile + jupiterBorrow,
      extraByWallet,
      stableAssets: Array.from(stableSet),
      volatileAssets: Array.from(volatileSet),
      includesOtherWallets: extraStable + extraVolatile + Math.abs(jupiterStable) + Math.abs(jupiterVolatile) + Math.abs(jupiterBorrow) > 0.01,
      jupiterUsd: jupiterStable + jupiterVolatile + jupiterBorrow,
      jupiterStable,
      jupiterVolatile,
      jupiterBorrow,
    };
  }, [accountInfo, allWalletsDetails, jupiterPortfolio]);

  useEffect(() => {
    if (!walletAssetsOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!walletChipRef.current?.contains(e.target as Node)) {
        setWalletAssetsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [walletAssetsOpen]);

  useEffect(() => {
    if (!positionExposureOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!positionChipRef.current?.contains(e.target as Node)) {
        setPositionExposureOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [positionExposureOpen]);

  useEffect(() => {
    if (!allWalletsOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!allWalletsChipRef.current?.contains(e.target as Node)) {
        setAllWalletsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [allWalletsOpen]);

  useEffect(() => {
    if (!trades24hOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!trades24hChipRef.current?.contains(e.target as Node)) {
        setTrades24hOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [trades24hOpen]);

  useEffect(() => {
    if (!marketBoardOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!marketBoardRef.current?.contains(e.target as Node)) {
        setMarketBoardOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [marketBoardOpen]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('https://api.upbit.com/v1/ticker?markets=KRW-BTC');
        if (!res.ok) return;
        const rows = await res.json();
        const px = Number(rows?.[0]?.trade_price);
        if (!cancelled && Number.isFinite(px) && px > 0) setUpbitBtcKrw(px);
      } catch {
        // 직전 시세를 유지한다.
      }
    };
    void load();
    const timer = window.setInterval(load, 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const fetchMarketBoard = async (opts?: { force?: boolean }) => {
    const force = !!opts?.force;
    const hasInfo = Array.isArray(exchangeInfo?.symbols) && exchangeInfo.symbols.length > 0;
    if (
      !force &&
      marketBoardHadInfoRef.current &&
      marketBoardAtRef.current > 0 &&
      Date.now() - marketBoardAtRef.current < MARKET_BOARD_GAP_MS &&
      marketBoardRows.length > 0
    ) {
      return;
    }
    setMarketBoardLoading(true);
    try {
      const [tickers, caps] = await Promise.all([
        BinanceService.getFuturesTicker24hAll(),
        BinanceService.getMarketCaps().catch(() => ({}) as Record<string, number>),
      ]);
      const rows = buildMarketBoard(tickers, caps, exchangeInfo, tradfiSymbols);
      marketBoardAtRef.current = Date.now();
      if (hasInfo) marketBoardHadInfoRef.current = true;
      setMarketCapsReady(Object.keys(caps).length > 0);
      setMarketBoardRows(rows);
      setMarketBoardError(rows.length ? null : '표시할 시세가 없습니다.');
    } catch (e: any) {
      setMarketBoardError(e?.message || '시장현황 조회 실패');
    } finally {
      setMarketBoardLoading(false);
    }
  };

  const marketBoardShown = useMemo(() => {
    const rows = marketBoardRows.slice();
    if (marketBoardSort === 'gain') {
      rows.sort((a, b) => b.change - a.change || b.marketCap - a.marketCap);
    } else {
      rows.sort((a, b) => b.marketCap - a.marketCap || b.quoteVolume - a.quoteVolume);
    }
    return rows.slice(0, 120);
  }, [marketBoardRows, marketBoardSort]);

  const fetchTrades24h = async (opts?: { force?: boolean }) => {
    const force = !!opts?.force;
    if (!force && trades24hAtRef.current > 0 && Date.now() - trades24hAtRef.current < TRADES_24H_GAP_MS) {
      return;
    }
    setTrades24hLoading(true);
    try {
      const data = await BinanceService.getFuturesTrades24h(force);
      trades24hAtRef.current = Date.now();
      setTrades24h(data);
      setTrades24hError(null);
    } catch (e: any) {
      setTrades24hError(e?.message || '24h 체결 조회 실패');
    } finally {
      setTrades24hLoading(false);
    }
  };

  const fetchAllWalletsOverview = async (opts?: { force?: boolean }) => {
    const force = !!opts?.force;
    if (!force && Date.now() - allWalletsOverviewAtRef.current < ALL_WALLETS_OVERVIEW_GAP_MS) {
      return;
    }
    try {
      // force여도 서버 캐시(3분) 우선 — IP 제한 완화. 강제 REST는 refresh=1
      const data = await BinanceService.getWalletsOverview(force);
      allWalletsOverviewAtRef.current = Date.now();
      setAllWalletsOverview({ totalUsdt: data.totalUsdt, wallets: data.wallets || [] });
      setAllWalletsError(null);
    } catch (e: any) {
      setAllWalletsError(e?.message || '지갑 총액 조회 실패');
    }
  };

  const fetchAllWalletsDetails = async (opts?: { force?: boolean }) => {
    const force = !!opts?.force;
    if (!force && allWalletsDetails && Date.now() - allWalletsDetailsAtRef.current < ALL_WALLETS_DETAILS_GAP_MS) {
      return;
    }
    setAllWalletsLoading(true);
    try {
      const data = await BinanceService.getWalletsDetails(force);
      setAllWalletsDetails({ sections: data.sections || [], errors: data.errors });
      allWalletsDetailsAtRef.current = Date.now();
      setAllWalletsError(null);
    } catch (e: any) {
      setAllWalletsError(e?.message || '지갑 상세 조회 실패');
    } finally {
      setAllWalletsLoading(false);
    }
  };

  const fetchJupiterPortfolio = async (opts?: { force?: boolean }) => {
    const force = !!opts?.force;
    if (force) setJupiterLoading(true);
    try {
      const data = await BinanceService.getJupiterPortfolio(force);
      setJupiterPortfolio({
        address: data.address,
        totalUsd: data.totalUsd,
        groups: data.groups || [],
        updatedAt: data.updatedAt,
      });
      setJupiterError(data.staleError || null);
    } catch (e: any) {
      setJupiterError(e?.message || 'Jupiter 잔고 조회 실패');
    } finally {
      if (force) setJupiterLoading(false);
    }
  };

  useEffect(() => {
    void fetchJupiterPortfolio();
    const timer = setInterval(() => { void fetchJupiterPortfolio(); }, 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!jupiterOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!jupiterChipRef.current?.contains(e.target as Node)) {
        setJupiterOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [jupiterOpen]);

  useEffect(() => {
    if (!exposedOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!exposedChipRef.current?.contains(e.target as Node)) {
        setExposedOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [exposedOpen]);

  useEffect(() => {
    if (!cashOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!cashChipRef.current?.contains(e.target as Node)) setCashOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [cashOpen]);

  // Wallet 호버/클릭용 담보 자산 내역 (수량 + USDT 평가액)
  // 주의: multi-asset에서 BTC/ETH 등의 marginBalance·walletBalance는 코인 수량이지 USDT가 아님
  const walletCollateralRows = useMemo(() => {
    if (!accountInfo?.assets) return [];
    const STABLE_ASSETS = new Set([
      'USDT', 'USDC', 'BUSD', 'FDUSD', 'BFUSD', 'TUSD', 'USD1', 'DAI', 'USDP',
    ]);
    const markOf = (asset: string): number => {
      const sym = `${asset}USDT`;
      const pxRaw =
        stats[sym]?.price ??
        positions.find((p) => p.symbol === sym)?.markPrice ??
        fundingRates[sym]?.markPrice;
      const px = typeof pxRaw === 'number' ? pxRaw : parseFloat(String(pxRaw ?? ''));
      return Number.isFinite(px) && px > 0 ? px : NaN;
    };
    return accountInfo.assets
      .map((a: any) => {
        const asset = String(a.asset || '').toUpperCase();
        const stable = STABLE_ASSETS.has(asset);
        const wallet = parseFloat(a.walletBalance || '0');
        const cross = parseFloat(a.crossWalletBalance ?? a.walletBalance ?? '0');
        const qty = Number.isFinite(cross) ? cross : (Number.isFinite(wallet) ? wallet : 0);
        let usdt = 0;
        let mark = NaN;
        if (stable) {
          // 스테이블: 수량 ≈ USDT
          usdt = qty;
          mark = 1;
        } else {
          mark = markOf(asset);
          usdt = Number.isFinite(mark) ? qty * mark : 0;
        }
        return { asset, qty, usdt, mark, stable };
      })
      .filter((r) => Math.abs(r.qty) > 1e-12)
      .sort((a, b) => Math.abs(b.usdt) - Math.abs(a.usdt));
  }, [accountInfo, stats, positions, fundingRates]);

  const walletCollateralUsdtSum = useMemo(
    () => walletCollateralRows.reduce((s, r) => s + r.usdt, 0),
    [walletCollateralRows]
  );

  // All Wallets 세부: Spot/Funding/Earn(API) + USD-M(로컬 account, fapi 재조회 없음)
  const allWalletsDetailSections = useMemo(() => {
    const sections = [...(allWalletsDetails?.sections || [])];
    const hasFutures = sections.some((s) => /futures|usd.?s?-?m|usdm|usdⓈ/i.test(s.name));
    if (!hasFutures && walletCollateralRows.length > 0) {
      sections.push({
        name: 'USDⓈ-M Futures',
        usdt: parseFloat(accountBalance) || walletCollateralUsdtSum,
        assets: walletCollateralRows.map((r) => ({ asset: r.asset, qty: r.qty, usdt: r.usdt })),
      });
    }
    return sections;
  }, [allWalletsDetails, walletCollateralRows, walletCollateralUsdtSum, accountBalance]);

  const tradfiSymbols = useMemo(() => tradfiSymbolSet(exchangeInfo), [exchangeInfo]);

  const scenarioExcludedEtf = useMemo(() => {
    const names: string[] = [];
    positions.forEach((pos) => {
      const amt = parseFloat(pos.positionAmt);
      if (!Number.isFinite(amt) || Math.abs(amt) < 1e-12) return;
      if (!isEtfLikePosition(pos.symbol, tradfiSymbols)) return;
      names.push(positionBase(pos.symbol));
    });
    return Array.from(new Set(names));
  }, [positions, tradfiSymbols]);

  // BTC 포지션이 없을 때 청산가 환산에 쓸 시세(시나리오를 다시 계산할 때만 읽는다)
  const btcRefPxRef = useRef(0);
  {
    const raw = stats['BTCUSDT']?.price;
    const px = typeof raw === 'number' ? raw : parseFloat(String(raw ?? ''));
    if (px > 0) btcRefPxRef.current = px;
  }
  const scenarioView = useMemo(() => {
    const empty = {
      rows: [] as Array<{
        pct: number;
        upnl: number;
        walletBalance: number;
        marginBalance: number;
        shownBalance: number;
        marginRatio: number;
        marginBuffer: number;
        cushionPercent: number;
        pnlToCollateral: number;
        effectiveLeverage: number;
        exposure: number;
        maintMargin: number;
        liquidated: boolean;
      }>,
      binanceCoin: 0,
      jupiterCoin: 0,
      coinPosition: 0,
      coinUpnl: 0,
      baseExposure: 0,
      equity0: 0,
      balance0: 0,
      liqDownPct: null as number | null,
      liqUpPct: null as number | null,
      refBtc: 0,
    };
    if (!accountInfo || !accountInfo.assets) return empty;

    const isShockCoin = (asset: string) =>
      !GOLD_TOKEN_BASES.has(asset) && !ETF_FALLBACK_BASES.has(asset);
    const markedFutures = walletCollateralRows
      .filter((row) => !row.stable && isShockCoin(row.asset) && Number.isFinite(row.usdt))
      .reduce((sum, row) => sum + row.usdt, 0);
    const hasMarkedFuturesCoin = walletCollateralRows.some(
      (row) => !row.stable && isShockCoin(row.asset) && Math.abs(row.usdt) >= 1
    );
    const futuresCoin = hasMarkedFuturesCoin ? markedFutures : scenarioCollateral.futuresVolatile;
    const binanceCoin = futuresCoin + scenarioCollateral.extraVolatile;
    const jupiterCoin = scenarioCollateral.jupiterVolatile;

    type ScenarioLeg = { etf: boolean; mark: number; amt: number; mmr: number; signed0: number };
    const legs: ScenarioLeg[] = [];
    let coinUpnl = 0;
    positions.forEach((pos) => {
      const amt = parseFloat(pos.positionAmt);
      const mark = parseFloat(pos.markPrice);
      if (!Number.isFinite(amt) || Math.abs(amt) < 1e-12 || !(mark > 0)) return;
      const etf = isEtfLikePosition(pos.symbol, tradfiSymbols);
      const posInfo = accountInfo.positions?.find((p: any) => p.symbol === pos.symbol);
      const currentMaint = parseFloat(posInfo?.maintMargin || '0') || 0;
      const absNotional = Math.abs(amt * mark);
      const mmr = absNotional > 0 ? currentMaint / absNotional : 0.004;
      const sideRaw = String((pos as FuturesPosition & { positionSide?: string }).positionSide || '').toUpperCase();
      let signed0 = amt * mark;
      if (sideRaw === 'SHORT' && signed0 > 0) signed0 = -Math.abs(signed0);
      else if (sideRaw === 'LONG' && signed0 < 0) signed0 = Math.abs(signed0);
      if (!etf) {
        const reported = parseFloat(pos.unRealizedProfit);
        const entry = parseFloat(pos.entryPrice);
        coinUpnl += Number.isFinite(reported) ? reported : amt * (mark - entry);
      }
      legs.push({ etf, mark, amt, mmr: mmr || 0.004, signed0 });
    });

    const coinPosition = legs.filter((leg) => !leg.etf).reduce((sum, leg) => sum + leg.signed0, 0);
    // 포지션 마크평가 = 진입 명목 + 미실현. 가격이 움직일 때 더하는 금액은 이 코인 노출이다.
    const baseExposure = binanceCoin + jupiterCoin + coinPosition;
    const futuresMargin0 = parseFloat(accountInfo.totalMarginBalance || '0') || 0;
    const futuresWalletRow = allWalletsOverview?.wallets?.find((w) =>
      /futures|usd.?s?-?m|coin.?-?m|usdⓈ|usdm|coinm/i.test(w.name)
    );
    const otherWallets = allWalletsOverview && Number.isFinite(allWalletsOverview.totalUsdt)
      ? allWalletsOverview.totalUsdt - (futuresWalletRow ? futuresWalletRow.balanceUsdt : 0)
      : scenarioCollateral.extraStable + scenarioCollateral.extraVolatile;
    const jupiterNet = jupiterPortfolio && Number.isFinite(jupiterPortfolio.totalUsd)
      ? jupiterPortfolio.totalUsd
      : scenarioCollateral.jupiterStable + scenarioCollateral.jupiterVolatile + scenarioCollateral.jupiterBorrow;
    // 청산·Cushion은 담보 할인이 들어간 마진잔고. 표에 보이는 잔액은 All Wallets + Jupiter.
    const equity0 = futuresMargin0 + otherWallets + jupiterNet;
    const balance0 = allWalletsOverview && Number.isFinite(allWalletsOverview.totalUsdt)
      ? allWalletsOverview.totalUsdt + jupiterNet
      : equity0;

    const evalAt = (pct: number) => {
      const change = pct / 100;
      const factor = Math.max(0, 1 + change);
      let maint = 0;
      let gross = 0;
      let exposure = (binanceCoin + jupiterCoin) * factor;
      for (const leg of legs) {
        const absNow = Math.abs(leg.amt * leg.mark);
        if (leg.etf) {
          maint += absNow * leg.mmr;
          gross += absNow;
          continue;
        }
        const signed = leg.signed0 * factor;
        exposure += signed;
        gross += Math.abs(signed);
        maint += Math.abs(signed) * leg.mmr;
      }
      const marginBalance = equity0 + baseExposure * change;
      const shownBalance = balance0 + baseExposure * change;
      const marginBuffer = marginBalance - maint;
      let marginRatio = 0;
      if (maint <= 0) marginRatio = 0;
      else if (marginBalance <= 0) marginRatio = 999;
      else marginRatio = (maint / marginBalance) * 100;
      const absExp = Math.abs(exposure);
      const cushionPercent = absExp > 0 ? (marginBuffer / absExp) * 100 : marginBuffer >= 0 ? 999 : 0;
      const liquidated = marginBuffer <= 0 || marginRatio >= 100;
      const upnl = coinUpnl + coinPosition * change;
      return {
        pct,
        upnl,
        walletBalance: equity0 - coinUpnl,
        marginBalance,
        shownBalance,
        marginRatio,
        marginBuffer,
        cushionPercent,
        pnlToCollateral: equity0 !== 0 ? (upnl / equity0) * 100 : -100,
        effectiveLeverage: marginBalance > 0 ? gross / marginBalance : 0,
        exposure,
        maintMargin: maint,
        liquidated,
      };
    };

    const scenarios = [-50, -40, -30, -20, -10, -5, 0, 5, 10, 20, 30, 50, 100, 200, 300];
    const rows = scenarios.map((pct) => evalAt(pct));
    // 0.5% 간격으로 처음 청산되는 칸을 찾고, 그 사이를 이분법으로 좁힌다(계단처럼 튀지 않게)
    const refine = (safe: number, hit: number) => {
      for (let i = 0; i < 30; i += 1) {
        const mid = (safe + hit) / 2;
        if (evalAt(mid).liquidated) hit = mid;
        else safe = mid;
      }
      return hit;
    };
    let liqDownPct: number | null = null;
    for (let step = 0; step <= 190; step += 1) {
      const pct = -step * 0.5;
      if (evalAt(pct).liquidated) {
        liqDownPct = step === 0 ? 0 : refine(pct + 0.5, pct);
        break;
      }
    }
    let liqUpPct: number | null = null;
    if (liqDownPct == null) {
      for (let step = 1; step <= 600; step += 1) {
        const pct = step * 0.5;
        if (evalAt(pct).liquidated) {
          liqUpPct = refine(pct - 0.5, pct);
          break;
        }
      }
    }
    // 청산가 환산 기준 BTC 가격 = 이 시나리오를 계산한 시점의 마크가(실시간 시세에 곱하면 가격 따라 움직인다)
    const btcPos = positions.find((p) => p.symbol === 'BTCUSDT');
    const btcMark = btcPos ? parseFloat(btcPos.markPrice) : NaN;
    const refBtc = btcMark > 0 ? btcMark : btcRefPxRef.current;

    return { rows, binanceCoin, jupiterCoin, coinPosition, coinUpnl, baseExposure, equity0, balance0, liqDownPct, liqUpPct, refBtc };
  }, [accountInfo, positions, scenarioCollateral, tradfiSymbols, walletCollateralRows, allWalletsOverview, jupiterPortfolio]);

  const scenarioResults = scenarioView.rows;

  // 청산가 직접 계산(교차마진) — 바이낸스 값과 나란히 보여 계산이 맞는지 비교한다. 계산식은 src/liqEstimate.ts
  const liquidationPriceEstimate = useMemo(() => {
    if (!accountInfo || positions.length === 0) return null;
    const pos = positions.find(p => p.symbol === activeSymbol && parseFloat(p.positionAmt) !== 0);
    if (!pos) return null;
    const est = estimateCrossLiq(accountInfo, activeSymbol).price;
    const binance = parseFloat(pos.liquidationPrice);
    return { est, binance: Number.isFinite(binance) && binance > 0 ? binance : null };
  }, [accountInfo, positions, activeSymbol]);

  // 변수명 sevenDayIncome은 호환을 위해 유지 (기간은 historyDays).
  const rangedIncome = useMemo(() => {
    return incomeHistory
      .filter(i => {
        if (!incomeRange) return true;
        return i.time >= incomeRange.start && i.time <= incomeRange.end;
      })
      .sort((a, b) => b.time - a.time);
  }, [incomeHistory, incomeRange]);

  const sevenDayIncome = useMemo(() => {
    if (incomeListFilter === 'ALL') return rangedIncome;
    return rangedIncome.filter(i => i.incomeType === incomeListFilter);
  }, [rangedIncome, incomeListFilter]);

  // 체결 패널: userTrades가 비어 있으면 REALIZED_PNL로 대체 표시
  const realizedHistory = useMemo(() => {
    return rangedIncome
      .filter(i => i.incomeType === 'REALIZED_PNL')
      .sort((a, b) => b.time - a.time);
  }, [rangedIncome]);

  // Aggregate는 필터와 무관하게 선택 기간 전체(rangedIncome) 기준
  const aggregatedIncome = useMemo(() => {
    const daily: Record<string, { date: string, income: number, expense: number, pnl: number }> = {};
    const fundingByCoin: Record<string, number> = {};
    const pnlByCoin: Record<string, number> = {};
    const commissionByCoin: Record<string, number> = {};

    rangedIncome.forEach(i => {
      const date = new Date(i.time).toLocaleDateString();
      const val = parseFloat(i.income);

      if (!daily[date]) daily[date] = { date, income: 0, expense: 0, pnl: 0 };

      if (i.incomeType === 'FUNDING_FEE') {
        if (val > 0) {
          daily[date].income += val;
        } else {
          daily[date].expense += Math.abs(val);
        }
        fundingByCoin[i.symbol] = (fundingByCoin[i.symbol] || 0) + val;
      } else if (i.incomeType === 'REALIZED_PNL') {
        daily[date].pnl += val;
        pnlByCoin[i.symbol] = (pnlByCoin[i.symbol] || 0) + val;
      } else if (i.incomeType === 'COMMISSION') {
        daily[date].expense += Math.abs(val);
        commissionByCoin[i.symbol] = (commissionByCoin[i.symbol] || 0) + val;
      }
    });

    const netIncome = rangedIncome
      .filter(i => ['REALIZED_PNL', 'FUNDING_FEE', 'COMMISSION'].includes(i.incomeType))
      .reduce((acc, i) => acc + parseFloat(i.income), 0);

    const realizedPnl = rangedIncome
      .filter(i => i.incomeType === 'REALIZED_PNL')
      .reduce((acc, i) => acc + parseFloat(i.income), 0);

    const fundingFees = rangedIncome
      .filter(i => i.incomeType === 'FUNDING_FEE')
      .reduce((acc, i) => acc + parseFloat(i.income), 0);

    return {
      daily: Object.values(daily).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()),
      funding: fundingByCoin,
      pnl: pnlByCoin,
      commission: commissionByCoin,
      netIncome,
      realizedPnl,
      fundingFees
    };
  }, [rangedIncome]);

  const estimated7DPNL = useMemo(() => {
    const allTimestamps = new Set<number>();
    Object.values(historicalPrices as Record<string, any[]>).forEach(hist => (hist as any[]).forEach(p => allTimestamps.add(p.time)));
    const sortedTimes = Array.from(allTimestamps).sort((a, b) => a - b);
    
    return sortedTimes.map(time => {
      let totalExp = 0;
      let totalUPNL = 0;
      
      positions.forEach(pos => {
        const hist = historicalPrices[pos.symbol];
        if (hist) {
          const point = hist.find(p => p.time === time);
          if (point) {
            const amount = parseFloat(pos.positionAmt);
            const entry = parseFloat(pos.entryPrice);
            const histPrice = point.price;
            totalExp += Math.abs(amount * histPrice);
            totalUPNL += amount * (histPrice - entry);
          }
        }
      });
      
      return {
        time,
        date: new Date(time).toLocaleDateString([], { month: 'numeric', day: 'numeric', hour: '2-digit' }),
        exposure: totalExp,
        pnl: totalUPNL
      };
    }).filter(d => d.exposure > 0);
  }, [historicalPrices, positions]);

  const positionMix = useMemo(() => {
    let etf = 0;
    let coin = 0;
    positions.forEach((pos) => {
      const amt = parseFloat(pos.positionAmt) || 0;
      const mark = parseFloat(pos.markPrice) || 0;
      const sideRaw = String((pos as FuturesPosition & { positionSide?: string }).positionSide || '').toUpperCase();
      let usd = amt * mark;
      if (!Number.isFinite(usd)) return;
      if (sideRaw === 'SHORT' && usd > 0) usd = -Math.abs(usd);
      else if (sideRaw === 'LONG' && usd < 0) usd = Math.abs(usd);
      if (Math.abs(usd) < 1) return;
      if (isEtfLikePosition(pos.symbol, tradfiSymbols)) etf += usd;
      else coin += usd;
    });
    return { etf, coin };
  }, [positions, tradfiSymbols]);

  // 1. WebSocket Management
  useEffect(() => {
    const symbolsToSubscribe = new Set([activeSymbol, TITLE_SYMBOL, ...SYMBOLS, ...positions.map(p => p.symbol)]);

    // Teardown connections no longer needed
    Object.keys(wsRefs.current).forEach(symbol => {
      if (!symbolsToSubscribe.has(symbol)) {
        console.log(`[WS] Closing connection for ${symbol}`);
        wsRefs.current[symbol](); // invoke cleanup
        delete wsRefs.current[symbol];
        setWsConnected(prev => { const n = { ...prev }; delete n[symbol]; return n; });
      }
    });

    symbolsToSubscribe.forEach(symbol => {
      if (wsRefs.current[symbol]) return; // already managed (reconnects internally)
      try {
        console.log(`[WS] Opening connection for ${symbol}`);
        wsRefs.current[symbol] = BinanceService.getLiveTicker(
          symbol,
          (update) => {
            applyLiveTickerUpdate(symbol, update);
          },
          (connected) => {
            setWsConnected(c => ({ ...c, [symbol]: connected }));
          }
        );
      } catch (e) {
        console.error(`Socket error for ${symbol}`, e);
      }
    });

    // Cleanup all on unmount
    return () => {
      Object.keys(wsRefs.current).forEach(sym => wsRefs.current[sym]?.());
      wsRefs.current = {};
    };
  }, [activeSymbol, positions]);

  // WebSocket is primary, but this keeps Active Market Intel moving when browser WS is blocked or reconnecting.
  useEffect(() => {
    let cancelled = false;

    const pollActivePrice = async () => {
      const symbols = Array.from(new Set([activeSymbol, TITLE_SYMBOL]));
      await Promise.all(symbols.map(async (symbol) => {
        const price = await BinanceService.getPrice(symbol);
        if (cancelled || !price || price === '0') return;
        applyLiveTickerUpdate(symbol, { symbol, price });
      }));
    };

    pollActivePrice();
    const interval = setInterval(pollActivePrice, 2000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeSymbol]);

  // Browser tab ticker — Binance-style live BTC last price in the document title
  const btcLastPrice = stats[TITLE_SYMBOL]?.price;
  useEffect(() => {
    const formatted = formatTickerPrice(btcLastPrice);
    document.title = formatted ? `${formatted} | ${TITLE_SYMBOL} | Binance Lite` : 'Binance Lite';
  }, [btcLastPrice]);

  // 2. Initial Data Fetching
  useEffect(() => {
    const initData = async () => {
      const symbolsForKlines = Array.from(new Set([...SYMBOLS, activeSymbol, ...positions.map(p => p.symbol)]));
      
      const fetch24hKlines = async () => {
        for (const symbol of symbolsForKlines) {
          try {
            const [klines, ticker] = await Promise.all([
              BinanceService.getKlines(symbol, '1h', 24),
              BinanceService.get24hTicker(symbol)
            ]);

            setStats(prev => {
              const history = klines && klines.length > 0 
                ? klines.map((k: any) => parseFloat(k[4]))
                : (prev[symbol]?.history || []);
              
              const price = ticker?.price || (klines.length > 0 ? klines[klines.length - 1][4].toString() : '0');
              if (price && price !== '0') {
                setLastPriceUpdatedAt(prev => ({ ...prev, [symbol]: Date.now() }));
              }

              return {
                ...prev,
                [symbol]: {
                  ...(prev[symbol] || {}),
                  symbol,
                  price,
                  change24h: ticker?.change24h || '0',
                  high24h: ticker?.high24h || '0',
                  low24h: ticker?.low24h || '0',
                  volume: ticker?.volume || '0',
                  history
                } as any
              };
            });
            await new Promise(resolve => setTimeout(resolve, 200));
          } catch (e) {
            console.error(`Failed init data for ${symbol}`, e);
          }
        }
      };

      await fetch24hKlines();
      await fetchFuturesData();
      await fetchHistoryData();
    };

    initData();
    // EC2/free-tier: REST 부담 완화 (로컬 원본 60s보다 길게)
    const interval = setInterval(fetchFuturesData, 120000);
    const historyInterval = setInterval(fetchHistoryData, 600000);

    return () => {
      clearInterval(interval);
      clearInterval(historyInterval);
    };
  }, []); // Run once on mount

  // historyDays 변경 시 200ms debounce 후 재fetch. 마운트 시점은 initData가 처리하므로 첫 렌더는 스킵.
  const isInitialRangeMount = useRef(true);
  useEffect(() => {
    if (isInitialRangeMount.current) {
      isInitialRangeMount.current = false;
      return;
    }
    const timer = setTimeout(() => { fetchHistoryData(); }, 200);
    return () => clearTimeout(timer);
  }, [historyDays]);

  // 3. Separate effect for long-term history based on positions
  useEffect(() => {
    const fetchLongTermHistory = async () => {
      const symbolsWithPos = positions.map(p => p.symbol);
      const newHistories: Record<string, { time: number, price: number }[]> = {};
      
      for (const symbol of symbolsWithPos) {
        // Only fetch if we don't have it already
        if (!historicalPrices[symbol]) {
          try {
            const klines = await BinanceService.getKlines(symbol, '4h', 42); 
            newHistories[symbol] = klines.map((k: any) => ({
              time: k[0],
              price: parseFloat(k[4])
            }));
            // Wait a bit between calls to avoid rate limit if many positions
            await new Promise(resolve => setTimeout(resolve, 600));
          } catch (e) {
            console.error(`Failed to fetch 4h klines for ${symbol}`, e);
          }
        }
      }
      
      if (Object.keys(newHistories).length > 0) {
        setHistoricalPrices(prev => ({ ...prev, ...newHistories }));
      }
    };

    if (positions.length > 0) {
      fetchLongTermHistory();
    }
  }, [positions]);

  // 4. Cleanup on unmount is handled inside the WebSocket Management effect above.

  const refreshAll = async () => {
    setIsAnalysing(true);
    fetchExchangeRate();
    try {
      await Promise.all([fetchFuturesData(), fetchHistoryData()]);
      setError(null);
    } catch (err) {
      setError("Refresh failed: IP might be restricted");
    } finally {
      setIsAnalysing(false);
    }
  };

  const fetchHistoryData = async () => {
    const daysWanted = historyDaysRef.current;

    // 같은 기간이 이미 진행 중이면 재사용. 기간이 바뀌면 이전 fetch를 stale 처리 후 새로 시작.
    if (historyFetchPromiseRef.current && historyInFlightDaysRef.current === daysWanted) {
      return historyFetchPromiseRef.current;
    }
    if (historyFetchPromiseRef.current) {
      historyFetchIdRef.current += 1; // in-flight 결과를 폐기
      try {
        await historyFetchPromiseRef.current;
      } catch {
        /* ignore */
      }
    }

    const myId = ++historyFetchIdRef.current;
    historyInFlightDaysRef.current = daysWanted;

    const runPromise = (async () => {
      const days = historyDaysRef.current;
      setHistoryLoading(true);
      setHistoryProgress({ iter: 0, collected: 0 });
      try {
        const now = Date.now();
        const displayStartMs = now - days * 24 * 60 * 60 * 1000;
        setIncomeRange({ start: displayStartMs, end: now });

        const onIncomeProgress = (p: { iter: number; collected: number }) => {
          if (myId === historyFetchIdRef.current) {
            setHistoryProgress({ iter: p.iter, collected: p.collected });
          }
        };

        // 1차: 실현/수수료만 빠르게 → History·요약에 바로 반영
        const coreIncome = await BinanceService.fetchIncomeHistory(
          displayStartMs,
          now,
          onIncomeProgress,
          {
            incomeTypes: ['REALIZED_PNL', 'COMMISSION'],
            delayMs: 120,
            dedupeKey: `core:${days}`,
          }
        ).catch(err => {
          console.error('Income(core) fetch failed:', err);
          return [] as FuturesIncome[];
        });

        if (myId !== historyFetchIdRef.current) return;
        let ranged = coreIncome.filter(i => i.time >= displayStartMs && i.time <= now);
        setIncomeHistory(ranged);

        // 2차: 펀딩 (건수 많음) — Net Income 정확도용
        const fundingIncome = await BinanceService.fetchIncomeHistory(
          displayStartMs,
          now,
          onIncomeProgress,
          {
            incomeTypes: ['FUNDING_FEE'],
            delayMs: 180,
            dedupeKey: `funding:${days}`,
          }
        ).catch(err => {
          console.error('Income(funding) fetch failed:', err);
          return [] as FuturesIncome[];
        });

        if (myId !== historyFetchIdRef.current) return;
        if (fundingIncome.length > 0) {
          const seen = new Set(ranged.map(i => `${i.tranId}_${i.incomeType}_${i.time}_${i.income}`));
          const merged = [...ranged];
          for (const item of fundingIncome) {
            if (item.time < displayStartMs || item.time > now) continue;
            const key = `${item.tranId}_${item.incomeType}_${item.time}_${item.income}`;
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(item);
            }
          }
          ranged = merged;
          setIncomeHistory(merged);
        }

        if (!ENABLE_USER_TRADES_SYNC) {
          // REALIZED_PNL로 History 패널을 채우므로 userTrades는 생략 (IP ban 방지).
          if (myId === historyFetchIdRef.current) setTrades([]);
          return;
        }

        const realizedSymbols = ranged
          .filter(i => i.incomeType === 'REALIZED_PNL' && i.symbol)
          .map(i => i.symbol);
        const currentPositions = positionsRef.current;
        const currentActiveSymbol = activeSymbolRef.current;
        const activeSymbols = new Set<string>([
          currentActiveSymbol,
          ...realizedSymbols,
          ...currentPositions.map(p => p.symbol),
        ]);

        // 실현 심볼 우선, 최대 8개
        const symbolsToFetch = [
          ...realizedSymbols.filter((s, idx, arr) => arr.indexOf(s) === idx),
          ...Array.from(activeSymbols),
        ].filter((s, idx, arr) => arr.indexOf(s) === idx).slice(0, 8);

        console.log('[History] Syncing userTrades for:', symbolsToFetch);
        const allTrades: FuturesTrade[] = [];
        for (const symbol of symbolsToFetch) {
          try {
            const symbolTrades = await BinanceService.getFuturesTrades(symbol, {
              startTime: displayStartMs,
              endTime: now,
              limit: 1000,
            });
            if (symbolTrades?.length) allTrades.push(...symbolTrades);
            await new Promise(r => setTimeout(r, 150));
          } catch (err) {
            console.warn(`Trades failed for ${symbol}:`, err);
          }
        }

        const sortedTrades = allTrades.sort((a, b) => b.time - a.time);
        console.log(`[History] Total trades found: ${sortedTrades.length}`);
        if (myId === historyFetchIdRef.current) setTrades(sortedTrades);
      } catch (err) {
        console.error('Global history fetch error:', err);
      } finally {
        if (myId === historyFetchIdRef.current) setHistoryLoading(false);
      }
    })();

    historyFetchPromiseRef.current = runPromise.finally(() => {
      if (historyFetchPromiseRef.current === runPromise) {
        historyFetchPromiseRef.current = null;
        historyInFlightDaysRef.current = null;
      }
    });
    return historyFetchPromiseRef.current;
  };

  const fetchFuturesData = async () => {
      try {
        const [pos, orders, acc, funding] = await Promise.all([
          BinanceService.getFuturesPositions(),
          BinanceService.getFuturesOpenOrders(),
          BinanceService.getFuturesAccount(),
          BinanceService.getFuturesFunding()
        ]);
        
        setPositions(pos);
        setOpenOrders(orders);
        setAccountInfo(acc);
        setAccountBalance(acc.totalWalletBalance || '0.00');
        
        const fundingMap: Record<string, any> = {};
        if (Array.isArray(funding)) {
          funding.forEach((f: any) => fundingMap[f.symbol] = f);
        } else if (funding.symbol) {
          fundingMap[funding.symbol] = funding;
        }
        setFundingRates(fundingMap);

        // 총액과 코인/스테이블 분해. 상세는 3분 간격이라 매 틱 REST가 아니다.
        void fetchAllWalletsOverview({ force: false });
        void fetchAllWalletsDetails({ force: false });
        void fetchTrades24h({ force: false });

        // Calculate Totals for History
        const totalUPNLVal = pos.reduce((acc, p) => acc + parseFloat(p.unRealizedProfit), 0);
        const exposureVal = pos.reduce((acc, p) => acc + (Math.abs(parseFloat(p.positionAmt)) * parseFloat(p.markPrice)), 0);
        const balanceVal = parseFloat(acc.totalWalletBalance || '0');

        setHistory(prev => {
          const newSnapshot: HistoricalSnapshot = {
            timestamp: Date.now(),
            totalBalance: balanceVal,
            totalUPNL: totalUPNLVal,
            exposure: exposureVal,
            fundingValue: 0 // Simplification for now
          };
          const next = [...prev, newSnapshot];
          return next.slice(-30); // Keep last 30 data points
        });
        
        dismissedErrorRef.current = null;
        setDismissedError(null);
        setError(null);
      } catch (err: any) {
        console.error("Futures data fetch error:", err);
        const msg = err?.message || 'API request failed';
        if (dismissedErrorRef.current !== msg) setError(msg);
      }
    };

  const dismissError = () => {
    if (error) {
      dismissedErrorRef.current = error;
      setDismissedError(error);
    }
    setError(null);
  };

  const loadBook = async (symbol?: string): Promise<Record<string, { bidPrice: string; askPrice: string }>> => {
    const q = symbol ? `?symbol=${encodeURIComponent(symbol)}` : '';
    const res = await fetch(`/api/futures/book-ticker${q}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || data?.msg || `호가 조회 실패 (${res.status})`);
    if (symbol) {
      return { [symbol]: { bidPrice: String(data.bidPrice), askPrice: String(data.askPrice) } };
    }
    return data.tickers || {};
  };

  const touchPrice = (
    book: Record<string, { bidPrice: string; askPrice: string }>,
    symbol: string,
    side: 'BUY' | 'SELL',
  ) => {
    const row = book[symbol];
    if (!row) return '';
    const raw = side === 'BUY' ? row.bidPrice : row.askPrice;
    return formatLimitPrice(symbol, raw);
  };

  const executeManualOrder = async () => {
    if (submittingManualOrder) return;
    const symbol = manualOrderSymbol.toUpperCase().trim();
    const quantity = formatQuantity(symbol, parseFloat(manualOrderQty));
    if (!(parseFloat(quantity) > 0)) {
      alert('수량을 확인해 주세요.');
      return;
    }
    // 가격 입력칸에 숫자가 있으면 그 지정가로, 비어 있으면 기존처럼 1호가로 주문
    const typedPrice = manualOrderPrice.trim();
    if (typedPrice && !(Number(typedPrice) > 0)) {
      alert('주문가격을 확인해 주세요. (비우면 1호가)');
      return;
    }
    setSubmittingManualOrder(true);
    addLog(`Manual Order Start: ${manualOrderSide} ${quantity} ${symbol} @ ${typedPrice || `best ${manualOrderSide === 'BUY' ? 'bid' : 'ask'}`}`);
    try {
      let price: string;
      let priceLabel: string;
      if (typedPrice) {
        price = formatLimitPrice(symbol, typedPrice);
        priceLabel = '입력 지정가';
      } else {
        const book = await loadBook(symbol);
        price = touchPrice(book, symbol, manualOrderSide);
        priceLabel = manualOrderSide === 'BUY' ? '매수1호가' : '매도1호가';
      }
      if (!price) {
        addLog('FAILED: 주문가격을 정하지 못했습니다.');
        alert(`${symbol} 주문가격을 정하지 못했습니다.`);
        return;
      }
      if (!window.confirm(`${manualOrderSide} ${quantity} ${symbol} @ ${price} (${priceLabel}) 주문을 실행합니다. 진행할까요?`)) return;

      const payload = {
        symbol,
        side: manualOrderSide,
        type: 'LIMIT',
        quantity,
        price,
      };

      const endpoint = '/api/futures/order';
      addLog(`Requesting: POST ${endpoint} LIMIT @ ${price}...`);

      const res = await BinanceService.authorizedOrder(endpoint, payload);

      addLog(`Response Status: ${res.status}`);
      const text = await res.text();

      if (!res.ok) {
        addLog(`FAILED: ${text}`);
      } else {
        const data = JSON.parse(text);
        addLog(`SUCCESS: ORDER_ID ${data.orderId}`);
        fetchFuturesData();
      }
    } catch (e: any) {
      addLog(`CATCH ERROR: ${e.message}`);
      console.error("Manual order error:", e);
    } finally {
      setSubmittingManualOrder(false);
    }
  };

  const handleCancelOpenOrder = async () => {
    const selectedOrder = openOrders.find(order => `${order.symbol}-${order.orderId}` === selectedOpenOrderKey);
    if (!selectedOrder || cancellingOrderKey) return;

    const orderLabel = `${selectedOrder.side} ${selectedOrder.symbol} #${selectedOrder.orderId}`;
    if (!confirm(`${orderLabel} 미체결 주문을 취소하시겠습니까?`)) return;

    const orderKey = `${selectedOrder.symbol}-${selectedOrder.orderId}`;
    setCancellingOrderKey(orderKey);
    addLog(`Cancel Order Start: ${orderLabel}`);
    try {
      await BinanceService.cancelFuturesOrder(selectedOrder.symbol, selectedOrder.orderId);
      addLog(`CANCELLED: ORDER_ID ${selectedOrder.orderId}`);
      setSelectedOpenOrderKey(null);
      await fetchFuturesData();
    } catch (e: any) {
      addLog(`CANCEL FAILED: ${e.message}`);
      alert(e.message || '주문 취소에 실패했습니다.');
    } finally {
      setCancellingOrderKey(null);
    }
  };

  const handleLimitBuyFromSelectedOrder = async () => {
    const selectedOrder = openOrders.find(order => `${order.symbol}-${order.orderId}` === selectedOpenOrderKey);
    if (!selectedOrder || placingBuyOrderKey) return;

    const originalQty = parseFloat(selectedOrder.origQty);
    const executedQty = parseFloat(selectedOrder.executedQty || '0');
    const remainingQty = Math.max(0, originalQty - executedQty);
    const defaultPrice = parseFloat(selectedOrder.price);
    setLimitBuyPrice(Number.isFinite(defaultPrice) && defaultPrice > 0 ? defaultPrice.toString() : '');
    setLimitBuyQty(remainingQty > 0 ? remainingQty.toString() : selectedOrder.origQty);
    setShowLimitBuyForm(true);
  };

  const submitLimitBuyOrder = async () => {
    const selectedOrder = openOrders.find(order => `${order.symbol}-${order.orderId}` === selectedOpenOrderKey);
    if (!selectedOrder || placingBuyOrderKey) return;

    const orderKey = `${selectedOrder.symbol}-${selectedOrder.orderId}`;
    const price = parseFloat(limitBuyPrice);
    const quantity = parseFloat(limitBuyQty);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
      alert('가격과 수량은 0보다 큰 숫자로 입력해야 합니다.');
      return;
    }

    setPlacingBuyOrderKey(orderKey);
    addLog(`Limit Buy Start: BUY ${limitBuyQty} ${selectedOrder.symbol} @ ${limitBuyPrice}`);
    try {
      const res = await BinanceService.authorizedOrder('/api/futures/order', {
          symbol: selectedOrder.symbol,
          side: 'BUY',
          type: 'LIMIT',
          quantity: limitBuyQty.trim(),
          price: limitBuyPrice.trim(),
        });

      const text = await res.text();
      if (!res.ok) {
        addLog(`LIMIT BUY FAILED: ${text}`);
        let errorMessage = text;
        try {
          const data = JSON.parse(text);
          errorMessage = data.error || data.msg || text;
        } catch (e) {
          // Use raw server text when it is not JSON.
        }
        alert(errorMessage || '지정가 매수 주문에 실패했습니다.');
        return;
      }

      const data = JSON.parse(text);
      addLog(`LIMIT BUY SUCCESS: ORDER_ID ${data.orderId}`);
      setShowLimitBuyForm(false);
      await fetchFuturesData();
    } catch (e: any) {
      addLog(`LIMIT BUY ERROR: ${e.message}`);
      alert(e.message || '지정가 매수 주문 중 오류가 발생했습니다.');
    } finally {
      setPlacingBuyOrderKey(null);
    }
  };

  const refreshTradingStatus = async () => {
    try {
      const st = await BinanceService.getTradingStatus();
      setTradingStatus(st);
      return st;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    void refreshTradingStatus();
    const t = setInterval(() => { void refreshTradingStatus(); }, 300_000);
    return () => clearInterval(t);
  }, []);

  const handleBulkOrder = async (side: 'BUY' | 'SELL', onlyType: 'LONG' | 'SHORT') => {
    if (isAnalysing) return;

    // 슬라이더 0.5는 0.5%. 보유 1 ETH → 0.005 ETH.
    const positionFraction = orderPercent / 100;
    const allHeld = bulkAllPositions;
    const targets = positions.filter(p => {
       const amt = parseFloat(p.positionAmt);
       if (!(amt !== 0)) return false;
       if (allHeld) return true;
       if (onlyType === 'LONG') return amt > 0;
       if (onlyType === 'SHORT') return amt < 0;
       return false;
    });

    if (targets.length === 0) {
      alert(allHeld ? '보유 중인 포지션이 없습니다.' : `No active ${onlyType} positions found.`);
      return;
    }

    const touchLabel = side === 'BUY' ? '매수1호가' : '매도1호가';
    const scopeLabel = allHeld
      ? `롱·숏 보유 ${targets.length}개 전체`
      : `${onlyType} ${targets.length}개`;
    const etaSec = Math.ceil((targets.length * BULK_ORDER_GAP_MS) / 1000);
    if (!confirm(`${scopeLabel}에 각각 보유 수량의 ${orderPercent}% ${side === 'BUY' ? '롱' : '숏'}을 ${touchLabel} 지정가로 넣습니다. 1 ETH면 ${positionFraction.toFixed(4)} ETH. 주문 간격 ${BULK_ORDER_GAP_MS}ms (약 ${etaSec}초). 진행할까요?`)) {
      return;
    }

    const st = await refreshTradingStatus();
    if ((st?.restricted || st?.binanceLocked) && !bulkReduceOnly) {
      const until = st.restrictedUntil ? new Date(st.restrictedUntil).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) + ' KST' : '해제 시각 미확인';
      alert(`정량적 거래 규칙 제한 중입니다 (${until}). 신규/증가 주문은 차단되며 reduceOnly(감축) 주문만 가능합니다.`);
      return;
    }

    setIsAnalysing(true);
    const results: { symbol: string, side: string, quantity: string, price?: string, status: 'success' | 'fail', error?: string }[] = [];

    try {
      let book: Record<string, { bidPrice: string; askPrice: string }> = {};
      let bookLoadedAt = -BULK_BOOK_REFRESH_EVERY;
      for (let i = 0; i < targets.length; i++) {
        const pos = targets[i];
        const symbol = pos.symbol.trim().toUpperCase();
        if (i - bookLoadedAt >= BULK_BOOK_REFRESH_EVERY) {
          try {
            book = await loadBook();
            bookLoadedAt = i;
          } catch (e: any) {
            const msg = e?.message || '호가 조회 실패';
            if (/ban|429|418|-1003|too many/i.test(msg)) {
              for (let j = i; j < targets.length; j++) {
                results.push({ symbol: targets[j].symbol, side, quantity: '?', status: 'fail', error: `중단: ${msg}` });
              }
              break;
            }
            results.push({ symbol, side, quantity: '?', status: 'fail', error: msg });
            await new Promise(r => setTimeout(r, BULK_ORDER_GAP_MS));
            continue;
          }
        }

        const heldQty = Math.abs(parseFloat(pos.positionAmt));
        // reduceOnly면 포지션 반대 방향(롱→SELL, 숏→BUY)으로 감축
        const orderSide: 'BUY' | 'SELL' = bulkReduceOnly
          ? (parseFloat(pos.positionAmt) > 0 ? 'SELL' : 'BUY')
          : side;
        const price = touchPrice(book, symbol, orderSide);
        if (!price) {
          results.push({ symbol, side, quantity: '0', status: 'fail', error: '1호가 없음' });
          continue;
        }
        const fmtQuantity = bulkQuantity(symbol, heldQty * positionFraction, price);
        if (!(parseFloat(fmtQuantity) > 0)) {
          results.push({ symbol, side, quantity: '0', status: 'fail', error: 'Quantity too small' });
          continue;
        }

        try {
          const res = await BinanceService.authorizedOrder('/api/futures/order', {
            symbol,
            side: orderSide,
            type: 'LIMIT',
            quantity: fmtQuantity,
            price,
            ...(bulkReduceOnly ? { reduceOnly: true } : {}),
          });
          const text = await res.text();
          if (!res.ok) {
            let errorMessage = text || `Server error (${res.status})`;
            try {
              const err = JSON.parse(text);
              errorMessage = err.error || err.msg || errorMessage;
              if (err.code === -4164) errorMessage = 'Order value below minimum ($5)';
            } catch {
              /* raw text */
            }
            results.push({ symbol, side, quantity: fmtQuantity, price, status: 'fail', error: errorMessage });
            if (/ban|429|418|-1003|too many/i.test(errorMessage) || isQuantRuleMessage(errorMessage)) {
              for (let j = i + 1; j < targets.length; j++) {
                results.push({ symbol: targets[j].symbol, side, quantity: '?', status: 'fail', error: isQuantRuleMessage(errorMessage) ? '중단: -4400 거래 제한' : '중단: API 제한' });
              }
              if (isQuantRuleMessage(errorMessage)) void refreshTradingStatus();
              break;
            }
          } else {
            const data = JSON.parse(text);
            if (data.orderId) {
              results.push({ symbol, side, quantity: fmtQuantity, price, status: 'success', error: `@ ${price}` });
            } else {
              let errMsg = data.msg || 'Item failed';
              if (data.code === -4164) errMsg = 'Order value below minimum ($5)';
              results.push({ symbol, side, quantity: fmtQuantity, price, status: 'fail', error: errMsg });
            }
          }
        } catch (e: any) {
          results.push({ symbol, side, quantity: fmtQuantity, price, status: 'fail', error: e.message });
        }

        if (i < targets.length - 1) {
          await new Promise(r => setTimeout(r, BULK_ORDER_GAP_MS));
        }
      }
      
      setBulkOrderResults(results);
      try {
        await fetchFuturesData();
      } catch (refreshErr) {
        console.error('Position refresh after bulk order failed:', refreshErr);
      }
    } catch (err: any) {
      console.error("Bulk order process error:", err);
      alert(`Error during bulk order process: ${err.message}`);
    } finally {
      setIsAnalysing(false);
    }
  };

  const runAnalysis = async () => {
    if (isAnalysing) return;
    setIsAnalysing(true);
    try {
      const klines = await BinanceService.getKlines(activeSymbol);
      if (!klines.length) {
        alert("바이낸스에서 캔들 데이터를 가져오지 못했습니다. 네트워크를 확인하거나 잠시 후 다시 시도하세요.");
        return;
      }
      const insight = await getMarketInsights(activeSymbol, klines, aiProvider);
      setInsights(prev => ({ ...prev, [activeSymbol]: insight }));
    } catch (error) {
      console.error(error);
      const msg = error instanceof Error ? error.message : "AI 분석 중 오류가 발생했습니다.";
      alert(msg);
    } finally {
      setIsAnalysing(false);
    }
  };

  const activeStats = stats[activeSymbol];
  const activeInsight = insights[activeSymbol];
  const currentPosition = positions.find(p => p.symbol === activeSymbol);
  const activePriceUpdatedAt = lastPriceUpdatedAt[activeSymbol];

  const totalUPNL = positions.reduce((acc, p) => acc + parseFloat(p.unRealizedProfit), 0);
  const totalExposure = positions.reduce((acc, p) => acc + (Math.abs(parseFloat(p.positionAmt)) * parseFloat(p.markPrice)), 0);
  const positionExposureRows = positions
    .map((p) => {
      const amt = parseFloat(p.positionAmt) || 0;
      const mark = parseFloat(p.markPrice) || 0;
      const sideRaw = String((p as FuturesPosition & { positionSide?: string }).positionSide || '').toUpperCase();
      let usd = amt * mark;
      if (sideRaw === 'SHORT' && usd > 0) usd = -Math.abs(usd);
      else if (sideRaw === 'LONG' && usd < 0) usd = Math.abs(usd);
      const side: 'LONG' | 'SHORT' = usd >= 0 ? 'LONG' : 'SHORT';
      return {
        key: `${p.symbol}:${sideRaw || side}`,
        symbol: p.symbol,
        side,
        qty: side === 'SHORT' && amt > 0 ? -amt : amt,
        usd,
      };
    })
    .filter((row) => Number.isFinite(row.usd) && Math.abs(row.usd) >= 0.5)
    .sort((a, b) => Math.abs(b.usd) - Math.abs(a.usd));
  const longExposureRows = positionExposureRows.filter((row) => row.side === 'LONG');
  const shortExposureRows = positionExposureRows.filter((row) => row.side === 'SHORT');
  const longExposure = longExposureRows.reduce((acc, row) => acc + row.usd, 0);
  const shortExposure = shortExposureRows.reduce((acc, row) => acc + row.usd, 0);
  const netExposure = longExposure + shortExposure;
  // Exposed = 시나리오 기준 노출. 스테이블·ETF·금을 빼고, 코인 시가 + Jupiter 코인 + 코인 선물 마크.
  const totalValuationPlusWallet = scenarioView.baseExposure;
  const exposedBinanceRows = [
    ...walletCollateralRows
      .filter((row) => !row.stable && !GOLD_TOKEN_BASES.has(row.asset) && !ETF_FALLBACK_BASES.has(row.asset) && Math.abs(row.usdt) >= 1)
      .map((row) => ({ key: `fut-${row.asset}`, name: row.asset, usd: row.usdt })),
    ...scenarioCollateral.extraByWallet
      .filter((row) => row.name !== 'Jupiter' && Math.abs(row.volatile) >= 1)
      .map((row) => ({ key: `ex-${row.name}`, name: row.name, usd: row.volatile })),
  ];
  const exposedJupiterRows: Array<{ key: string; name: string; usd: number }> = [];
  if (jupiterPortfolio?.groups?.length) {
    const jupStable = new Set(['USDT', 'USDC', 'BUSD', 'FDUSD', 'BFUSD', 'TUSD', 'USD1', 'DAI', 'USDP']);
    for (const group of jupiterPortfolio.groups) {
      for (const row of group.rows) {
        const sym = String(row.symbol || '').toUpperCase();
        if (!sym || row.side === 'borrow' || jupStable.has(sym) || GOLD_TOKEN_BASES.has(sym) || ETF_FALLBACK_BASES.has(sym)) continue;
        if (Math.abs(row.usd) < 1) continue;
        exposedJupiterRows.push({ key: `${group.id}:${row.side}:${sym}`, name: sym, usd: row.usd });
      }
    }
  }
  const exposedCoinRows = positionExposureRows.filter((row) => !isEtfLikePosition(row.symbol, tradfiSymbols));
  const headerQuoteSymbols = useMemo(() => {
    return positions
      .map((p) => ({
        symbol: p.symbol,
        usd: Math.abs(parseFloat(p.positionAmt) || 0) * (parseFloat(p.markPrice) || 0),
        mark: parseFloat(p.markPrice) || 0,
      }))
      .filter((row) => Number.isFinite(row.usd) && row.usd >= 300)
      .sort((a, b) => b.usd - a.usd);
  }, [positions]);

  useEffect(() => {
    const el = aiChatListRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [aiChatMessages, aiChatBusy]);

  const sendAiChatMessage = async () => {
    const text = aiChatInput.trim();
    if (!text || aiChatBusy) return;
    const nextMessages: AiChatMessage[] = [...aiChatMessages, { role: 'user', content: text }];
    setAiChatMessages(nextMessages);
    setAiChatInput('');
    setAiChatBusy(true);
    try {
      const context = [
        `심볼: ${activeSymbol}`,
        `가격: ${activeStats?.price ?? 'n/a'}`,
        `포지션수: ${positions.length}`,
        `Notional: ${Math.round(totalExposure)}`,
        `uPNL: ${Math.round(totalUPNL)}`,
        `Wallet: ${accountBalance}`,
        `Margin: ${accountInfo?.totalMarginBalance ?? 'n/a'}`,
        activeInsight ? `최근 센티먼트: ${activeInsight.sentiment}` : '',
        activeInsight?.summary ? `요약: ${activeInsight.summary}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const reply = await sendAiChat(nextMessages, {
        provider: aiProvider,
        symbol: activeSymbol,
        context,
      });
      setAiChatMessages(prev => [...prev, { role: 'assistant', content: reply }]);
    } catch (e: any) {
      setAiChatMessages(prev => [
        ...prev,
        { role: 'assistant', content: `오류: ${e?.message || '채팅 실패'}` },
      ]);
    } finally {
      setAiChatBusy(false);
    }
  };

  const handleSendTelegramSummary = async () => {
    if (sendingTelegram) return;

    const formatSigned = (value: number, digits = 2) => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;
    const topPositions = [...positions]
      .sort((a, b) => Math.abs(parseFloat(b.positionAmt) * parseFloat(b.markPrice)) - Math.abs(parseFloat(a.positionAmt) * parseFloat(a.markPrice)))
      .slice(0, 8)
      .map(pos => {
        const amount = parseFloat(pos.positionAmt);
        const notional = Math.abs(amount * parseFloat(pos.markPrice));
        const side = amount >= 0 ? 'LONG' : 'SHORT';
        return `- ${pos.symbol} ${side} ${pos.leverage}x | ${Math.round(notional).toLocaleString()} USDT | uPNL ${formatSigned(parseFloat(pos.unRealizedProfit))}`;
      });

    const message = [
      `[Binance Futures Summary]`,
      `Time: ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} KST`,
      ``,
      `Wallet Balance: ${Number(accountBalance || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT`,
      `Margin Balance: ${Number(accountInfo?.totalMarginBalance || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT`,
      `Total uPNL: ${formatSigned(totalUPNL)} USDT`,
      `Exposure: ${Math.round(totalExposure).toLocaleString()} USDT`,
      `Net Exposure: ${formatSigned(netExposure, 0)} USDT`,
      `Open Positions: ${positions.length}`,
      `Open Orders: ${openOrders.length}`,
      ``,
      `${historyDays}D Realized PNL: ${formatSigned(aggregatedIncome.realizedPnl)} USDT`,
      `${historyDays}D Funding: ${formatSigned(aggregatedIncome.fundingFees)} USDT`,
      `${historyDays}D Net Income: ${formatSigned(aggregatedIncome.netIncome)} USDT`,
      ``,
      `Top Positions`,
      topPositions.length ? topPositions.join('\n') : '- No active positions',
    ].join('\n');

    setSendingTelegram(true);
    try {
      await BinanceService.sendTelegramMessage(message);
      addLog('TELEGRAM SENT: portfolio summary');
      alert('텔레그램으로 현재 요약을 전송했습니다.');
    } catch (e: any) {
      addLog(`TELEGRAM FAILED: ${e.message}`);
      alert(e.message || '텔레그램 전송에 실패했습니다.');
    } finally {
      setSendingTelegram(false);
    }
  };

  const positionAllocationData = useMemo(() => {
    const rawAllocations = positions
      .map(p => {
        const amount = Math.abs(parseFloat(p.positionAmt));
        const markPrice = parseFloat(p.markPrice);
        const value = amount * markPrice;
        return {
          symbol: p.symbol,
          name: p.symbol.replace('USDT', ''),
          value,
          pnl: parseFloat(p.unRealizedProfit)
        };
      })
      .filter(p => Number.isFinite(p.value) && p.value > 0)
      .sort((a, b) => b.value - a.value);

    const threshold = Math.max(100, totalExposure * 0.01);
    const major = rawAllocations.filter(p => p.value >= threshold);
    const minor = rawAllocations.filter(p => p.value < threshold);
    const groupedAllocations = [...major];

    if (minor.length > 0) {
      groupedAllocations.push({
        symbol: 'OTHERS',
        name: 'Others',
        value: minor.reduce((sum, p) => sum + p.value, 0),
        pnl: minor.reduce((sum, p) => sum + (Number.isFinite(p.pnl) ? p.pnl : 0), 0)
      });
    }

    return groupedAllocations
      .filter(p => Number.isFinite(p.value) && p.value > 0)
      .sort((a, b) => b.value - a.value)
      .map((p, index) => ({
        ...p,
        color: PORTFOLIO_COLORS[index % PORTFOLIO_COLORS.length]
      }));
  }, [positions, totalExposure]);
  const allocationTotal = positionAllocationData.reduce((sum, p) => sum + p.value, 0);
  const topConstituents = useMemo(() => {
    const colorBySymbol = new Map(positionAllocationData.map((p) => [p.symbol, p.color]));
    return positions
      .map((p) => {
        const amount = Math.abs(parseFloat(p.positionAmt));
        const markPrice = parseFloat(p.markPrice);
        const value = amount * markPrice;
        return {
          symbol: p.symbol,
          name: p.symbol.replace('USDT', ''),
          value,
          pnl: parseFloat(p.unRealizedProfit),
        };
      })
      .filter((p) => Number.isFinite(p.value) && p.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 20)
      .map((p, index) => ({
        ...p,
        color: colorBySymbol.get(p.symbol) || PORTFOLIO_COLORS[index % PORTFOLIO_COLORS.length],
      }));
  }, [positions, positionAllocationData]);

  useEffect(() => {
    const symbol = constituentSymbol;
    if (!symbol) return;
    const fetchedAt = constituentTradesAtRef.current[symbol] || 0;
    if (fetchedAt > 0 && Date.now() - fetchedAt < 120_000) return;
    let cancelled = false;
    setConstituentTradesLoading(true);
    setConstituentTradesError(null);
    const endTime = Date.now();
    const startTime = endTime - CONSTITUENT_FILL_WEEK_MS;
    (async () => {
      const all: FuturesTrade[] = [];
      const seen = new Set<number>();
      let fromId: number | undefined;
      for (let page = 0; page < 8; page++) {
        const batch = await BinanceService.getFuturesTrades(symbol, {
          startTime,
          endTime,
          fromId,
          limit: 1000,
        });
        if (!batch?.length) break;
        let maxId = 0;
        for (const row of batch) {
          const id = Number(row.id) || 0;
          if (id > maxId) maxId = id;
          const t = Number(row.time) || 0;
          if (t < startTime || t > endTime) continue;
          if (seen.has(id)) continue;
          seen.add(id);
          all.push(row);
        }
        if (batch.length < 1000 || !maxId) break;
        fromId = maxId + 1;
      }
      return all.sort((a, b) => (b.time || 0) - (a.time || 0));
    })()
      .then((sorted) => {
        if (cancelled) return;
        constituentTradesAtRef.current[symbol] = Date.now();
        setConstituentTrades((prev) => ({ ...prev, [symbol]: sorted }));
      })
      .catch((e: any) => {
        if (cancelled) return;
        setConstituentTradesError(e?.message || '체결 조회 실패');
      })
      .finally(() => {
        if (!cancelled) setConstituentTradesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [constituentSymbol]);

  useEffect(() => {
    constituentKlinesRef.current = constituentKlines;
  }, [constituentKlines]);

  useEffect(() => {
    const symbol = constituentSymbol;
    if (!symbol) return;
    const range = constituentChartRangeById(constituentChartRange);
    const key = constituentChartKey(symbol, range);
    const fetchedAt = constituentKlinesAtRef.current[key] || 0;
    const freshFor = range.kind === 'agg' ? 15_000 : range.kind === 'candle' ? 60_000 : Number.POSITIVE_INFINITY;
    if ((constituentKlinesRef.current[key] || []).length > 0 && Date.now() - fetchedAt < freshFor) return;
    let cancelled = false;
    setConstituentKlinesLoading(true);
    const load = range.kind === 'agg'
      ? BinanceService.getAggPricePoints(symbol, {
          startTime: range.ms > 0 ? Date.now() - range.ms : undefined,
          endTime: range.ms > 0 ? Date.now() : undefined,
          bucketMs: range.bucketMs,
          maxPages: range.maxPages,
          limit: range.limit,
        })
      : BinanceService.getKlines(symbol, range.interval, range.limit).then((rows: any[]) =>
          range.kind === 'candle'
            ? klineRowsToPoints(rows, range.id === '10min' ? 10 * 60 * 1000 : 0)
            : (Array.isArray(rows) ? rows : [])
                .map((k) => ({ t: Number(k[0]), price: parseFloat(k[4]) }))
                .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.price) && p.price > 0)
        );
    load
      .then((points) => {
        if (cancelled) return;
        if (points.length > 0) {
          constituentKlinesAtRef.current[key] = Date.now();
          setConstituentKlines((prev) => ({ ...prev, [key]: points }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setConstituentKlinesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [constituentSymbol, constituentChartRange]);

  const constituentDetail = useMemo(() => {
    if (!constituentSymbol) return null;
    const pos = positions.find((p) => p.symbol === constituentSymbol);
    const amt = pos ? parseFloat(pos.positionAmt) : 0;
    const entry = pos ? parseFloat(pos.entryPrice) : NaN;
    const mark = pos ? parseFloat(pos.markPrice) : NaN;
    const upnl = pos ? parseFloat(pos.unRealizedProfit) : NaN;
    const breakEven = pos ? parseFloat(pos.breakEvenPrice || '') : NaN;
    const liq = pos ? parseFloat(pos.liquidationPrice) : NaN;
    const closeOrders = pos
      ? openOrders.filter((order) => {
          if (order.symbol !== pos.symbol) return false;
          const stopPx = parseFloat((order as { stopPrice?: string }).stopPrice || '');
          const px = parseFloat(order.price);
          const shown = Number.isFinite(px) && px > 0 ? px : stopPx;
          if (!Number.isFinite(shown) || shown <= 0) return false;
          return (amt > 0 && order.side === 'SELL') || (amt < 0 && order.side === 'BUY');
        })
      : [];
    const since24h = Date.now() - 24 * 60 * 60 * 1000;
    const tradesForSymbol = (constituentTrades[constituentSymbol] || []).filter((row) => (row.time || 0) >= since24h);
    const incomeFallback = tradesForSymbol.length
      ? []
      : incomeHistory
          .filter((row) => row.symbol === constituentSymbol && row.incomeType === 'REALIZED_PNL' && row.time >= since24h)
          .sort((a, b) => b.time - a.time);
    return {
      pos,
      amt,
      entry,
      mark,
      upnl,
      notional: Math.abs(amt) * (Number.isFinite(mark) ? mark : 0),
      breakEven: Number.isFinite(breakEven) && breakEven > 0 ? breakEven : null,
      liq: Number.isFinite(liq) && liq > 0 ? liq : null,
      liqEst: accountInfo && pos ? estimateCrossLiq(accountInfo, pos.symbol).price : null,
      closeOrders,
      tradesForSymbol,
      incomeFallback,
    };
  }, [constituentSymbol, positions, openOrders, constituentTrades, incomeHistory, accountInfo]);

  const constituentChart = useMemo(() => {
    if (!constituentSymbol) return null;
    const range = constituentChartRangeById(constituentChartRange);
    const cutoff = range.ms > 0 ? Date.now() - range.ms : 0;
    const points = (constituentKlines[constituentChartKey(constituentSymbol, range)] || []).filter((point) => cutoff <= 0 || point.t >= cutoff);
    const grouped = new Map<string, { side: string; price: number; qty: number }>();
    openOrders.forEach((order) => {
      if (order.symbol !== constituentSymbol) return;
      const px = parseFloat(order.price);
      const stopPx = parseFloat((order as { stopPrice?: string }).stopPrice || '');
      const price = Number.isFinite(px) && px > 0 ? px : stopPx;
      if (!Number.isFinite(price) || price <= 0) return;
      const orig = parseFloat(order.origQty);
      const done = parseFloat(order.executedQty || '0');
      const qty = Math.max(0, (Number.isFinite(orig) ? orig : 0) - (Number.isFinite(done) ? done : 0));
      const side = order.side === 'BUY' ? 'BUY' : 'SELL';
      const key = side + ':' + String(price);
      const prev = grouped.get(key);
      if (prev) prev.qty += qty;
      else grouped.set(key, { side, price, qty });
    });
    const orders = Array.from(grouped.values()).sort((a, b) => a.price - b.price);
    const weekAgo = Date.now() - CONSTITUENT_FILL_WEEK_MS;
    const windowStart = points.length > 0 ? Math.max(points[0].t, weekAgo) : weekAgo;
    const windowEnd = points.length > 0 ? points[points.length - 1].t : Date.now();
    const fills = (constituentTrades[constituentSymbol] || [])
      .map((row) => {
        const t = Number(row.time) || 0;
        const price = parseFloat(row.price);
        const qty = parseFloat(row.qty);
        if (t < windowStart || t > windowEnd) return null;
        if (!Number.isFinite(price) || price <= 0) return null;
        return { t, price, qty: Number.isFinite(qty) ? qty : 0, side: constituentFillSide(row) };
      })
      .filter((row): row is { t: number; price: number; qty: number; side: 'LONG' | 'SHORT' } => row != null)
      .sort((a, b) => a.t - b.t)
      .slice(-1000);
    const ys = points
      .reduce<number[]>((acc, point) => {
        acc.push(point.low != null ? point.low : point.price, point.high != null ? point.high : point.price);
        return acc;
      }, [])
      .concat(showConstituentFills ? fills.map((row) => row.price) : []);
    if (showConstituentOrders) ys.push(...orders.map((order) => order.price));
    let domain: [number, number] | undefined;
    if (ys.length > 0) {
      const lo = Math.min.apply(null, ys);
      const hi = Math.max.apply(null, ys);
      const pad = hi > lo ? (hi - lo) * 0.08 : hi * 0.02;
      domain = [lo - pad, hi + pad];
    }
    const xDomain: [number, number] | undefined = points.length
      ? [points[0].t, Math.max(points[points.length - 1].t, points[0].t + 1)]
      : undefined;
    return { points, orders, fills, domain, xDomain };
  }, [constituentSymbol, constituentKlines, constituentChartRange, openOrders, constituentTrades, showConstituentOrders, showConstituentFills]);

  const openOrderTotals = useMemo(() => {
    return openOrders.reduce(
      (acc, order) => {
        const price = parseFloat(order.price);
        const originalQty = parseFloat(order.origQty);
        const executedQty = parseFloat(order.executedQty || '0');
        const remainingQty = Math.max(0, originalQty - executedQty);
        const notional = (Number.isFinite(price) ? price : 0) * remainingQty;

        acc.totalNotional += notional;
        acc.totalQty += remainingQty;
        if (order.side === 'BUY') acc.buyNotional += notional;
        if (order.side === 'SELL') acc.sellNotional += notional;
        return acc;
      },
      { totalNotional: 0, buyNotional: 0, sellNotional: 0, totalQty: 0 }
    );
  }, [openOrders]);
  const selectedOpenOrder = openOrders.find(order => `${order.symbol}-${order.orderId}` === selectedOpenOrderKey);

  const activeFunding = fundingRates[activeSymbol];

  return (
    <div className="flex min-h-screen text-ink-300 overflow-hidden font-sans selection:bg-accent/25">
      {/* Left rail */}
      <aside className="w-[240px] xl:w-[272px] shrink-0 border-r border-white/[0.06] bg-ink-950/70 flex flex-col z-50">
        <div className="px-5 py-5 flex items-center gap-3 border-b border-white/[0.06]">
          <div className="w-9 h-9 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center">
            <Activity className="text-accent" size={18} />
          </div>
          <div className="min-w-0">
            <div className="font-semibold tracking-tight text-white text-sm">Binance Lite</div>
            <form action="/api/logout" method="POST">
              <button type="submit" className="text-[10px] text-ink-400 hover:text-white">로그아웃</button>
            </form>
          </div>
        </div>

        <nav className="flex-1 p-4 space-y-5 overflow-y-auto custom-scrollbar">
          <div>
            <div className="metric-label mb-3 flex items-center justify-between px-1">
              <span>Market</span>
              {wsConnected[activeSymbol] ? (
                <span className="flex items-center gap-1.5 text-[9px] font-semibold text-ok normal-case tracking-normal">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-ok opacity-60" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-ok" />
                  </span>
                  LIVE
                </span>
              ) : (
                <span className="text-[9px] text-ink-400 normal-case tracking-normal">connecting…</span>
              )}
            </div>

            <div className={`panel-soft p-4 ${wsConnected[activeSymbol] ? 'border-accent/20' : ''}`}>
              <div className="flex justify-between items-start mb-3">
                <div>
                  <div className="text-[10px] text-ink-400 font-medium mb-0.5">{activeSymbol}</div>
                  <div
                    className={`text-2xl font-mono tracking-tight tabular-nums transition-colors duration-300 ${
                      priceFlash[activeSymbol] === 'up'
                        ? 'text-ok'
                        : priceFlash[activeSymbol] === 'down'
                        ? 'text-danger'
                        : 'text-white'
                    }`}
                  >
                    ${parseFloat(activeStats?.price || '0').toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </div>
                  <div className="mt-1 text-[10px] text-ink-400">{formatSeoulTime(activePriceUpdatedAt)} KST</div>
                </div>
                <div className={`text-xs font-semibold px-2 py-0.5 rounded-md ${parseFloat(activeStats?.change24h || '0') >= 0 ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
                  {formatPct(activeStats?.change24h)}
                </div>
              </div>

              <div className="h-14 opacity-90">
                {activeStats?.history && activeStats.history.length > 1 && (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={activeStats.history.map((h, i) => ({ val: h, i }))}>
                      <YAxis hide domain={['auto', 'auto']} />
                      <Line
                        type="monotone"
                        dataKey="val"
                        stroke={parseFloat(activeStats?.change24h || '0') >= 0 ? '#7fd99a' : '#f07178'}
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] font-mono">
                <div className="p-2 rounded-lg bg-ink-950/50 border border-white/[0.04]">
                  <span className="text-ink-400 block mb-0.5 text-[9px]">24H HIGH</span>
                  <span className="text-white">${parseFloat(activeStats?.high24h || '0').toLocaleString()}</span>
                </div>
                <div className="p-2 rounded-lg bg-ink-950/50 border border-white/[0.04]">
                  <span className="text-ink-400 block mb-0.5 text-[9px]">24H LOW</span>
                  <span className="text-white">${parseFloat(activeStats?.low24h || '0').toLocaleString()}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-white/[0.06] pt-4">
            <div className="metric-label mb-3 flex items-center justify-between px-1">
              <span className="flex items-center gap-1.5"><Zap size={11} className="text-warn" /> Bulk</span>
              <span className="text-accent normal-case tracking-normal">{orderPercent}%</span>
            </div>
            <input
              type="range"
              min="0.05"
              max="1.0"
              step="0.05"
              value={orderPercent}
              onChange={(e) => setOrderPercent(parseFloat(e.target.value))}
              className="w-full h-1.5 bg-ink-700 rounded-full appearance-none cursor-pointer accent-[var(--color-accent)] mb-3"
            />
            {(tradingStatus?.restricted || tradingStatus?.binanceLocked) && (
              <div className="mb-2 rounded-lg border border-danger/30 bg-danger/10 p-2 text-[10px] leading-snug text-danger">
                거래 제한(-4400): reduceOnly만 허용
                {tradingStatus.restrictedUntil ? ` · ~${new Date(tradingStatus.restrictedUntil).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' })} KST` : ''}
              </div>
            )}
            <label className="mb-2 flex items-start gap-2 text-[10px] leading-snug text-ink-300 cursor-pointer">
              <input
                type="checkbox"
                checked={bulkReduceOnly}
                onChange={(e) => setBulkReduceOnly(e.target.checked)}
                className="mt-0.5 accent-[var(--color-accent)]"
              />
              <span>reduceOnly 감축. 체크 시 방향이 반대로 바뀌어(롱→매도1호가 SELL, 숏→매수1호가 BUY) 포지션을 줄입니다. 제한 중에도 가능.</span>
            </label>
            <label className="mb-2 flex items-start gap-2 text-[10px] leading-snug text-ink-300 cursor-pointer">
              <input
                type="checkbox"
                checked={bulkAllPositions}
                onChange={(e) => setBulkAllPositions(e.target.checked)}
                className="mt-0.5 accent-[var(--color-accent)]"
              />
              <span>전체 포지션. 체크 후 롱을 누르면 롱·숏 보유 종목 모두에 롱(매수1호가)이 들어갑니다.</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => handleBulkOrder('BUY', 'LONG')}
                disabled={isAnalysing}
                className="flex flex-col items-center gap-1 p-2.5 rounded-xl bg-ok/10 hover:bg-ok/15 border border-ok/25 transition-all disabled:opacity-50"
              >
                <TrendingUp size={15} className="text-ok" />
                <span className="text-[9px] font-semibold text-ok">LONG +{orderPercent}%</span>
              </button>
              <button
                onClick={() => handleBulkOrder('SELL', 'SHORT')}
                disabled={isAnalysing}
                className="flex flex-col items-center gap-1 p-2.5 rounded-xl bg-danger/10 hover:bg-danger/15 border border-danger/25 transition-all disabled:opacity-50"
              >
                <TrendingDown size={15} className="text-danger" />
                <span className="text-[9px] font-semibold text-danger">SHORT +{orderPercent}%</span>
              </button>
            </div>
            <p className="mt-2 text-[9px] text-ink-400 leading-snug">보유 수량의 {orderPercent}%. 1 ETH면 {(orderPercent / 100).toFixed(4)} ETH. 매수1·매도1 지정가, 주문 사이 {BULK_ORDER_GAP_MS}ms.</p>
          </div>

          <div>
            <div className="metric-label mb-3 flex justify-between items-center px-1">
              <span>Positions ({positions.length})</span>
              {positions.length > 5 && (
                <button onClick={() => setExpandedPosition(!expandedPosition)} className="text-accent hover:underline normal-case tracking-normal text-[10px]">
                  {expandedPosition ? '접기' : '더보기'}
                </button>
              )}
            </div>
            <div className="space-y-1.5 overflow-y-auto custom-scrollbar" style={{ maxHeight: expandedPosition ? 420 : 260 }}>
              {[...positions]
                .sort((a, b) => Math.abs(parseFloat(b.positionAmt) * parseFloat(b.markPrice)) - Math.abs(parseFloat(a.positionAmt) * parseFloat(a.markPrice)))
                .slice(0, expandedPosition ? positions.length : 5)
                .map((pos) => (
                  <button
                    key={pos.symbol}
                    type="button"
                    onClick={() => setActiveSymbol(pos.symbol)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors ${
                      pos.symbol === activeSymbol ? 'border-accent/40 bg-accent-dim' : 'border-white/[0.04] bg-ink-900/40 hover:border-white/10'
                    }`}
                  >
                    <div className="flex justify-between text-xs mb-0.5 gap-2">
                      <span className="font-semibold text-white truncate">{pos.symbol}</span>
                      <span className={`shrink-0 font-mono ${parseFloat(pos.unRealizedProfit) >= 0 ? 'text-ok' : 'text-danger'}`}>
                        {parseFloat(pos.unRealizedProfit) >= 0 ? '+' : ''}{formatUsdCompact(pos.unRealizedProfit)}
                      </span>
                    </div>
                    <div className="text-[10px] text-ink-400 flex justify-between font-mono gap-2">
                      <span>{pos.leverage}x · {pos.marginType}</span>
                      <span className={parseFloat(pos.positionAmt) >= 0 ? 'text-ok/80' : 'text-danger/80'}>
                        {parseFloat(pos.positionAmt) >= 0 ? '+' : ''}{formatQty(pos.positionAmt)}
                      </span>
                    </div>
                  </button>
                ))}
              {positions.length === 0 && (
                <div className="px-2 py-3 text-xs text-ink-400 leading-relaxed">
                  {error || isRateLimitError(dismissedError)
                    ? '일시적으로 포지션을 불러오지 못했습니다. 제한이 끝나면 Sync 하세요.'
                    : '열린 포지션이 없습니다'}
                </div>
              )}
            </div>
          </div>
        </nav>
      </aside>

      <main className="flex-1 flex flex-col overflow-hidden min-w-0">
        <header className="border-b border-white/[0.06] bg-ink-950/40 backdrop-blur-md sticky top-0 z-40">
          <div className="min-h-[56px] flex items-center gap-3 px-4 lg:px-6 py-1">
            <div className="hidden xl:flex items-center gap-2 shrink-0">
              <span className="text-ink-400 font-mono text-[11px]">/{activeSymbol}</span>
            </div>

            <div className="flex-1 flex justify-start gap-1 overflow-x-auto custom-scrollbar min-w-0">
              {(headerQuoteSymbols.length
                ? headerQuoteSymbols
                : SYMBOLS.map((symbol) => ({ symbol, usd: 0, mark: 0 }))
              ).map((quote) => {
                const symbol = quote.symbol;
                const ch = parseFloat(stats[symbol]?.change24h || '0');
                const tickerPrice = formatTickerPrice(stats[symbol]?.price);
                return (
                  <button
                    key={symbol}
                    onClick={() => setActiveSymbol(symbol)}
                    title={`${symbol} 포지션 $${formatUsdCompact(quote.usd)}`}
                    className={`flex items-center gap-2 px-2 py-1 rounded-lg border transition-all shrink-0 ${
                      activeSymbol === symbol ? 'bg-accent-dim border-accent/35' : 'border-transparent opacity-80 hover:opacity-100'
                    }`}
                  >
                    <div className="flex flex-col min-w-[72px] items-start leading-tight">
                      <span className="text-[10px] font-semibold text-white">{symbol.replace(/USDT|USDC/g, '')}</span>
                      <span className={`text-[10px] font-mono tabular-nums ${ch >= 0 ? 'text-ok' : 'text-danger'}`}>
                        {tickerPrice ? `$${tickerPrice}` : '…'}
                        <span className="ml-1 opacity-80">
                          {stats[symbol]?.change24h != null ? formatPct(stats[symbol].change24h) : ''}
                        </span>
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex gap-1.5 items-center shrink-0">
              <button
                onClick={refreshAll}
                disabled={isAnalysing}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.08] bg-ink-850 hover:bg-ink-800 text-ink-300 text-[11px] font-medium disabled:opacity-50"
              >
                <ArrowRightLeft size={13} className={isAnalysing ? 'animate-spin' : ''} />
                <span className="hidden sm:inline">Sync</span>
              </button>
              <button
                onClick={handleSendTelegramSummary}
                disabled={sendingTelegram}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.08] bg-ink-850 hover:bg-ink-800 text-ink-300 text-[11px] font-medium disabled:opacity-50"
                title="텔레그램 요약"
              >
                <Bell size={13} className={sendingTelegram ? 'animate-pulse text-accent' : 'text-accent'} />
              </button>
              <div className="hidden md:flex items-center gap-0.5 bg-ink-950 border border-white/[0.06] rounded-lg p-0.5">
                {AI_PROVIDERS.map(provider => (
                  <button
                    key={provider.id}
                    onClick={() => setAiProvider(provider.id)}
                    disabled={isAnalysing}
                    className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-all disabled:opacity-50 ${
                      aiProvider === provider.id ? 'bg-accent text-ink-950' : 'text-ink-400 hover:text-white'
                    }`}
                  >
                    {provider.label}
                  </button>
                ))}
              </div>
              <button
                onClick={runAnalysis}
                disabled={isAnalysing}
                className="px-2.5 py-1.5 rounded-lg bg-accent hover:brightness-110 text-ink-950 text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                {isAnalysing ? <RefreshCw size={12} className="animate-spin" /> : <Zap size={12} />}
                AI
              </button>
            </div>
          </div>

          <div className="kpi-row px-4 lg:px-6 pb-3 flex flex-wrap lg:flex-nowrap items-stretch overflow-visible">
            <div
              ref={cashChipRef}
              className={`kpi-chip relative cursor-pointer select-none ${cashOpen ? 'border-accent/40' : ''}`}
              onClick={() => setCashOpen((open) => !open)}
              title={cashOpen ? '클릭하면 닫기' : 'Binance 지갑 + Jupiter'}
            >
              <span className="metric-label">현잔고</span>
              <KpiDualMoney usd={scenarioView.balance0} rate={usdKrwRate} valueClassName="text-accent" />
              <div
                className={`absolute left-0 top-full z-[60] mt-1.5 w-[240px] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  cashOpen ? 'block pointer-events-auto' : 'hidden pointer-events-none'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">현잔고</span>
                  <button
                    type="button"
                    className="text-[10px] text-ink-500 hover:text-white"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCashOpen(false);
                    }}
                  >
                    닫기
                  </button>
                </div>
                <div className="space-y-1 text-[11px] font-mono">
                  <div className="flex justify-between gap-2">
                    <span className="text-ink-400">Binance</span>
                    <span className="text-white tabular-nums">${formatUsdCompact(allWalletsOverview?.totalUsdt ?? 0)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-ink-400">Jupiter</span>
                    <span className="text-white tabular-nums">${formatUsdCompact(jupiterPortfolio?.totalUsd ?? 0)}</span>
                  </div>
                  <div className="flex justify-between gap-2 border-t border-white/[0.06] pt-1">
                    <span className="text-ink-300">합계</span>
                    <span className="text-accent tabular-nums">${formatUsdCompact(scenarioView.balance0)}</span>
                  </div>
                </div>
              </div>
            </div>
            <div
              ref={exposedChipRef}
              className={`kpi-chip relative cursor-pointer select-none ${exposedOpen ? 'border-accent/40' : ''}`}
              onClick={() => setExposedOpen((open) => !open)}
              title={exposedOpen ? '클릭하면 닫기' : '클릭하면 전체노출 내역'}
            >
              <span className="metric-label">Exposed</span>
              <KpiDualMoney
                usd={Math.abs(totalValuationPlusWallet)}
                rate={usdKrwRate}
                valueClassName={totalValuationPlusWallet < -0.5 ? 'text-danger' : totalValuationPlusWallet > 0.5 ? 'text-ok' : 'text-white'}
              />
              <div
                className={`absolute left-0 top-full z-[60] mt-1.5 w-[min(380px,calc(100vw-2rem))] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  exposedOpen ? 'block pointer-events-auto' : 'hidden pointer-events-none'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                    전체노출
                  </span>
                  {exposedOpen && (
                    <button
                      type="button"
                      className="text-[10px] text-ink-500 hover:text-white"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExposedOpen(false);
                      }}
                    >
                      닫기
                    </button>
                  )}
                </div>
                <div className="space-y-1.5 max-h-[min(420px,55vh)] overflow-y-auto custom-scrollbar overscroll-contain">
                  <div className="rounded-lg border border-white/[0.05] overflow-hidden">
                    <button
                      type="button"
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-mono hover:bg-white/[0.03]"
                      onClick={() => setExpandedExposedSection((cur) => (cur === 'position' ? null : 'position'))}
                    >
                      <span className="text-ink-300">코인 포지션</span>
                      <span className={`tabular-nums ${scenarioView.coinPosition < 0 ? 'text-danger' : 'text-accent'}`}>{formatSignedUsd(scenarioView.coinPosition)}</span>
                    </button>
                    {expandedExposedSection === 'position' && (
                      <ul className="px-2 pb-1.5 space-y-0.5 border-t border-white/[0.04]">
                        {exposedCoinRows.slice(0, 40).map((row) => (
                          <li key={row.key} className="flex justify-between gap-2 text-[10px] font-mono py-0.5">
                            <span className="text-ink-400">{row.symbol} {row.side === 'SHORT' ? '숏' : '롱'}</span>
                            <span className={`tabular-nums ${row.usd < 0 ? 'text-danger' : 'text-white'}`}>{formatSignedUsd(row.usd)}</span>
                          </li>
                        ))}
                        {exposedCoinRows.length === 0 && (
                          <li className="text-[10px] text-ink-600 py-1">코인 포지션 없음</li>
                        )}
                      </ul>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.05] overflow-hidden">
                    <button
                      type="button"
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-mono hover:bg-white/[0.03]"
                      onClick={() => setExpandedExposedSection((cur) => (cur === 'wallets' ? null : 'wallets'))}
                    >
                      <span className="text-ink-300">바이낸스 코인</span>
                      <span className={`tabular-nums ${scenarioView.binanceCoin < 0 ? 'text-danger' : 'text-accent'}`}>{formatSignedUsd(scenarioView.binanceCoin)}</span>
                    </button>
                    {expandedExposedSection === 'wallets' && (
                      <ul className="px-2 pb-1.5 space-y-0.5 border-t border-white/[0.04]">
                        {exposedBinanceRows.map((row) => (
                          <li key={row.key} className="flex justify-between gap-2 text-[10px] font-mono py-0.5">
                            <span className="text-ink-400 truncate">{row.name}</span>
                            <span className={`tabular-nums ${row.usd < 0 ? 'text-danger' : 'text-white'}`}>{formatSignedUsd(row.usd)}</span>
                          </li>
                        ))}
                        {exposedBinanceRows.length === 0 && (
                          <li className="text-[10px] text-ink-600 py-1">코인 잔고 없음</li>
                        )}
                      </ul>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.05] overflow-hidden">
                    <button
                      type="button"
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-mono hover:bg-white/[0.03]"
                      onClick={() => setExpandedExposedSection((cur) => (cur === 'jupiter' ? null : 'jupiter'))}
                    >
                      <span className="text-ink-300">Jupiter 코인</span>
                      <span className={`tabular-nums ${scenarioView.jupiterCoin < 0 ? 'text-danger' : 'text-accent'}`}>{formatSignedUsd(scenarioView.jupiterCoin)}</span>
                    </button>
                    {expandedExposedSection === 'jupiter' && (
                      <ul className="px-2 pb-1.5 space-y-0.5 border-t border-white/[0.04]">
                        {exposedJupiterRows.map((row) => (
                          <li key={row.key} className="flex justify-between gap-2 text-[10px] font-mono py-0.5">
                            <span className="text-ink-400">{row.name}</span>
                            <span className={`tabular-nums ${row.usd < 0 ? 'text-danger' : 'text-white'}`}>{formatSignedUsd(row.usd)}</span>
                          </li>
                        ))}
                        {!jupiterPortfolio && (
                          <li className="text-[10px] text-ink-600 py-1">불러오는 중…</li>
                        )}
                        {jupiterPortfolio && exposedJupiterRows.length === 0 && (
                          <li className="text-[10px] text-ink-600 py-1">코인 없음</li>
                        )}
                      </ul>
                    )}
                  </div>
                </div>
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.06] flex justify-between text-[10px] font-mono text-ink-400">
                  <span>합계</span>
                  <span className="text-white tabular-nums">{formatSignedUsd(totalValuationPlusWallet)}</span>
                </div>
                <p className="mt-1 text-[9px] text-ink-600 leading-snug">
                  시나리오 기준 노출과 같음. 스테이블·ETF·주식·금은 빠지고, 미실현은 포지션 마크에 포함.
                </p>
              </div>
            </div>
            <div className="kpi-chip">
              <span className="metric-label">uPNL</span>
              <KpiDualMoney
                usd={totalUPNL}
                rate={usdKrwRate}
                signed
                valueClassName={totalUPNL >= 0 ? 'text-ok' : 'text-danger'}
              />
            </div>
            <div
              ref={allWalletsChipRef}
              className={`kpi-chip relative group cursor-pointer select-none ${allWalletsOpen ? 'border-accent/40' : ''}`}
              onClick={() => {
                setAllWalletsOpen((o) => {
                  const next = !o;
                  if (next) {
                    // 캐시 우선 — force는 새로고침 버튼만
                    void fetchAllWalletsOverview({ force: false });
                    void fetchAllWalletsDetails({ force: false });
                  }
                  return next;
                });
              }}
              title={allWalletsOpen ? '클릭하면 닫기' : 'Binance 지갑. Spot·Earn·Funding·선물'}
            >
              <span className="metric-label">Binance</span>
              {allWalletsOverview ? (
                <KpiDualMoney usd={allWalletsOverview.totalUsdt} rate={usdKrwRate} />
              ) : (
                <span className="text-[16px] font-mono text-white tabular-nums">
                  {allWalletsError ? '—' : '…'}
                </span>
              )}
              <div
                className={`absolute right-0 top-full z-[60] mt-1.5 w-[min(340px,calc(100vw-2rem))] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  allWalletsOpen ? 'block pointer-events-auto' : 'hidden pointer-events-none group-hover:block'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                    Binance (USDT)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="text-[10px] text-accent hover:underline disabled:opacity-40"
                      disabled={allWalletsLoading}
                      onClick={(e) => {
                        e.stopPropagation();
                        allWalletsOverviewAtRef.current = 0;
                        allWalletsDetailsAtRef.current = 0;
                        void fetchAllWalletsOverview({ force: true });
                        void fetchAllWalletsDetails({ force: true });
                      }}
                    >
                      {allWalletsLoading ? '로딩…' : '새로고침'}
                    </button>
                    {allWalletsOpen && (
                      <button
                        type="button"
                        className="text-[10px] text-ink-500 hover:text-white"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAllWalletsOpen(false);
                        }}
                      >
                        닫기
                      </button>
                    )}
                  </div>
                </div>

                {/* 바이낸스 wallet/balance 총액 목록 */}
                <ul className="space-y-1 max-h-[160px] overflow-y-auto custom-scrollbar overscroll-contain mb-2">
                  {(allWalletsOverview?.wallets || [])
                    .filter((w) => Math.abs(w.balanceUsdt) > 0.01)
                    .map((w) => (
                      <li
                        key={w.name}
                        className="flex items-center justify-between gap-2 text-[11px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                      >
                        <span className="text-ink-300 truncate">{w.name}</span>
                        <span className="text-white tabular-nums">${formatUsdCompact(w.balanceUsdt)}</span>
                      </li>
                    ))}
                  {!allWalletsOverview && !allWalletsError && (
                    <li className="text-[11px] text-ink-500 py-2">불러오는 중…</li>
                  )}
                </ul>

                {/* Spot/Earn(API) + USD-M(로컬) 세부 */}
                {allWalletsDetailSections.length > 0 && (
                  <div className="border-t border-white/[0.06] pt-2 space-y-1.5 max-h-[min(280px,40vh)] overflow-y-auto custom-scrollbar overscroll-contain">
                    <div className="text-[9px] uppercase tracking-wider text-ink-600 mb-1">세부 자산</div>
                    {allWalletsDetailSections.map((sec) => {
                      const open = expandedWalletSection === sec.name;
                      return (
                        <div key={sec.name} className="rounded-lg border border-white/[0.05] overflow-hidden">
                          <button
                            type="button"
                            className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-mono hover:bg-white/[0.03]"
                            onClick={() =>
                              setExpandedWalletSection((cur) => (cur === sec.name ? null : sec.name))
                            }
                          >
                            <span className="text-ink-300">{sec.name}</span>
                            <span className="text-accent tabular-nums">${formatUsdCompact(sec.usdt)}</span>
                          </button>
                          {open && (
                            <ul className="px-2 pb-1.5 space-y-0.5 border-t border-white/[0.04]">
                              {sec.assets.slice(0, 40).map((a) => (
                                <li
                                  key={`${sec.name}-${a.asset}`}
                                  className="grid grid-cols-[1fr_auto_auto] gap-x-2 text-[10px] font-mono py-0.5"
                                >
                                  <span className="text-ink-400">{a.asset}</span>
                                  <span className="text-ink-300 tabular-nums text-right">
                                    {Math.abs(a.qty) >= 1
                                      ? a.qty.toLocaleString(undefined, { maximumFractionDigits: 4 })
                                      : a.qty.toPrecision(4)}
                                  </span>
                                  <span className="text-white tabular-nums text-right w-[64px]">
                                    ${formatUsdCompact(a.usdt)}
                                  </span>
                                </li>
                              ))}
                              {sec.assets.length === 0 && (
                                <li className="text-[10px] text-ink-600 py-1">자산 없음</li>
                              )}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                    {allWalletsDetails?.errors && allWalletsDetails.errors.length > 0 && (
                      <p className="text-[9px] text-warn/80 leading-snug pt-1">
                        일부 조회 실패: {allWalletsDetails.errors.slice(0, 2).join(' · ')}
                      </p>
                    )}
                  </div>
                )}

                <div className="mt-1.5 pt-1.5 border-t border-white/[0.06] flex justify-between text-[10px] font-mono text-ink-400">
                  <span>합계</span>
                  <span className="text-white tabular-nums">
                    ${formatUsdCompact(allWalletsOverview?.totalUsdt ?? allWalletsDetails?.sections.reduce((s, x) => s + x.usdt, 0) ?? 0)}
                  </span>
                </div>
                {allWalletsError && (
                  <p className="mt-1 text-[9px] text-danger leading-snug">{allWalletsError}</p>
                )}
              </div>
            </div>
            <div
              ref={jupiterChipRef}
              className={`kpi-chip relative group cursor-pointer select-none ${jupiterOpen ? 'border-accent/40' : ''}`}
              onClick={() => setJupiterOpen((open) => !open)}
              title="Jupiter API 순자산은 Exposed와 시나리오에 한 번만 포함됩니다. JLP도 이 순자산 안에 있습니다."
            >
              <span className="metric-label">Jupiter</span>
              {jupiterPortfolio ? (
                <KpiDualMoney usd={jupiterPortfolio.totalUsd} rate={usdKrwRate} />
              ) : (
                <span className="text-[16px] font-mono text-white tabular-nums">
                  {jupiterError ? '—' : '…'}
                </span>
              )}
              <div
                className={`absolute right-0 top-full z-[60] mt-1.5 w-[min(380px,calc(100vw-2rem))] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  jupiterOpen ? 'block pointer-events-auto' : 'hidden pointer-events-none group-hover:block'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                    Jupiter (USD)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="text-[10px] text-accent hover:underline disabled:opacity-40"
                      disabled={jupiterLoading}
                      onClick={(e) => {
                        e.stopPropagation();
                        void fetchJupiterPortfolio({ force: true });
                      }}
                    >
                      {jupiterLoading ? '로딩…' : '새로고침'}
                    </button>
                    {jupiterOpen && (
                      <button
                        type="button"
                        className="text-[10px] text-ink-500 hover:text-white"
                        onClick={(e) => {
                          e.stopPropagation();
                          setJupiterOpen(false);
                        }}
                      >
                        닫기
                      </button>
                    )}
                  </div>
                </div>
                {jupiterPortfolio?.address && (
                  <a
                    href={`https://jup.ag/portfolio/${jupiterPortfolio.address}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mb-1.5 block text-[10px] font-mono text-ink-500 hover:text-accent truncate"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {jupiterPortfolio.address}
                  </a>
                )}
                <div className="space-y-1.5 max-h-[min(360px,50vh)] overflow-y-auto custom-scrollbar overscroll-contain">
                  {(jupiterPortfolio?.groups || []).map((group) => {
                    const open = expandedJupiterGroup === group.id;
                    return (
                      <div key={group.id} className="rounded-lg border border-white/[0.05] overflow-hidden">
                        <button
                          type="button"
                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] font-mono hover:bg-white/[0.03]"
                          onClick={() =>
                            setExpandedJupiterGroup((cur) => (cur === group.id ? null : group.id))
                          }
                        >
                          <span className="text-ink-300">{group.name}</span>
                          <span className="text-accent tabular-nums">${formatUsdCompact(group.usd)}</span>
                        </button>
                        {open && (
                          <ul className="px-2 pb-1.5 space-y-0.5 border-t border-white/[0.04]">
                            {group.rows.slice(0, 40).map((row, idx) => (
                              <li
                                key={`${group.id}-${row.side}-${row.symbol}-${idx}`}
                                className="grid grid-cols-[1fr_auto_auto] gap-x-2 text-[10px] font-mono py-0.5"
                              >
                                <span className="text-ink-400 truncate">
                                  {row.side === 'supply'
                                    ? '공급 '
                                    : row.side === 'borrow'
                                      ? '대출 '
                                      : row.side === 'reward'
                                        ? '보상 '
                                        : row.side === 'stake'
                                          ? '스테이크 '
                                          : ''}
                                  {row.symbol}
                                </span>
                                <span className="text-ink-300 tabular-nums text-right">
                                  {Math.abs(row.qty) >= 1
                                    ? row.qty.toLocaleString(undefined, { maximumFractionDigits: 4 })
                                    : row.qty.toPrecision(4)}
                                </span>
                                <span className="text-white tabular-nums text-right w-[72px]">
                                  ${formatUsdCompact(row.usd)}
                                </span>
                              </li>
                            ))}
                            {group.rows.length === 0 && (
                              <li className="text-[10px] text-ink-600 py-1">세부 없음</li>
                            )}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                  {!jupiterPortfolio && !jupiterError && (
                    <p className="text-[11px] text-ink-500 py-2">불러오는 중…</p>
                  )}
                </div>
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.06] flex justify-between text-[10px] font-mono text-ink-400">
                  <span>순자산</span>
                  <span className="text-white tabular-nums">
                    ${formatUsdCompact(jupiterPortfolio?.totalUsd ?? 0)}
                  </span>
                </div>
                <p className="mt-1 text-[9px] text-ink-600 leading-snug">
                  이 금액은 Jupiter 순자산입니다. Exposed와 시나리오 노출은 여기서 스테이블과 대출을 뺀 코인만 씁니다.
                </p>
                {jupiterError && (
                  <p className="mt-1 text-[9px] text-danger leading-snug">{jupiterError}</p>
                )}
              </div>
            </div>
            <div
              ref={positionChipRef}
              className={`kpi-chip relative group cursor-pointer select-none ${positionExposureOpen ? 'border-accent/40' : ''}`}
              onClick={() => setPositionExposureOpen((o) => !o)}
              title={positionExposureOpen ? '클릭하면 닫기' : '클릭하면 롱·숏 내역'}
            >
              <span className="metric-label">Position</span>
              <KpiDualMoney
                usd={Math.abs(netExposure)}
                rate={usdKrwRate}
                valueClassName={netExposure > 0.5 ? 'text-ok' : netExposure < -0.5 ? 'text-danger' : 'text-white'}
              />
              <div
                className={`absolute left-0 top-full z-[60] mt-1.5 w-[280px] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  positionExposureOpen
                    ? 'block pointer-events-auto'
                    : 'hidden pointer-events-none group-hover:block'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">순노출</span>
                  {positionExposureOpen && (
                    <button
                      type="button"
                      className="text-[10px] text-ink-500 hover:text-white"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPositionExposureOpen(false);
                      }}
                    >
                      닫기
                    </button>
                  )}
                </div>
                <div className="space-y-0.5 text-[11px] font-mono">
                  <div className="flex justify-between gap-2">
                    <span className="text-ok">롱</span>
                    <span className="text-ok tabular-nums">${formatUsdCompact(longExposure)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-danger">숏</span>
                    <span className="text-danger tabular-nums">${formatUsdCompact(Math.abs(shortExposure))}</span>
                  </div>
                  <div className="flex justify-between gap-2 border-t border-white/[0.06] pt-1">
                    <span className="text-ink-400">순노출</span>
                    <span className={`tabular-nums ${netExposure >= 0 ? 'text-ok' : 'text-danger'}`}>
                      ${formatUsdCompact(netExposure)}
                    </span>
                  </div>
                </div>
                {positionExposureRows.length === 0 ? (
                  <div className="text-[11px] text-ink-500 py-2">포지션 없음</div>
                ) : (
                  <div className="mt-2 max-h-[min(320px,50vh)] overflow-y-auto custom-scrollbar overscroll-contain space-y-2">
                    {([
                      ['롱', longExposureRows, 'text-ok'] as const,
                      ['숏', shortExposureRows, 'text-danger'] as const,
                    ]).filter(([, rows]) => rows.length > 0).map(([label, rows, tone]) => (
                      <div key={label}>
                        <div className={`mb-0.5 text-[9px] uppercase tracking-wider ${tone}`}>{label}</div>
                        <ul className="space-y-1">
                          {rows.map((row) => (
                            <li
                              key={row.key}
                              className="grid grid-cols-[1fr_auto_auto] gap-x-2 items-center text-[11px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                            >
                              <span className="text-ink-300 truncate">{row.symbol.replace(/USDT$/, '')}</span>
                              <span className={`tabular-nums text-right ${tone}`}>
                                {formatQty(row.qty)}
                              </span>
                              <span className={`tabular-nums text-right w-[72px] ${tone}`}>
                                ${formatUsdCompact(Math.abs(row.usd))}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div
              ref={walletChipRef}
              className={`kpi-chip relative group cursor-pointer select-none ${walletAssetsOpen ? 'border-accent/40' : ''}`}
              onClick={() => setWalletAssetsOpen((o) => !o)}
              title={walletAssetsOpen ? '클릭하면 닫기' : '클릭하면 담보 내역 고정'}
            >
              <span className="metric-label">Collateral</span>
              <KpiDualMoney usd={parseFloat(accountBalance) || 0} rate={usdKrwRate} />
              <div
                className={`absolute left-0 top-full z-[60] mt-1.5 w-[280px] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  walletAssetsOpen
                    ? 'block pointer-events-auto'
                    : 'hidden pointer-events-none group-hover:block'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">담보 자산</span>
                  {walletAssetsOpen && (
                    <button
                      type="button"
                      className="text-[10px] text-ink-500 hover:text-white"
                      onClick={(e) => {
                        e.stopPropagation();
                        setWalletAssetsOpen(false);
                      }}
                    >
                      닫기
                    </button>
                  )}
                </div>
                {walletCollateralRows.length === 0 ? (
                  <div className="text-[11px] text-ink-500 py-2">자산 없음</div>
                ) : (
                  <>
                    <div className="mb-1 grid grid-cols-[1fr_auto_auto] gap-x-2 px-0.5 text-[9px] uppercase tracking-wider text-ink-600">
                      <span>Asset</span>
                      <span className="text-right">Qty</span>
                      <span className="text-right w-[72px]">USDT</span>
                    </div>
                    <ul className="space-y-1 max-h-[min(320px,50vh)] overflow-y-auto custom-scrollbar overscroll-contain">
                      {walletCollateralRows.map((row) => {
                        const qtyText = row.stable
                          ? formatUsdCompact(row.qty)
                          : Math.abs(row.qty) >= 1
                            ? row.qty.toLocaleString(undefined, { maximumFractionDigits: 4 })
                            : row.qty.toPrecision(4);
                        return (
                          <li
                            key={row.asset}
                            className="grid grid-cols-[1fr_auto_auto] gap-x-2 items-center text-[11px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                          >
                            <span className="text-ink-300 truncate">
                              {row.asset}
                              {row.stable && <span className="ml-1 text-[9px] text-ink-600">stable</span>}
                            </span>
                            <span className={`tabular-nums text-right ${row.qty >= 0 ? 'text-white' : 'text-danger'}`}>
                              {qtyText}
                            </span>
                            <span className={`tabular-nums text-right w-[72px] ${row.usdt >= 0 ? 'text-accent' : 'text-danger'}`}>
                              ${formatUsdCompact(row.usdt)}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.06] space-y-0.5 text-[10px] font-mono text-ink-400">
                  <div className="flex justify-between gap-2">
                    <span>시가평가 합</span>
                    <span className="text-accent tabular-nums">${formatUsdCompact(walletCollateralUsdtSum)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Wallet(바이낸스)</span>
                    <span className="text-white tabular-nums">${formatUsdCompact(accountBalance)}</span>
                  </div>
                  <p className="text-[9px] text-ink-600 leading-snug pt-0.5">
                    비Stable = 수량×마크. Wallet 합은 담보할인 반영값이라 시가합과 다를 수 있음.
                  </p>
                </div>
              </div>
            </div>
            <div className="kpi-chip">
              <span className="metric-label">Margin</span>
              <KpiDualMoney
                usd={parseFloat(accountInfo?.totalMarginBalance || '0') || 0}
                rate={usdKrwRate}
                valueClassName="text-accent"
              />
            </div>
            <div className="kpi-chip hidden sm:flex">
              <span className="metric-label">Pos / Ord</span>
              <span className="whitespace-nowrap text-[14px] font-mono text-white tabular-nums">{positions.length} / {openOrders.length}</span>
            </div>
            <div
              ref={trades24hChipRef}
              className={`kpi-chip relative group cursor-pointer select-none ${trades24hOpen ? 'border-accent/40' : ''}`}
              onClick={() => {
                setTrades24hOpen((o) => {
                  const next = !o;
                  if (next) void fetchTrades24h({ force: false });
                  return next;
                });
              }}
              title={trades24hOpen ? '클릭하면 닫기' : '지난 24시간 매수/매도 합계'}
            >
              <span className="metric-label">24h 매수 / 매도</span>
              {trades24h ? (
                <span className="text-[14px] font-mono tabular-nums leading-tight whitespace-nowrap">
                  <span className="text-ok">${formatUsdCompact(trades24h.buyUsd)}</span>
                  <span className="text-ink-600"> / </span>
                  <span className="text-danger">${formatUsdCompact(trades24h.sellUsd)}</span>
                </span>
              ) : (
                <span className="text-sm font-mono text-white tabular-nums">
                  {trades24hError ? '—' : trades24hLoading ? '…' : '…'}
                </span>
              )}
              <div
                className={`absolute right-0 top-full z-[60] mt-1.5 w-[min(360px,calc(100vw-2rem))] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md ${
                  trades24hOpen ? 'block pointer-events-auto' : 'hidden pointer-events-none group-hover:block'
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                    지난 24시간 체결
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="text-[10px] text-accent hover:underline disabled:opacity-40"
                      disabled={trades24hLoading}
                      onClick={(e) => {
                        e.stopPropagation();
                        void fetchTrades24h({ force: true });
                      }}
                    >
                      {trades24hLoading ? '로딩…' : '새로고침'}
                    </button>
                    {trades24hOpen && (
                      <button
                        type="button"
                        className="text-[10px] text-ink-500 hover:text-white"
                        onClick={(e) => {
                          e.stopPropagation();
                          setTrades24hOpen(false);
                        }}
                      >
                        닫기
                      </button>
                    )}
                  </div>
                </div>
                {trades24hError && !trades24h && (
                  <div className="text-[11px] text-danger py-2 leading-snug">{trades24hError}</div>
                )}
                {(['BUY', 'SELL'] as const).map((side) => {
                  const rows = side === 'BUY' ? trades24h?.buy || [] : trades24h?.sell || [];
                  const usd = side === 'BUY' ? trades24h?.buyUsd || 0 : trades24h?.sellUsd || 0;
                  const open = trades24hSection === side;
                  return (
                    <div key={side} className="mb-1 last:mb-0">
                      <button
                        type="button"
                        className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left border ${
                          open ? 'border-white/15 bg-white/[0.04]' : 'border-transparent hover:bg-white/[0.03]'
                        }`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setTrades24hSection((cur) => (cur === side ? null : side));
                        }}
                      >
                        <span className={`text-[11px] font-semibold ${side === 'BUY' ? 'text-ok' : 'text-danger'}`}>
                          {side === 'BUY' ? '매수' : '매도'}
                          <span className="ml-1.5 text-[10px] font-normal text-ink-500">{rows.length}건</span>
                        </span>
                        <span className={`text-[12px] font-mono tabular-nums ${side === 'BUY' ? 'text-ok' : 'text-danger'}`}>
                          ${formatUsdCompact(usd)}
                          {usdKrwRate != null && Number.isFinite(usdKrwRate) ? (
                            <span className="ml-1.5 text-[10px] text-ink-500">₩{formatUsdCompact(usd * usdKrwRate)}</span>
                          ) : null}
                        </span>
                      </button>
                      {open && (
                        <div className="mt-1 mb-1.5 px-1">
                          {rows.length === 0 ? (
                            <div className="text-[11px] text-ink-500 py-2">체결 없음</div>
                          ) : (
                            <>
                              <div className="mb-1 grid grid-cols-[72px_1fr_auto] gap-x-2 px-0.5 text-[9px] uppercase tracking-wider text-ink-600">
                                <span>Time</span>
                                <span>Symbol</span>
                                <span className="text-right">USDT</span>
                              </div>
                              <ul className="space-y-1 max-h-[min(280px,40vh)] overflow-y-auto custom-scrollbar overscroll-contain">
                                {rows.map((row) => (
                                  <li
                                    key={`${row.symbol}-${row.id}`}
                                    className="grid grid-cols-[72px_1fr_auto] gap-x-2 items-start text-[11px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                                  >
                                    <span className="text-ink-500 tabular-nums text-[10px] leading-snug">
                                      {formatSeoulTime(row.time).split(' ').slice(-1)[0] || formatSeoulTime(row.time)}
                                    </span>
                                    <span className="min-w-0">
                                      <span className="text-white truncate block">{row.symbol.replace(/USDT|USDC/g, '')}</span>
                                      <span className="text-[10px] text-ink-500 tabular-nums">
                                        {formatQty(row.qty)} @ {row.price >= 1 ? row.price.toLocaleString(undefined, { maximumFractionDigits: 2 }) : row.price}
                                      </span>
                                    </span>
                                    <span className={`tabular-nums text-right ${side === 'BUY' ? 'text-ok' : 'text-danger'}`}>
                                      ${formatUsdCompact(row.quoteQty)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <p className="mt-1.5 pt-1.5 border-t border-white/[0.06] text-[9px] text-ink-600 leading-snug">
                  선물 체결 기준. 포지션·주문·손익 심볼만 조회합니다.
                </p>
              </div>
            </div>
            <div ref={marketBoardRef} className="relative self-stretch flex shrink-0">
              <button
                type="button"
                className={`kpi-chip market-board-btn items-center justify-center cursor-pointer select-none ${marketBoardOpen ? 'border-accent/40' : ''}`}
                onClick={() => {
                  setMarketBoardOpen((o) => {
                    const next = !o;
                    if (next) void fetchMarketBoard({ force: false });
                    return next;
                  });
                }}
                title={marketBoardOpen ? '클릭하면 닫기' : '현재 가격과 등락률. 김프 = 업비트 BTC ÷ (바이낸스 BTC × 원/달러) − 1'}
              >
                <span className="metric-label">시장현황</span>
                {(() => {
                  const btc = parseFloat(String(stats['BTCUSDT']?.price ?? ''));
                  const prem =
                    upbitBtcKrw != null && usdKrwRate != null && usdKrwRate > 0 && btc > 0
                      ? upbitBtcKrw / (btc * usdKrwRate) - 1
                      : null;
                  const text = prem == null
                    ? '김프 —'
                    : `김프 ${prem >= 0 ? '+' : ''}${(prem * 100).toFixed(2)}%`;
                  return (
                    <span
                      className={`whitespace-nowrap text-[11px] font-mono tabular-nums leading-none ${
                        prem == null ? 'text-ink-500' : prem >= 0 ? 'text-ok' : 'text-danger'
                      }`}
                    >
                      {text}
                    </span>
                  );
                })()}
              </button>
              {marketBoardOpen && (
                <div
                  className="absolute right-0 top-full z-[60] mt-1.5 w-[min(440px,calc(100vw-2rem))] rounded-xl border border-white/10 bg-ink-950/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-md"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">시장현황</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        className={`text-[10px] px-2 py-0.5 rounded-md border font-semibold ${marketBoardSort === 'mcap' ? 'border-accent/40 bg-accent/10 text-accent' : 'border-white/10 text-ink-400 hover:text-white'}`}
                        onClick={() => setMarketBoardSort('mcap')}
                      >
                        시가총액
                      </button>
                      <button
                        type="button"
                        className={`text-[10px] px-2 py-0.5 rounded-md border font-semibold ${marketBoardSort === 'gain' ? 'border-accent/40 bg-accent/10 text-accent' : 'border-white/10 text-ink-400 hover:text-white'}`}
                        onClick={() => setMarketBoardSort('gain')}
                      >
                        상승↓
                      </button>
                      <button
                        type="button"
                        className="text-[10px] text-accent hover:underline disabled:opacity-40"
                        disabled={marketBoardLoading}
                        onClick={() => void fetchMarketBoard({ force: true })}
                      >
                        {marketBoardLoading ? '로딩…' : '새로고침'}
                      </button>
                      <button
                        type="button"
                        className="text-[10px] text-ink-500 hover:text-white"
                        onClick={() => setMarketBoardOpen(false)}
                      >
                        닫기
                      </button>
                    </div>
                  </div>
                  {marketBoardError && marketBoardRows.length === 0 ? (
                    <div className="text-[11px] text-danger py-2 leading-snug">{marketBoardError}</div>
                  ) : marketBoardLoading && marketBoardRows.length === 0 ? (
                    <div className="text-[11px] text-ink-500 py-2">불러오는 중…</div>
                  ) : (
                    <>
                      <div className="mb-1 grid grid-cols-[1fr_auto_auto_auto] gap-x-3 px-0.5 text-[9px] uppercase tracking-wider text-ink-600">
                        <span>종목</span>
                        <span className="text-right w-[72px]">가격</span>
                        <span className="text-right w-[64px]">등락</span>
                        <span className="text-right w-[64px]">시총</span>
                      </div>
                      <ul className="max-h-[min(420px,60vh)] overflow-y-auto custom-scrollbar overscroll-contain">
                        {marketBoardShown.map((row) => (
                          <li
                            key={row.symbol}
                            className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 items-center text-[11px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                          >
                            <span className="text-white truncate">{row.base}</span>
                            <span className="text-ink-200 tabular-nums text-right w-[72px]">
                              ${formatTickerPrice(row.price)}
                            </span>
                            <span className={`tabular-nums text-right w-[64px] ${row.change >= 0 ? 'text-ok' : 'text-danger'}`}>
                              {formatPct(row.change)}
                            </span>
                            <span className="text-ink-400 tabular-nums text-right w-[64px]">
                              {formatMarketCap(row.marketCap)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  <p className="mt-1.5 pt-1.5 border-t border-white/[0.06] text-[9px] text-ink-600 leading-snug">
                    USDT 무기한 코인 시세. 시가총액은 큰 순, 상승은 24시간 등락률 높은 순. ETF·금 토큰은 빼 두었습니다.
                    {!marketCapsReady ? ' 시가총액이 비어 거래대금 순으로 보입니다.' : ''}
                  </p>
                </div>
              )}
            </div>
          </div>

          {error && positions.length > 0 && (
            <div className="mx-4 lg:mx-6 mb-3 flex items-start gap-3 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2.5 text-xs text-warn">
              <ShieldAlert size={14} className="shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-warn mb-0.5">
                  {isRateLimitError(error) ? 'Binance 일시 요청 제한' : 'API 경고'}
                </div>
                <div className="text-ink-300 break-all leading-relaxed">{error}</div>
              </div>
              <button
                onClick={dismissError}
                className="shrink-0 p-1 rounded-md hover:bg-white/5 text-ink-400"
                title="닫기"
              >
                <X size={14} />
              </button>
            </div>
          )}
        </header>

        <div className="flex-1 p-5 lg:p-6 grid grid-cols-12 gap-4 overflow-y-auto custom-scrollbar content-start">
          {/* Portfolio */}
          <section className="col-span-12 xl:col-span-8 panel p-6 flex flex-col relative overflow-hidden">
            <div className="flex flex-wrap justify-between items-start gap-4 mb-5 relative z-10">
              <div>
                <div className="metric-label mb-1 flex items-center gap-2">
                  <PieChart size={12} className="text-accent" /> Portfolio
                </div>
                <h1 className="text-2xl font-semibold tracking-tight text-white">Allocation & Risk</h1>
              </div>
              {liquidationPriceEstimate && (liquidationPriceEstimate.est || liquidationPriceEstimate.binance) && (
                <div className="kpi-chip border-danger/25 bg-danger/5" title="직접 계산: 다른 포지션 가격·담보 평가액은 지금 그대로라고 보고 계산(바이낸스와 같은 가정)">
                  <span className="metric-label text-danger">청산가 ({activeSymbol})</span>
                  <span className="text-[16.1px] font-mono text-danger tabular-nums">
                    {liquidationPriceEstimate.binance ? `$${formatTickerPrice(liquidationPriceEstimate.binance)}` : '—'}
                  </span>
                  <span className="text-[10px] font-mono text-ink-400 tabular-nums">
                    직접 계산 {liquidationPriceEstimate.est ? `$${formatTickerPrice(liquidationPriceEstimate.est)}` : '—'}
                    {liquidationPriceEstimate.est && liquidationPriceEstimate.binance
                      ? ` (${((liquidationPriceEstimate.est / liquidationPriceEstimate.binance - 1) * 100).toFixed(2)}%)`
                      : ''}
                  </span>
                </div>
              )}
            </div>

            <div className="flex-1 flex flex-col lg:flex-row gap-6 min-h-[260px]">
              <div className="w-full lg:w-[42%] min-h-[220px]">
                {positionAllocationData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <RePieChart>
                      <Pie
                        data={positionAllocationData}
                        cx="50%"
                        cy="50%"
                        outerRadius="80%"
                        innerRadius="48%"
                        paddingAngle={2}
                        minAngle={3}
                        dataKey="value"
                        nameKey="name"
                        stroke="#11151c"
                        strokeWidth={2}
                        isAnimationActive={false}
                      >
                        {positionAllocationData.map((entry) => (
                          <Cell key={`cell-${entry.symbol}`} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{ backgroundColor: '#11151c', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '12px', fontSize: '12px' }}
                        itemStyle={{ color: '#fff' }}
                        formatter={(value: number | string, name: string) => {
                          const numericValue = Number(value);
                          const percent = allocationTotal > 0 ? ((numericValue / allocationTotal) * 100).toFixed(1) : '0.0';
                          return [`$${numericValue.toLocaleString(undefined, { maximumFractionDigits: 0 })} (${percent}%)`, name];
                        }}
                      />
                    </RePieChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full min-h-[220px] flex items-center justify-center rounded-xl border border-dashed border-white/10 text-xs text-ink-400">
                    No open position data
                  </div>
                )}
              </div>

              <div className="w-full lg:w-[58%] space-y-2">
                <div className="metric-label mb-2">Top constituents</div>
                <div className="grid grid-cols-2 gap-2 max-h-[280px] overflow-y-auto custom-scrollbar pr-1">
                  {topConstituents.map((p) => {
                    const picked = constituentSymbol === p.symbol;
                    return (
                      <button
                        key={p.symbol}
                        type="button"
                        onClick={() => {
                          setActiveSymbol(p.symbol);
                          setManualOrderSymbol(p.symbol);
                          const live = stats[p.symbol]?.price;
                          const mark = positions.find((row) => row.symbol === p.symbol)?.markPrice;
                          setManualOrderPrice(formatLimitPrice(p.symbol, live || mark || ''));
                          setConstituentSymbol((cur) => (cur === p.symbol ? null : p.symbol));
                        }}
                        className={`panel-soft p-3 flex flex-col gap-1 text-left ${picked ? 'border-accent/45 bg-accent/10' : 'hover:border-white/15'}`}
                        title={picked ? '클릭하면 닫기' : '포지션·청산가·최근 체결'}
                      >
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: p.color }} />
                          <span className="text-sm font-semibold text-white">{p.name}</span>
                        </div>
                        <div className="flex justify-between items-end font-mono">
                          <span className="text-xs text-ink-400">
                            ${p.value.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            <span className="opacity-50 ml-1">({allocationTotal > 0 ? ((p.value / allocationTotal) * 100).toFixed(1) : '0.0'}%)</span>
                          </span>
                          <span className={`text-xs ${p.pnl >= 0 ? 'text-ok' : 'text-danger'}`}>
                            {p.pnl >= 0 ? '+' : ''}{Math.round(p.pnl)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {constituentDetail && createPortal(
                  <div
                    className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-ink-950/80 backdrop-blur-sm"
                    onClick={() => setConstituentSymbol(null)}
                  >
                  <div
                    className="flex w-full max-w-5xl max-h-[85vh] flex-col gap-3 lg:flex-row"
                    onClick={(event) => event.stopPropagation()}
                  >
                  <div className="panel w-full lg:w-[400px] shrink-0 p-4 space-y-2.5 max-h-[85vh] overflow-y-auto custom-scrollbar shadow-2xl">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-white">
                        {constituentDetail.pos?.symbol.replace(/USDT|USDC/g, '') || constituentSymbol}
                      </span>
                      <button
                        type="button"
                        className="text-[10px] text-ink-500 hover:text-white"
                        onClick={() => setConstituentSymbol(null)}
                      >
                        닫기
                      </button>
                    </div>
                    {constituentDetail.pos ? (
                      <>
                        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] font-mono">
                          <div className="text-ink-400">보유포지션</div>
                          <div className={`text-right ${constituentDetail.amt >= 0 ? 'text-ok' : 'text-danger'}`}>
                            {constituentDetail.amt >= 0 ? 'LONG' : 'SHORT'} {formatQty(constituentDetail.amt)}
                            <span className="text-ink-400"> · {constituentDetail.pos.leverage}x {constituentDetail.pos.marginType}</span>
                          </div>
                          <div className="text-ink-400">진입 / 마크</div>
                          <div className="text-right text-white tabular-nums">
                            ${formatTickerPrice(constituentDetail.entry) || '—'}
                            <span className="text-ink-500"> / </span>
                            ${formatTickerPrice(constituentDetail.mark) || '—'}
                          </div>
                          <div className="text-ink-400">평가 / 미실현</div>
                          <div className="text-right tabular-nums">
                            <span className="text-white">${Math.round(constituentDetail.notional).toLocaleString()}</span>
                            <span className={constituentDetail.upnl >= 0 ? 'text-ok' : 'text-danger'}>
                              {' '}{constituentDetail.upnl >= 0 ? '+' : ''}{Math.round(constituentDetail.upnl).toLocaleString()}
                            </span>
                          </div>
                          <div className="text-ink-400">손익분기점</div>
                          <div className="text-right text-white tabular-nums">
                            {constituentDetail.breakEven != null ? `$${formatTickerPrice(constituentDetail.breakEven)}` : '—'}
                          </div>
                          <div className="text-ink-400">청산예정가</div>
                          <div className="text-right text-danger tabular-nums">
                            {constituentDetail.liq != null ? `$${formatTickerPrice(constituentDetail.liq)}` : '—'}
                          </div>
                          <div className="text-ink-400">직접 계산</div>
                          <div className="text-right text-ink-300 tabular-nums">
                            {constituentDetail.liqEst != null ? `$${formatTickerPrice(constituentDetail.liqEst)}` : '—'}
                            {constituentDetail.liqEst != null && constituentDetail.liq != null
                              ? ` (${((constituentDetail.liqEst / constituentDetail.liq - 1) * 100).toFixed(2)}%)`
                              : ''}
                          </div>
                        </div>
                        {constituentDetail.closeOrders.length > 0 && (
                          <div className="text-[10px] font-mono text-ink-400 leading-snug">
                            청산 주문{' '}
                            {constituentDetail.closeOrders.slice(0, 3).map((order) => {
                              const stopPx = parseFloat((order as { stopPrice?: string }).stopPrice || '');
                              const px = parseFloat(order.price);
                              const shown = Number.isFinite(px) && px > 0 ? px : stopPx;
                              return (
                                <span key={order.orderId} className="text-white">
                                  {order.side === 'BUY' ? '매수' : '매도'} ${formatTickerPrice(shown)} × {formatQty(order.origQty)}{' '}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-[11px] text-ink-400">열린 포지션이 없습니다.</div>
                    )}
                    <div>
                      <div className="metric-label mb-1.5">
                        24시간 체결
                        {constituentDetail.tradesForSymbol.length > 0 ? ` (${constituentDetail.tradesForSymbol.length})` : ''}
                      </div>
                      {constituentTradesLoading && constituentDetail.tradesForSymbol.length === 0 && (
                        <div className="text-[11px] text-ink-400">체결 불러오는 중…</div>
                      )}
                      {constituentTradesError && constituentDetail.tradesForSymbol.length === 0 && (
                        <div className="text-[11px] text-warn leading-snug">{constituentTradesError}</div>
                      )}
                      {constituentDetail.tradesForSymbol.length > 0 ? (
                        <ul className="space-y-1 max-h-[280px] overflow-y-auto custom-scrollbar">
                          {constituentDetail.tradesForSymbol.map((row) => {
                            const pnl = parseFloat(row.realizedPnl || '0');
                            return (
                              <li
                                key={`${row.symbol}-${row.id}`}
                                className="grid grid-cols-[88px_28px_1fr_auto] gap-x-2 items-baseline text-[10px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                              >
                                <span className="text-ink-500 tabular-nums">
                                  {formatSeoulTime(row.time)}
                                </span>
                                <span className={row.side === 'BUY' ? 'text-ok' : 'text-danger'}>{row.side === 'BUY' ? '매수' : '매도'}</span>
                                <span className="text-white truncate tabular-nums">
                                  {formatQty(row.qty)} @ {formatTickerPrice(row.price) || row.price}
                                </span>
                                <span className={`tabular-nums ${pnl > 0 ? 'text-ok' : pnl < 0 ? 'text-danger' : 'text-ink-500'}`}>
                                  {Math.abs(pnl) < 0.005 ? '0' : formatIncomeAmount(pnl)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      ) : !constituentTradesLoading && constituentDetail.incomeFallback.length > 0 ? (
                        <ul className="space-y-1 max-h-[160px] overflow-y-auto custom-scrollbar">
                          {constituentDetail.incomeFallback.map((row) => (
                            <li
                              key={`${row.tranId}-${row.time}`}
                              className="flex justify-between gap-2 text-[10px] font-mono border-b border-white/[0.04] last:border-0 py-1"
                            >
                              <span className="text-ink-500">{formatSeoulTime(row.time)}</span>
                              <span className="text-ink-400">실현</span>
                              <span className={parseFloat(row.income) >= 0 ? 'text-ok' : 'text-danger'}>
                                {formatIncomeAmount(row.income)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : !constituentTradesLoading && !constituentTradesError ? (
                        <div className="text-[11px] text-ink-500">24시간 내 체결이 없습니다.</div>
                      ) : null}
                    </div>
                  </div>
                  <div className="panel flex min-h-[340px] min-w-0 flex-1 flex-col p-4 shadow-2xl">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        <div className="metric-label">가격</div>
                        <button
                          type="button"
                          onClick={() => setShowConstituentOrders((on) => !on)}
                          className={`rounded px-1.5 py-0.5 text-[10px] ${showConstituentOrders ? 'bg-accent/25 text-white' : 'text-ink-400 hover:text-white'}`}
                        >
                          미체결
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowConstituentFills((on) => !on)}
                          className={`rounded px-1.5 py-0.5 text-[10px] ${showConstituentFills ? 'bg-accent/25 text-white' : 'text-ink-400 hover:text-white'}`}
                        >
                          체결내역
                        </button>
                      </div>
                      <div className="flex flex-wrap justify-end gap-1">
                        {CONSTITUENT_CHART_RANGES.map((range) => {
                          const on = range.id === constituentChartRange;
                          return (
                            <button
                              key={range.id}
                              type="button"
                              onClick={() => setConstituentChartRange(range.id)}
                              className={`rounded px-1.5 py-0.5 text-[10px] ${on ? 'bg-accent/25 text-white' : 'text-ink-400 hover:text-white'}`}
                            >
                              {range.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {constituentKlinesLoading && (!constituentChart || constituentChart.points.length === 0) ? (
                      <div className="text-[11px] text-ink-400">가격을 불러오는 중…</div>
                    ) : constituentChart && constituentChart.points.length > 0 ? (
                      <>
                        <div className="h-[360px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart data={constituentChart.points} margin={{ top: 16, right: 12, left: 0, bottom: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                              <XAxis
                                type="number"
                                dataKey="t"
                                domain={constituentChart.xDomain}
                                tickFormatter={(value) => formatConstituentAxis(constituentChartRange, Number(value))}
                                minTickGap={36}
                                fontSize={10}
                                tick={{ fill: '#8b98ad' }}
                              />
                              <YAxis
                                domain={constituentChart.domain}
                                tickFormatter={(value) => formatTickerPrice(value) || ''}
                                fontSize={10}
                                width={72}
                                tick={{ fill: '#8b98ad' }}
                              />
                              <Line
                                type="monotone"
                                dataKey="price"
                                stroke={constituentChartRangeById(constituentChartRange).kind === 'candle' ? 'rgba(0,0,0,0)' : '#3b82f6'}
                                dot={false}
                                strokeWidth={constituentChartRangeById(constituentChartRange).kind === 'candle' ? 1 : 1.5}
                                isAnimationActive={false}
                                legendType="none"
                                activeDot={false}
                              />
                              {constituentChartRangeById(constituentChartRange).kind === 'candle' && (
                                <ConstituentCandles points={constituentChart.points} />
                              )}
                              {showConstituentFills && constituentChart.fills.length > 0 && (
                                <Scatter data={constituentChart.fills} dataKey="price" shape={ConstituentFillArrow} isAnimationActive={false} />
                              )}
                              {showConstituentOrders && constituentChart.orders.map((order) => {
                                const buy = order.side === 'BUY';
                                const color = buy ? '#10b981' : '#f43f5e';
                                const text = `${buy ? '매수' : '매도'} ${formatQty(order.qty)}`;
                                return (
                                  <ReferenceLine
                                    key={`${order.side}-${order.price}`}
                                    y={order.price}
                                    stroke={color}
                                    strokeDasharray="4 4"
                                    ifOverflow="extendDomain"
                                    label={(props: { viewBox?: { x?: number; y?: number; width?: number } }) => {
                                      const box = props.viewBox;
                                      if (!box || box.x == null || box.y == null) return null;
                                      return (
                                        <text
                                          x={box.x + (box.width || 0) - 4}
                                          y={box.y - 4}
                                          textAnchor="end"
                                          fill={color}
                                          fontSize={10}
                                          fontFamily="ui-monospace, monospace"
                                        >
                                          {text}
                                        </text>
                                      );
                                    }}
                                  />
                                );
                              })}
                              <ConstituentPointer points={constituentChart.points} rangeId={constituentChartRange} />
                            </ComposedChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-ink-500">
                          {showConstituentFills && (
                            <>
                              <span className="text-ok">▲ 롱</span>
                              <span className="text-danger">▼ 숏</span>
                              <span>체결은 최근 1주일</span>
                              {constituentChart.fills.length === 0 && <span>이 구간의 체결이 없습니다.</span>}
                            </>
                          )}
                          {showConstituentOrders && constituentChart.orders.length === 0 && (
                            <span>이 종목의 미체결 주문이 없습니다.</span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="text-[11px] text-ink-500">가격을 불러오지 못했습니다.</div>
                    )}
                  </div>
                  </div>
                  </div>,
                  document.body
                )}
              </div>
            </div>

            <div className="mt-5 pt-5 border-t border-white/[0.06]">
              <div className="metric-label mb-2">7D exposure / est. uPNL</div>
              <div className="flex items-stretch gap-2">
              <div className="min-w-0 basis-0" style={{ flex: 3 }}>
              <ResponsiveContainer width="100%" height={140}>
                <LineChart data={estimated7DPNL}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="date" fontSize={10} tick={{ fill: '#8b98ad' }} />
                  <YAxis yAxisId="left" hide />
                  <YAxis yAxisId="right" orientation="right" hide />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#11151c', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '8px', fontSize: '11px' }}
                    labelStyle={{ color: '#8b98ad' }}
                    itemStyle={{ color: '#fff' }}
                    formatter={(value: number | string, name: string) => {
                      const n = Number(value);
                      if (!Number.isFinite(n)) return ['—', name];
                      if (name === 'Exposure') {
                        return [`$${Math.round(n).toLocaleString()}`, name];
                      }
                      const signed = `${n >= 0 ? '+' : ''}${n.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}`;
                      return [`$${signed}`, name];
                    }}
                  />
                  <Line yAxisId="left" type="monotone" dataKey="exposure" stroke="#3ecfbf" strokeWidth={2} dot={false} name="Exposure" />
                  <Line yAxisId="right" type="monotone" dataKey="pnl" stroke="#e8b86d" strokeWidth={2} dot={false} name="Est. uPNL" />
                </LineChart>
              </ResponsiveContainer>
              </div>
              <div className="min-w-[88px] basis-0" style={{ flex: 1 }}>
                <PositionMixDonut etf={positionMix.etf} coin={positionMix.coin} />
              </div>
              </div>
            </div>
          </section>

          {/* Merged Activity: Income + Realized History */}
          <section className="col-span-12 md:col-span-6 xl:col-span-4 panel p-5 flex flex-col min-h-[420px]">
            <div className="flex items-center justify-between gap-2 mb-3 flex-nowrap">
              <div className="flex min-w-0 items-center gap-2 text-accent">
                <DollarSign size={15} />
                <span className="text-sm font-semibold text-white">
                  {historyRangeLabel(historyDays)} Activity
                </span>
                <span className="text-[10px] text-ink-400 font-mono">
                  ({sevenDayIncome.length}{incomeListFilter !== 'ALL' ? `/${rangedIncome.length}` : ''})
                </span>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button
                  onClick={() => {
                    const now = Date.now();
                    setTradeWindowOpen(true);
                    setTradeWindowEnd(toDatetimeLocalValue(now));
                    void loadTradeWindow(now, 12);
                  }}
                  className={`seg-btn whitespace-nowrap ${tradeWindowOpen && tradeWindowHours === 12 ? 'seg-btn-on' : 'seg-btn-off'}`}
                  title="기준 시각 이전 12시간 체결"
                >
                  12h
                </button>
                <button
                  onClick={() => {
                    const now = Date.now();
                    setTradeWindowOpen(true);
                    setTradeWindowEnd(toDatetimeLocalValue(now));
                    void loadTradeWindow(now, 6);
                  }}
                  className={`seg-btn whitespace-nowrap ${tradeWindowOpen && tradeWindowHours === 6 ? 'seg-btn-on' : 'seg-btn-off'}`}
                  title="기준 시각 이전 6시간 체결"
                >
                  6h
                </button>
                <button
                  onClick={() => setShowCoinDetails(!showCoinDetails)}
                  className="seg-btn seg-btn-off"
                >
                  {showCoinDetails ? '목록' : '코인별'}
                </button>
                <button
                  onClick={() => fetchHistoryData()}
                  disabled={historyLoading}
                  className="p-1.5 rounded-lg hover:bg-white/5 text-ink-400"
                  title="새로고침"
                >
                  <RefreshCw size={12} className={historyLoading ? 'animate-spin' : ''} />
                </button>
              </div>
            </div>

            {historyLoading && (
              <div className="text-[10px] text-ink-400 mb-2">
                fetching{historyProgress.iter > 0 ? ` · step ${historyProgress.iter}` : ''} · {historyProgress.collected}
              </div>
            )}

            <div className="flex gap-1 mb-2 flex-wrap">
              {[
                { days: 3, label: '3D' },
                { days: 30, label: '30D' },
                { days: 90, label: '90D' },
                { days: 92, label: '3M' },
              ].map(r => (
                <button
                  key={r.label}
                  onClick={() => setHistoryDays(r.days)}
                  disabled={historyLoading}
                  className={`seg-btn ${historyDays === r.days ? 'seg-btn-on' : 'seg-btn-off'} disabled:opacity-50`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <div className="flex gap-1 mb-3 flex-wrap">
              {([
                { id: 'REALIZED_PNL' as const, label: '실현' },
                { id: 'FUNDING_FEE' as const, label: '펀딩' },
                { id: 'COMMISSION' as const, label: '수수료' },
                { id: 'ALL' as const, label: '전체' },
              ]).map(f => (
                <button
                  key={f.id}
                  onClick={() => setIncomeListFilter(f.id)}
                  className={`seg-btn ${incomeListFilter === f.id ? 'seg-btn-on' : 'seg-btn-off'}`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {showCoinDetails ? (
              <div className="flex-1 overflow-y-auto space-y-4 custom-scrollbar max-h-[280px] pr-1">
                {Object.keys(aggregatedIncome.pnl).length > 0 && (
                  <div>
                    <div className="text-[10px] font-semibold text-accent mb-2">Realized</div>
                    <div className="space-y-1">
                      {Object.entries(aggregatedIncome.pnl).sort((a, b) => (b[1] as number) - (a[1] as number)).map(([symbol, total]) => (
                        <div key={symbol} className="text-sm flex justify-between py-1.5 border-b border-white/[0.04] font-mono">
                          <span className="text-white">{symbol}</span>
                          <span className={(total as number) >= 0 ? 'text-ok' : 'text-danger'}>{formatIncomeAmount(total as number)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {Object.keys(aggregatedIncome.funding).length > 0 && (
                  <div>
                    <div className="text-[10px] font-semibold text-warn mb-2">Funding</div>
                    <div className="space-y-1">
                      {Object.entries(aggregatedIncome.funding).sort((a, b) => Math.abs(b[1] as number) - Math.abs(a[1] as number)).slice(0, 12).map(([symbol, total]) => (
                        <div key={symbol} className="text-sm flex justify-between py-1.5 border-b border-white/[0.04] font-mono">
                          <span className="text-white">{symbol}</span>
                          <span className={(total as number) >= 0 ? 'text-ok' : 'text-danger'}>{formatIncomeAmount(total as number)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-0.5 custom-scrollbar max-h-[280px] pr-1">
                {sevenDayIncome
                  .slice(0, expandedIncome ? sevenDayIncome.length : 10)
                  .map((income, idx) => (
                    <div key={`${income.tranId}-${idx}`} className="text-sm flex justify-between items-center py-2.5 border-b border-white/[0.04] font-mono hover:bg-white/[0.02] px-1 rounded">
                      <div className="flex flex-col min-w-0">
                        <span className="text-white font-semibold truncate">{income.symbol || '—'}</span>
                        <span className="text-ink-400 text-[10px]">
                          {income.incomeType.replace('_', ' ')}
                          {income.asset && income.asset !== 'USDT' ? ` · ${income.asset}` : ''}
                        </span>
                      </div>
                      <div className="text-right flex flex-col shrink-0">
                        <span className={parseFloat(income.income) >= 0 ? 'text-ok' : 'text-danger'}>
                          {formatIncomeAmount(income.income)}
                        </span>
                        <span className="text-ink-400 text-[10px]">
                          {new Date(income.time).toLocaleDateString()} {new Date(income.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    </div>
                  ))}
                {historyLoading && sevenDayIncome.length === 0 && (
                  <div className="py-10 text-center text-ink-400 text-sm">{historyRangeLabel(historyDays)} 불러오는 중…</div>
                )}
                {!historyLoading && sevenDayIncome.length === 0 && (
                  <div className="py-8 text-center text-sm space-y-2">
                    <div className="text-ink-400/70 italic">기록이 없습니다 ({historyRangeLabel(historyDays)})</div>
                    {isRateLimitError(error) && (
                      <div className="text-[11px] text-warn px-3">요청 제한이 풀린 뒤 Sync 또는 새로고침을 눌러주세요.</div>
                    )}
                  </div>
                )}
              </div>
            )}

            {sevenDayIncome.length > 10 && (
              <button onClick={() => setExpandedIncome(!expandedIncome)} className="mt-2 text-[11px] text-accent self-end hover:underline">
                {expandedIncome ? '접기' : '더보기'}
              </button>
            )}

            <div className="mt-3 pt-3 border-t border-white/[0.06] font-mono text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-ink-400">Realized</span>
                <span className={aggregatedIncome.realizedPnl >= 0 ? 'text-ok' : 'text-danger'}>{formatIncomeAmount(aggregatedIncome.realizedPnl)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-400">Funding</span>
                <span className={aggregatedIncome.fundingFees >= 0 ? 'text-ok' : 'text-danger'}>{formatIncomeAmount(aggregatedIncome.fundingFees)}</span>
              </div>
              <div className="flex justify-between pt-1 border-t border-white/[0.04]">
                <span className="text-ink-300 font-semibold">{historyRangeLabel(historyDays)} Net</span>
                <span className={`font-semibold ${aggregatedIncome.netIncome >= 0 ? 'text-ok' : 'text-danger'}`}>{formatIncomeAmount(aggregatedIncome.netIncome)}</span>
              </div>
            </div>
            {tradeWindowOpen && createPortal(
              <div
                className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-ink-950/80 backdrop-blur-sm"
                onClick={() => setTradeWindowOpen(false)}
              >
                <div
                  className="panel flex w-full max-w-3xl max-h-[88vh] flex-col overflow-hidden p-4 shadow-2xl"
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <div>
                      <div className="text-sm font-semibold text-white">{tradeWindowHours}시간 체결</div>
                      <div className="text-[10px] text-ink-400">기준 시각부터 과거 {tradeWindowHours}시간의 체결</div>
                    </div>
                    <button type="button" className="text-ink-400 hover:text-white" onClick={() => setTradeWindowOpen(false)} aria-label="닫기">
                      <X size={16} />
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 mb-2">
                    <input
                      type="datetime-local"
                      value={tradeWindowEnd}
                      onChange={(e) => setTradeWindowEnd(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const endMs = new Date(tradeWindowEnd).getTime();
                        if (!Number.isFinite(endMs)) return;
                        void loadTradeWindow(endMs, tradeWindowHours);
                      }}
                      disabled={tradeWindowLoading || !tradeWindowEnd}
                      className="seg-btn seg-btn-on disabled:opacity-50"
                    >
                      조회
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                      const now = Date.now();
                      setTradeWindowEnd(toDatetimeLocalValue(now));
                      void loadTradeWindow(now, tradeWindowHours);
                      }}
                      disabled={tradeWindowLoading}
                      className="seg-btn seg-btn-off disabled:opacity-50"
                    >
                      지금
                    </button>
                  </div>
                  {tradeWindowRange && (
                    <div className="mb-3 text-[11px] text-ink-300 font-mono">
                      {new Date(tradeWindowRange.start).toLocaleString()} – {new Date(tradeWindowRange.end).toLocaleString()}
                      <span className="text-ink-400"> · {tradeWindowRows.length.toLocaleString()}건 · 매수 ${formatUsdCompact(tradeWindowRange.buyUsd)} · 매도 ${formatUsdCompact(tradeWindowRange.sellUsd)}</span>
                    </div>
                  )}
                  {tradeWindowPartial && (
                    <div className="mb-2 text-[11px] text-warn">일부 종목은 조회 한도에 걸려 {tradeWindowHours}시간이 다 담기지 않았을 수 있습니다.</div>
                  )}
                  <div className="flex-1 overflow-y-auto custom-scrollbar pr-1 space-y-4">
                    {tradeWindowLoading && tradeWindowRows.length === 0 && (
                      <div className="py-10 text-center text-ink-400 text-sm">{tradeWindowHours}시간 체결을 모두 모으는 중…</div>
                    )}
                    {tradeWindowError && (
                      <div className="py-4 text-center text-sm text-warn">{tradeWindowError}</div>
                    )}
                    {!tradeWindowLoading && !tradeWindowError && tradeWindowRows.length === 0 && (
                      <div className="py-8 text-center text-sm text-ink-400/70 italic">이 {tradeWindowHours}시간에 체결이 없습니다</div>
                    )}
                    {tradeWindowBySymbol.length > 0 && (
                      <div>
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="text-[10px] font-semibold text-accent">코인별 금액</div>
                          <div className="flex items-center gap-2 text-[10px] text-ink-400">
                            <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-3 rounded-sm bg-ok" />매수</span>
                            <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-3 rounded-sm bg-danger" />매도</span>
                            <button
                              type="button"
                              onClick={() => setTradeWindowListOpen((open) => !open)}
                              className={`seg-btn ${tradeWindowListOpen ? 'seg-btn-on' : 'seg-btn-off'}`}
                            >
                              {tradeWindowListOpen ? '내역 닫기' : '전체 내역'}
                            </button>
                          </div>
                        </div>
                        <div className="space-y-2">
                          {tradeWindowBySymbol.map((row) => {
                            const total = row.buyUsd + row.sellUsd;
                            const width = tradeWindowMaxUsd > 0 ? (total / tradeWindowMaxUsd) * 100 : 0;
                            const buyShare = total > 0 ? (row.buyUsd / total) * 100 : 0;
                            return (
                              <div key={row.symbol} className="rounded px-2 py-1.5 font-mono text-[12px] border border-white/[0.04]">
                                <div className="flex items-center justify-between gap-3">
                                  <span className="text-white font-semibold">{row.symbol.replace(/USDT$/, '')}</span>
                                  <span className="text-white">${formatUsdCompact(total)}</span>
                                </div>
                                <div className="mt-1.5 h-2 rounded-full bg-white/[0.06] overflow-hidden">
                                  <div className="flex h-full" style={{ width: `${width}%` }}>
                                    <div className="h-full bg-ok" style={{ width: `${buyShare}%` }} />
                                    <div className="h-full bg-danger" style={{ width: `${Math.max(0, 100 - buyShare)}%` }} />
                                  </div>
                                </div>
                                <div className="mt-1 flex justify-between gap-3 text-[10px] text-ink-400">
                                  <span>매수 ${formatUsdCompact(row.buyUsd)} · 매도 ${formatUsdCompact(row.sellUsd)} · {row.count.toLocaleString()}건</span>
                                  <span className={row.realized >= 0 ? 'text-ok' : 'text-danger'}>실현 {formatIncomeAmount(row.realized)}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {tradeWindowListOpen && tradeWindowRows.length > 0 && (
                      <div>
                        <div className="mb-2 flex items-center justify-between text-[10px] font-semibold text-white">
                          <span>전체 체결</span>
                          <span className="text-ink-400 font-normal">{tradeWindowRows.length.toLocaleString()}건</span>
                        </div>
                        <div className="space-y-0.5">
                          {tradeWindowRows.map((row) => (
                            <div key={`${row.symbol}-${row.id}`} className="text-sm flex justify-between items-center py-2 border-b border-white/[0.04] font-mono px-1">
                              <div className="flex flex-col min-w-0">
                                <span className="text-white font-semibold truncate">
                                  {row.symbol.replace(/USDT$/, '')}
                                  <span className={row.side === 'BUY' ? 'text-ok ml-1.5' : 'text-danger ml-1.5'}>{row.side === 'BUY' ? '매수' : '매도'}</span>
                                </span>
                                <span className="text-ink-400 text-[10px]">
                                  {formatQty(row.qty)} @ {formatTickerPrice(row.price) || row.price}
                                  {row.realizedPnl ? ` · 실현 ${formatIncomeAmount(row.realizedPnl)}` : ''}
                                </span>
                              </div>
                              <div className="text-right flex flex-col shrink-0">
                                <span className="text-white">${formatUsdCompact(row.quoteQty)}</span>
                                <span className="text-ink-400 text-[10px]">
                                  {new Date(row.time).toLocaleString()}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>,
              document.body,
            )}
          </section>

          {/* Open Orders */}
          <section className="col-span-12 md:col-span-6 xl:col-span-4 panel p-5 flex flex-col min-h-[320px]">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ListFilter size={15} className="text-warn" />
                <span className="text-sm font-semibold text-white">Open Orders</span>
                <span className="text-[10px] text-ink-400 font-mono">({openOrders.length})</span>
              </div>
              <div className="flex items-center gap-1">
                {selectedOpenOrder && (
                  <>
                    <button
                      onClick={handleLimitBuyFromSelectedOrder}
                      disabled={!!placingBuyOrderKey || !!cancellingOrderKey}
                      className="seg-btn border-ok/30 text-ok bg-ok/10"
                    >
                      매수
                    </button>
                    <button
                      onClick={handleCancelOpenOrder}
                      disabled={!!cancellingOrderKey || !!placingBuyOrderKey}
                      className="seg-btn border-danger/30 text-danger bg-danger/10"
                    >
                      취소
                    </button>
                  </>
                )}
                {openOrders.length > 5 && (
                  <button onClick={() => setExpandedOrders(!expandedOrders)} className="text-[11px] text-accent hover:underline">
                    {expandedOrders ? '접기' : '더보기'}
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 mb-3 text-[10px] font-mono">
              <div className="panel-soft p-2">
                <div className="text-ink-400">Total</div>
                <div className="text-white">${Math.round(openOrderTotals.totalNotional).toLocaleString()}</div>
              </div>
              <div className="panel-soft p-2">
                <div className="text-ok">Buy</div>
                <div className="text-ok">${Math.round(openOrderTotals.buyNotional).toLocaleString()}</div>
              </div>
              <div className="panel-soft p-2">
                <div className="text-danger">Sell</div>
                <div className="text-danger">${Math.round(openOrderTotals.sellNotional).toLocaleString()}</div>
              </div>
            </div>

            <div className={`flex-1 overflow-y-auto custom-scrollbar space-y-1 max-h-[240px]`}>
              {[...openOrders]
                .sort((a, b) => b.time - a.time)
                .slice(0, expandedOrders ? openOrders.length : 6)
                .map(order => {
                  const key = `${order.symbol}-${order.orderId}`;
                  const selected = selectedOpenOrderKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedOpenOrderKey(selected ? null : key)}
                      className={`w-full text-left px-2.5 py-2 rounded-xl border font-mono text-xs transition-colors ${
                        selected ? 'border-accent/40 bg-accent-dim' : 'border-white/[0.04] hover:border-white/10'
                      }`}
                    >
                      <div className="flex justify-between mb-0.5">
                        <span className={order.side === 'BUY' ? 'text-ok font-semibold' : 'text-danger font-semibold'}>{order.side}</span>
                        <span className="text-white">{order.symbol}</span>
                      </div>
                      <div className="flex justify-between text-ink-400 text-[10px]">
                        <span>{order.type} @ ${Number(order.price).toLocaleString(undefined, { maximumFractionDigits: 4 })}</span>
                        <span>{formatQty(order.origQty)}</span>
                      </div>
                    </button>
                  );
                })}
              {openOrders.length === 0 && <div className="py-8 text-center text-ink-400/50 text-sm italic">No open orders</div>}
            </div>
          </section>

          {/* Scenario */}
          <section className="col-span-12 lg:col-span-6 xl:col-span-4 panel p-5 flex flex-col">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <BarChart3 size={15} className="text-accent" />
                <span className="text-sm font-semibold text-white">Scenario</span>
              </div>
              <button onClick={() => setShowScenarios(!showScenarios)} className="text-[11px] text-accent hover:underline">
                {showScenarios ? '간단히' : '표 펼치기'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 mb-3">
              <div className="panel-soft p-2.5">
                <div className="text-[10px] text-ink-400">기준 노출</div>
                <div className={`text-sm font-mono tabular-nums ${scenarioView.baseExposure < 0 ? 'text-danger' : 'text-white'}`}>
                  {formatSignedUsd(scenarioView.baseExposure)}
                </div>
                <div className="mt-1 text-[10px] font-mono text-ink-500 leading-snug">
                  바이낸스 {formatSignedUsd(scenarioView.binanceCoin)}
                  {' · '}Jupiter {formatSignedUsd(scenarioView.jupiterCoin)}
                  {' · '}포지션 {formatSignedUsd(scenarioView.coinPosition)}
                </div>
              </div>
              <div className="panel-soft p-2.5">
                <div className="text-[10px] text-ink-400">청산까지</div>
                <div className={`text-sm font-mono tabular-nums ${scenarioView.liqDownPct != null && scenarioView.liqDownPct > -15 ? 'text-danger' : scenarioView.liqUpPct != null ? 'text-warn' : 'text-white'}`}>
                  {scenarioView.liqDownPct == null
                    ? scenarioView.liqUpPct == null
                      ? '−95%까지 여유'
                      : `상승 ${formatPct(scenarioView.liqUpPct)}`
                    : scenarioView.liqDownPct === 0
                      ? '현재'
                      : formatPct(scenarioView.liqDownPct)}
                  {(() => {
                    const liqPct = scenarioView.liqDownPct ?? scenarioView.liqUpPct;
                    const btc = scenarioView.refBtc;
                    if (liqPct == null || !(btc > 0)) return null;
                    const at = btc * (1 + liqPct / 100);
                    if (!(at > 0)) return null;
                    const text = Math.trunc(at).toLocaleString('en-US');
                    return <span className="ml-1.5 text-ink-300">BTC ${text}</span>;
                  })()}
                </div>
                <div className="mt-1 text-[10px] text-ink-500 leading-snug">
                  미실현 {formatSignedUsd(scenarioView.coinUpnl)} 은 포지션 마크에 포함
                </div>
              </div>
            </div>
            <AutoReducePanel />
            <p className="mb-2 text-[10px] font-mono text-ink-400 leading-snug">
              0% 잔액 {formatSignedUsd(scenarioView.balance0)}
              {' · '}이후 잔액 = 이 금액 + 기준 노출 × Δ
            </p>
            <div className="overflow-x-auto custom-scrollbar">
              <table className="w-full text-left text-[11px] font-mono">
                <thead>
                  <tr className="text-ink-400 border-b border-white/[0.06]">
                    <th className="py-2 font-medium">Δ%</th>
                    <th className="py-2 font-medium">순자산</th>
                    <th className="py-2 font-medium">Cushion</th>
                    <th className="py-2 font-medium">M.Ratio</th>
                  </tr>
                </thead>
                <tbody>
                  {(showScenarios ? scenarioResults : scenarioResults.filter((r) => r.pct % 10 === 0 || r.pct === 0)).map((row) => {
                    const liq = row.liquidated;
                    const mrText =
                      row.marginRatio >= 999 ? '≥999%' :
                      row.marginRatio >= 100 ? `${row.marginRatio.toFixed(0)}%` :
                      `${row.marginRatio.toFixed(1)}%`;
                    const cushionText = liq
                      ? '0%'
                      : `${row.cushionPercent.toFixed(1)}%`;
                    return (
                      <tr key={row.pct} className={`border-b border-white/[0.03] ${liq ? 'bg-danger/5' : ''}`}>
                        <td className="py-1.5 text-white">{row.pct > 0 ? '+' : ''}{row.pct}%</td>
                        <td className={`py-1.5 tabular-nums ${row.shownBalance < 0 ? 'text-danger' : 'text-ink-300'}`}>
                          {Math.round(row.shownBalance).toLocaleString()}
                          {liq && <span className="ml-1 text-[9px] text-danger font-semibold">LIQ</span>}
                        </td>
                        <td className={`py-1.5 tabular-nums ${liq || row.cushionPercent < 0 ? 'text-danger' : 'text-ink-300'}`}>
                          {cushionText}
                        </td>
                        <td className={`py-1.5 tabular-nums ${liq ? 'text-danger font-semibold' : 'text-ink-300'}`}>
                          {mrText}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ul className="mt-3 text-[10px] text-ink-400 space-y-1 leading-relaxed">
              <li>
                기준 노출 = 바이낸스·Jupiter 지갑의 비스테이블 코인 + 코인 선물 마크평가. 미실현은 그 마크평가 안에 있음. 스테이블·ETF·주식·금토큰과 Jupiter 대출은 빠짐
                {scenarioExcludedEtf.length > 0 ? ` · 이번 제외: ${scenarioExcludedEtf.join(', ')}` : ''}
              </li>
              <li>표시 잔액은 Binance + Jupiter다. 가격이 움직이면 이 금액에 코인 기준 노출 × Δ만 더한다. Cushion·청산은 코인 담보 할인이 들어간 마진잔고로 계산한다</li>
              <li>ETF·주식·원자재와 금토큰, 스테이블은 그 Δ에 들어가지 않는다</li>
              <li>Cushion: (마진잔고 − 유지증거금) ÷ |기준 노출| · 청산 시 0%</li>
              <li>청산까지 하락: 코인 가격이 그만큼 내리면 순자산이 유지증거금 이하가 되는 지점. 0.5% 간격, −95%까지</li>
              <li>
                담보 합 $
                {scenarioCollateral.totalWallet.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                {' '}(USD-M $
                {scenarioCollateral.futuresWallet.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                {(() => {
                  const otherExtra = scenarioCollateral.extraWallet - (scenarioCollateral.jupiterUsd || 0);
                  const parts: string[] = [];
                  if (otherExtra > 0.5) {
                    parts.push(
                      ` + 기타 $${otherExtra.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
                    );
                  }
                  if (scenarioCollateral.jupiterUsd) {
                    parts.push(
                      ` + Jupiter $${scenarioCollateral.jupiterUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
                    );
                  } else if (!jupiterPortfolio) {
                    parts.push(' · Jupiter 대기');
                  }
                  if (!parts.length && !allWalletsDetails) parts.push(' · 기타지갑 로딩/권한 대기');
                  return parts.join('');
                })()}
                )
              </li>
              <li>
                스테이블 $
                {scenarioCollateral.stableUsdt.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                {scenarioCollateral.stableAssets.length > 0
                  ? ` (${scenarioCollateral.stableAssets.join(',')})`
                  : ''}{' '}
                은 가격 충격에서 빠짐. 변동 코인 $
                {scenarioCollateral.volatileUsdt.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                {scenarioCollateral.volatileAssets.length > 0
                  ? ` (${scenarioCollateral.volatileAssets.join(',')})`
                  : ''}{' '}
                과 코인 포지션이 기준 노출
              </li>
              {scenarioCollateral.extraByWallet.length > 0 && (
                <li>
                  기타지갑:{' '}
                  {scenarioCollateral.extraByWallet
                    .map(
                      (w) =>
                        `${w.name} $${(w.stable + w.volatile).toLocaleString(undefined, { maximumFractionDigits: 0 })}`
                    )
                    .join(' · ')}
                </li>
              )}
            </ul>
          </section>

          {/* Manual + log */}
          <section className="col-span-12 lg:col-span-6 xl:col-span-4 panel p-5 flex flex-col gap-3">
            <div className="metric-label flex items-center gap-1.5"><Settings size={11} /> Manual order</div>
            <div className="flex flex-wrap gap-2">
              <select
                value={heldSymbols.includes(manualOrderSymbol) ? manualOrderSymbol : (heldSymbols[0] || '')}
                onChange={e => setManualOrderSymbol(e.target.value)}
                disabled={heldSymbols.length === 0}
                className="flex-1 min-w-[140px] bg-ink-950 border border-white/[0.08] rounded-lg px-2 py-2 text-sm font-mono text-white outline-none focus:border-accent/40 disabled:opacity-50"
              >
                {heldSymbols.length === 0 ? (
                  <option value="">보유 종목 없음</option>
                ) : heldSymbols.map(symbol => (
                  <option key={symbol} value={symbol}>{symbol}</option>
                ))}
              </select>
              <select
                value={manualOrderSide}
                onChange={e => setManualOrderSide(e.target.value as 'BUY' | 'SELL')}
                className="bg-ink-950 border border-white/[0.08] rounded-lg px-2 py-2 text-sm font-mono text-white"
              >
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </select>
              <input
                value={manualOrderQty}
                onChange={e => setManualOrderQty(e.target.value)}
                className="w-24 bg-ink-950 border border-white/[0.08] rounded-lg px-3 py-2 text-sm font-mono text-white outline-none focus:border-accent/40"
                placeholder="Qty"
              />
              <input
                value={manualOrderPrice}
                onChange={e => setManualOrderPrice(e.target.value)}
                className="w-28 bg-ink-950 border border-white/[0.08] rounded-lg px-3 py-2 text-sm font-mono text-white outline-none focus:border-accent/40"
                placeholder="Price (빈칸=1호가)"
                inputMode="decimal"
              />
              <button
                onClick={executeManualOrder}
                disabled={submittingManualOrder || !heldSymbols.includes(manualOrderSymbol)}
                className="px-4 py-2 rounded-lg bg-accent text-ink-950 text-xs font-semibold disabled:opacity-50"
              >
                {submittingManualOrder ? '…' : 'Execute'}
              </button>
            </div>
            <div className="panel-soft p-3 max-h-[120px] overflow-y-auto custom-scrollbar font-mono text-[10px] text-ink-400 space-y-1">
              {debugLog.length === 0 ? (
                <span className="italic opacity-60">Log empty</span>
              ) : (
                debugLog.map((log, i) => (
                  <div key={i}><span className="text-ink-600">{log.time}</span> {log.msg}</div>
                ))
              )}
            </div>
          </section>
        </div>

        {/* AI chat — viewport bottom-right */}
        <div className="fixed bottom-4 right-4 z-50 w-[min(360px,calc(100vw-1.5rem))] panel shadow-2xl shadow-black/40 border-accent/20 overflow-hidden flex flex-col max-h-[min(520px,70vh)]">
          <div className="px-3.5 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2 bg-ink-950/60">
            <p className="text-ink-400 text-xs leading-snug truncate">
              <span className="text-accent font-semibold">AI</span>
              <span className="text-ink-600"> · </span>
              <span className="text-ink-300">{aiProvider}</span>
              <span className="text-ink-600"> · </span>
              <span className="text-white font-mono">{activeSymbol}</span>
            </p>
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={runAnalysis}
                disabled={isAnalysing}
                className="p-1.5 rounded-lg hover:bg-white/5 text-accent disabled:opacity-50"
                title={`Re-scan ${activeSymbol}`}
              >
                {isAnalysing ? <RefreshCw size={13} className="animate-spin" /> : <Zap size={13} />}
              </button>
              <button
                onClick={() => setAiChatOpen(o => !o)}
                className="px-2 py-1 rounded-lg text-[10px] text-ink-400 hover:text-white hover:bg-white/5"
              >
                {aiChatOpen ? '접기' : '펼치기'}
              </button>
            </div>
          </div>

          {aiChatOpen && (
            <>
              {activeInsight && (
                <div className="px-3.5 pt-2 text-[10px] text-ink-400 italic line-clamp-2 border-b border-white/[0.04] pb-2">
                  “{activeInsight.sentiment}”
                </div>
              )}
              <div
                ref={aiChatListRef}
                className="flex-1 min-h-[180px] max-h-[280px] overflow-y-auto custom-scrollbar px-3 py-2 space-y-2"
              >
                {aiChatMessages.length === 0 && (
                  <div className="text-[11px] text-ink-400 leading-relaxed py-6 text-center">
                    질문을 입력해 채팅하세요.
                    <br />
                    <span className="text-ink-600">예: 지금 포지션 리스크 요약해줘</span>
                  </div>
                )}
                {aiChatMessages.map((m, i) => (
                  <div
                    key={i}
                    className={`text-[11px] leading-relaxed rounded-xl px-2.5 py-2 max-w-[92%] whitespace-pre-wrap break-words ${
                      m.role === 'user'
                        ? 'ml-auto bg-accent/15 text-ink-200 border border-accent/20'
                        : 'mr-auto bg-ink-950/80 text-ink-300 border border-white/[0.06]'
                    }`}
                  >
                    {m.content}
                  </div>
                ))}
                {aiChatBusy && (
                  <div className="text-[10px] text-ink-500 px-1">응답 생성 중…</div>
                )}
              </div>
              <form
                className="p-2.5 border-t border-white/[0.06] flex gap-2"
                onSubmit={e => {
                  e.preventDefault();
                  void sendAiChatMessage();
                }}
              >
                <input
                  value={aiChatInput}
                  onChange={e => setAiChatInput(e.target.value)}
                  disabled={aiChatBusy}
                  placeholder="메시지 입력…"
                  className="flex-1 min-w-0 bg-ink-950 border border-white/[0.08] focus:border-accent/40 outline-none rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={aiChatBusy || !aiChatInput.trim()}
                  className="px-3 py-2 rounded-xl bg-accent text-ink-950 text-xs font-semibold disabled:opacity-40 shrink-0"
                >
                  전송
                </button>
              </form>
            </>
          )}
        </div>

        {bulkOrderResults && createPortal(
          (() => {
            const okCount = bulkOrderResults.filter(r => r.status === 'success').length;
            const failCount = bulkOrderResults.filter(r => r.status === 'fail').length;
            const headline = failCount === 0 ? '주문 성공' : okCount === 0 ? '주문 실패' : '일부 주문 실패';
            const rowAmount = (res: { quantity: string; price?: string }) => {
              const qty = parseFloat(res.quantity);
              const px = parseFloat(res.price || '');
              if (!(qty > 0) || !(px > 0)) return null;
              return qty * px;
            };
            const successAmount = bulkOrderResults.reduce((sum, res) => {
              if (res.status !== 'success') return sum;
              return sum + (rowAmount(res) || 0);
            }, 0);
            return (
              <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-ink-950/80 backdrop-blur-sm">
                <div className="panel max-w-3xl w-full p-6 overflow-hidden flex flex-col max-h-[80vh] shadow-2xl">
                  <div className="flex items-start justify-between mb-4 gap-3">
                    <div>
                      <h2 className={`text-xl font-semibold ${failCount === 0 ? 'text-ok' : 'text-danger'}`}>{headline}</h2>
                      <p className="mt-1 text-sm font-mono text-ink-300">
                        <span className="text-ok">성공 {okCount}건</span>
                        <span className="text-ink-600"> · </span>
                        <span className="text-danger">실패 {failCount}건</span>
                        <span className="text-ink-600"> · </span>
                        <span>총 {bulkOrderResults.length}건</span>
                        <span className="text-ink-600"> · </span>
                        <span className="text-white">성공 금액 ${formatUsdCompact(successAmount)}</span>
                        {usdKrwRate != null && Number.isFinite(usdKrwRate) ? (
                          <span className="text-ink-400"> (₩{formatUsdCompact(successAmount * usdKrwRate)})</span>
                        ) : null}
                      </p>
                    </div>
                    <button onClick={() => setBulkOrderResults(null)} className="p-2 hover:bg-white/5 rounded-lg text-ink-400">
                      <X size={18} />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto custom-scrollbar border border-white/[0.06] rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-ink-950/80 sticky top-0">
                        <tr>
                          <th className="px-4 py-3 text-ink-400 font-medium">종목</th>
                          <th className="px-4 py-3 text-ink-400 font-medium">방향</th>
                          <th className="px-4 py-3 text-ink-400 font-medium">수량</th>
                          <th className="px-4 py-3 text-ink-400 font-medium">결과</th>
                          <th className="px-4 py-3 text-ink-400 font-medium">내용</th>
                          <th className="px-4 py-3 text-ink-400 font-medium text-right">금액</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.04]">
                        {bulkOrderResults.map((res, i) => (
                          <tr key={i}>
                            <td className="px-4 py-2.5 text-white font-semibold">{res.symbol}</td>
                            <td className="px-4 py-2.5">
                              <span className={`px-2 py-0.5 rounded text-[9px] font-bold ${res.side === 'BUY' ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>{res.side === 'BUY' ? '롱' : '숏'}</span>
                            </td>
                            <td className="px-4 py-2.5 font-mono">{res.quantity}</td>
                            <td className="px-4 py-2.5">
                              {res.status === 'success' ? (
                                <span className="text-ok font-semibold text-[10px]">성공</span>
                              ) : (
                                <span className="text-danger font-semibold text-[10px]">실패</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-ink-400 truncate max-w-[200px]" title={res.error}>{res.error || '—'}</td>
                            <td className="px-4 py-2.5 font-mono text-right text-white">
                              {(() => {
                                const amt = rowAmount(res);
                                if (amt == null) return '—';
                                return (
                                  <>
                                    ${formatUsdCompact(amt)}
                                    {usdKrwRate != null && Number.isFinite(usdKrwRate) ? (
                                      <span className="block text-[10px] text-ink-400">₩{formatUsdCompact(amt * usdKrwRate)}</span>
                                    ) : null}
                                  </>
                                );
                              })()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-4 flex justify-end">
                    <button onClick={() => setBulkOrderResults(null)} className="px-6 py-2 bg-accent text-ink-950 text-xs font-semibold rounded-lg">닫기</button>
                  </div>
                </div>
              </div>
            );
          })(),
          document.body
        )}
        <AnimatePresence>
          {showLimitBuyForm && selectedOpenOrder && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-ink-950/80 backdrop-blur-sm"
            >
              <motion.div
                initial={{ scale: 0.96, y: 12 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.96, y: 12 }}
                className="w-full max-w-md panel overflow-hidden"
              >
                <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
                  <div>
                    <div className="metric-label text-ok">Limit buy</div>
                    <div className="text-xl font-semibold text-white mt-1">{selectedOpenOrder.symbol}</div>
                  </div>
                  <button onClick={() => setShowLimitBuyForm(false)} disabled={!!placingBuyOrderKey} className="p-2 rounded-lg text-ink-400 hover:text-white hover:bg-white/5">
                    <X size={18} />
                  </button>
                </div>
                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-2">
                      <span className="metric-label">Price</span>
                      <input autoFocus type="number" inputMode="decimal" value={limitBuyPrice} onChange={e => setLimitBuyPrice(e.target.value)}
                        className="w-full bg-ink-950 border border-white/[0.08] focus:border-ok/50 outline-none rounded-xl px-4 py-3 text-white font-mono text-sm" />
                    </label>
                    <label className="space-y-2">
                      <span className="metric-label">Qty</span>
                      <input type="number" inputMode="decimal" value={limitBuyQty} onChange={e => setLimitBuyQty(e.target.value)}
                        className="w-full bg-ink-950 border border-white/[0.08] focus:border-ok/50 outline-none rounded-xl px-4 py-3 text-white font-mono text-sm" />
                    </label>
                  </div>
                  <div className="panel-soft p-4 font-mono text-xs flex justify-between">
                    <span className="text-ink-400">Notional</span>
                    <span className="text-white font-semibold">${((parseFloat(limitBuyPrice) || 0) * (parseFloat(limitBuyQty) || 0)).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  </div>
                  <div className="flex gap-3">
                    <button onClick={() => setShowLimitBuyForm(false)} disabled={!!placingBuyOrderKey} className="flex-1 py-3 rounded-xl border border-white/[0.08] text-ink-300 text-xs font-semibold">닫기</button>
                    <button onClick={submitLimitBuyOrder} disabled={!!placingBuyOrderKey} className="flex-1 py-3 rounded-xl bg-ok text-ink-950 text-xs font-semibold disabled:opacity-40">
                      {placingBuyOrderKey ? '주문중…' : '지정가 매수'}
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
          {error && positions.length === 0 && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-ink-950/80 backdrop-blur-sm"
              onClick={dismissError}
            >
              <div
                className="panel border-danger/30 max-w-lg w-full p-6"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="flex items-center gap-3 text-danger">
                    <ShieldAlert size={24} />
                    <h2 className="text-lg font-semibold">
                      {isRateLimitError(error) ? '요청 제한 (일시)' : 'API 연결 오류'}
                    </h2>
                  </div>
                  <button
                    onClick={dismissError}
                    className="p-1.5 rounded-lg text-ink-400 hover:text-white hover:bg-white/5"
                  >
                    <X size={16} />
                  </button>
                </div>
                <code className="block bg-ink-950 p-3 rounded-xl border border-danger/20 text-xs text-danger/90 break-all mb-4 leading-relaxed">{error}</code>
                {isRateLimitError(error) ? (
                  <p className="text-sm text-ink-300 mb-4 leading-relaxed">
                    짧은 시간 요청이 많아 Binance가 일시 차단했습니다. 표시된 시각까지 기다린 뒤 재시도하세요.
                    (Trusted IP 문제와는 별개입니다.)
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-ink-300 mb-2">Futures 권한 · Trusted IP에 서버 IP 등록을 확인하세요.</p>
                    <div className="flex items-center gap-2 panel-soft p-3 mb-4">
                      <code className="text-accent font-mono text-base flex-1 select-all">{serverIp || '—'}</code>
                      <button
                        onClick={() => {
                          const ip = serverIp || '';
                          if (ip) {
                            navigator.clipboard.writeText(ip);
                            alert(`${ip} 복사됨`);
                          }
                        }}
                        className="px-3 py-2 rounded-lg bg-accent text-ink-950 text-xs font-semibold"
                      >
                        IP 복사
                      </button>
                    </div>
                  </>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={dismissError}
                    className="flex-1 py-3 rounded-xl border border-white/[0.08] text-sm font-semibold text-ink-300"
                  >
                    닫기
                  </button>
                  <button
                    onClick={() => { refreshAll(); }}
                    className="flex-1 py-3 rounded-xl bg-accent text-ink-950 text-sm font-semibold flex items-center justify-center gap-2"
                  >
                    <RefreshCw size={14} className={isAnalysing ? 'animate-spin' : ''} /> 재시도
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
