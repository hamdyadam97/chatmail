/**
 * أدوات العرض لـ«متابعة الفروع»: رسم زمني، جدول تفاعلي، تلميحات، وأرقام متحركة.
 * SVG وHTML بس، من غير مكتبات. كل الأرقام جاية من الـAPI زي ما هي، والزمن في
 * الرسوم من اليمين (الأقدم) للشمال (الأحدث). الحركة بتقف مع prefers-reduced-motion.
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, CircleDashed, Minus, Radio, Search, ShieldAlert, X, type LucideIcon } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Card } from '../../shared/ui';
import { branchMeetingsApi, STATUS_LABEL, type CardStatus } from './api';

// --- الحركة ---------------------------------------------------------------------

export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * رقم بيعدّ لحد قيمته في نص ثانية. النص المكتوب في الصفحة هو القيمة الحقيقية من أول
 * لحظة (قارئ الشاشة والنسخ والطباعة)، والعدّ مرسوم فوقه بـ::before لحد ما يخلص.
 */
export function AnimatedNumber({ value, format }: { value: number | null; format: (v: number | null) => string }) {
  const el = useRef<HTMLElement>(null);
  const from = useRef(0);
  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    if (value === null || reducedMotion() || document.hidden) {
      from.current = value ?? 0;
      return;
    }
    const start = performance.now();
    const base = from.current;
    let frame = 0;
    const paint = (now: number) => {
      const t = Math.min(1, Math.max(0, now - start) / 550);
      from.current = base + (value - base) * (1 - (1 - t) ** 3);
      if (t < 1) {
        node.dataset.count = format(Math.round(from.current));
        frame = requestAnimationFrame(paint);
      } else {
        delete node.dataset.count;
      }
    };
    paint(start);
    return () => {
      cancelAnimationFrame(frame);
      delete node.dataset.count;
    };
    // format دالة عرض ثابتة المعنى؛ العدّ بيبدأ مع تغيّر القيمة بس.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return <bdi ref={el} className="bf-num tabular-nums">{format(value)}</bdi>;
}

// --- التلميحات --------------------------------------------------------------------

type TipState = { x: number; y: number; content: ReactNode } | null;
const TipContext = createContext<(s: TipState) => void>(() => undefined);

export function TipLayer({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<TipState>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!tip || !box.current) return;
    const { width, height } = box.current.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(window.innerWidth - width - 8, tip.x - width / 2)),
      top: tip.y - height - 12 < 8 ? tip.y + 18 : tip.y - height - 12,
    });
  }, [tip]);
  return (
    <TipContext.Provider value={setTip}>
      {children}
      {tip && (
        <div ref={box} role="tooltip" style={pos} className="pointer-events-none fixed z-50 max-w-xs rounded-lg bg-primary-900 px-3 py-2 text-xs leading-5 text-white shadow-lg print:hidden">
          {tip.content}
        </div>
      )}
    </TipContext.Provider>
  );
}

/** خصائص العنصر اللي عليه تلميح: بالماوس وبالتنقل من الكيبورد. */
export function useTip() {
  const set = useContext(TipContext);
  useEffect(() => () => set(null), [set]);
  return useCallback(
    (content: ReactNode) => ({
      onPointerMove: (e: React.PointerEvent) => e.pointerType !== 'touch' && set({ x: e.clientX, y: e.clientY, content }),
      onPointerLeave: () => set(null),
      onFocus: (e: React.FocusEvent) => {
        const r = e.currentTarget.getBoundingClientRect();
        set({ x: r.left + r.width / 2, y: r.top, content });
      },
      onBlur: () => set(null),
    }),
    [set],
  );
}

// --- ألوان الفروع والحالات -----------------------------------------------------------

/** ثلاثة ألوان متحقق من تمييزها لعمى الألوان؛ الفرع الرابع وما بعده رمادي باسمه عليه. */
const BRANCH_COLORS = ['#4a4596', '#0e9aa7', '#a8541a'];
const OTHER_BRANCH = '#78715f';

/** لون الفرع ثابت في كل الشاشات (بترتيب الاسم، مش بترتيب الأداء). */
export function useBranchColor(): (id: string) => string {
  const { data } = useQuery({ queryKey: ['branch-meetings', 'today'], queryFn: branchMeetingsApi.today });
  return useMemo(() => {
    const ids = [...(data?.cards ?? [])].sort((a, b) => `${a.branch.institute}${a.branch.name}`.localeCompare(`${b.branch.institute}${b.branch.name}`, 'ar')).map((c) => c.branch.id);
    return (id: string) => BRANCH_COLORS[ids.indexOf(id)] ?? OTHER_BRANCH;
  }, [data]);
}

export const STATUS_MARK: Record<CardStatus, { fill: string; soft: string; icon: LucideIcon }> = {
  not_started: { fill: 'bg-gray-300', soft: 'bg-gray-100 text-gray-700', icon: CircleDashed },
  open: { fill: 'bg-sky-600', soft: 'bg-sky-100 text-sky-800', icon: Radio },
  held: { fill: 'bg-emerald-700', soft: 'bg-emerald-100 text-emerald-800', icon: Check },
  partial: { fill: 'bg-amber-400 !text-amber-950', soft: 'bg-amber-100 text-amber-900', icon: CircleDashed },
  weak: { fill: 'bg-orange-700', soft: 'bg-orange-100 text-orange-900', icon: ShieldAlert },
  missed: { fill: 'bg-red-700', soft: 'bg-red-100 text-red-800', icon: X },
  exempt: { fill: 'bg-gray-500', soft: 'bg-gray-100 text-gray-600', icon: Minus },
};

export function StatusLegend({ only }: { only: CardStatus[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600" aria-label="معنى الألوان">
      {only.map((s) => {
        const { fill, icon: Icon } = STATUS_MARK[s];
        return (
          <li key={s} className="flex items-center gap-1.5">
            <span className={cn('flex h-4 w-4 items-center justify-center rounded text-white', fill)}>
              <Icon className="h-3 w-3" />
            </span>
            {s === 'exempt' ? 'معفى' : STATUS_LABEL[s]}
          </li>
        );
      })}
    </ul>
  );
}

// --- عناصر صغيرة ---------------------------------------------------------------------

export function Change({ d, unit = 'نقطة' }: { d: number | null | undefined; unit?: string }) {
  if (d == null) return <span className="text-xs text-gray-500">—</span>;
  const Icon = d >= 0.5 ? ArrowUp : d <= -0.5 ? ArrowDown : Minus;
  const word = d >= 0.5 ? 'زاد' : d <= -0.5 ? 'نزل' : 'ثابت';
  const n = Math.abs(Math.round(d * 10) / 10);
  return (
    <span className={cn('inline-flex items-center gap-0.5 whitespace-nowrap text-xs font-medium', d >= 0.5 ? 'text-emerald-700' : d <= -0.5 ? 'text-red-700' : 'text-gray-500')}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      <span className="sr-only">{word}</span>
      {word === 'ثابت' ? 'ثابت' : <bdi>{n}</bdi>}
      {word !== 'ثابت' && <span className="sr-only">{unit}</span>}
    </span>
  );
}

export function Segmented<K extends string>({ value, options, onChange, label }: { value: K; options: Array<[K, string]>; onChange: (k: K) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-lg bg-gray-100 p-0.5 print:hidden">
      {options.map(([k, text]) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onChange(k)}
          className={cn(
            'shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
            value === k ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600 hover:text-gray-900',
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** حلقة نسبة، والرقم في النص. */
export function Ring({ value, color, size = 112, children }: { value: number | null; color: string; size?: number; children: ReactNode }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, value ?? 0));
  const [on, setOn] = useState(reducedMotion());
  useEffect(() => {
    const f = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(f);
  }, []);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="50" cy="50" r={r} fill="none" stroke="#e3ded3" strokeWidth="8" />
        <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - (on ? v : 0) / 100)} className="bf-ease" opacity={v ? 1 : 0} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export function toneHex(v: number | null, line = 60): string {
  if (v === null) return '#78715f';
  return v >= 85 ? '#047857' : v >= line ? '#b45309' : '#b91c1c';
}

/** شريط نسبة أفقي، ومعاه علامة هدف أو قيمة سابقة لو موجودة. */
export function Bar({ value, color, mark, height = 8 }: { value: number | null; color: string; mark?: number | null; height?: number }) {
  return (
    <div className="relative w-full rounded-full bg-gray-100" style={{ height }} aria-hidden="true">
      <div className="bf-grow h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%`, background: color }} />
      {mark != null && <span className="absolute -bottom-1 -top-1 w-0.5 rounded bg-gray-800" style={{ insetInlineStart: `calc(${Math.max(0, Math.min(100, mark))}% - 1px)` }} />}
    </div>
  );
}

export function Sparkline({ values, color, label }: { values: Array<number | null>; color: string; label: string }) {
  const known = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (known.length < 2) return <span className="text-xs text-gray-500">أسبوع واحد بس</span>;
  const W = 120;
  const H = 32;
  const x = (i: number) => W - 5 - (i / Math.max(1, values.length - 1)) * (W - 10);
  const lo = Math.min(...known.map((p) => p[1]));
  const hi = Math.max(...known.map((p) => p[1]));
  const y = (v: number) => H - 5 - ((v - lo) / Math.max(1, hi - lo)) * (H - 10);
  const last = known[known.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-8 w-28" role="img" aria-label={label}>
      <path d={known.map(([i, v], n) => `${n ? 'L' : 'M'}${x(i)} ${y(v)}`).join('')} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" pathLength={1} className="bf-draw" />
      <circle cx={x(last[0])} cy={y(last[1])} r="4" fill={color} stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

// --- الرسم الزمني ----------------------------------------------------------------------

export interface TrendSeries {
  id: string;
  name: string;
  color: string;
  values: Array<number | null>;
}

export function TrendChart({ labels, series, line, selected, onPick, height = 260, label }: {
  labels: string[];
  series: TrendSeries[];
  /** حد مرجعي (زي حد التنبيه). */
  line?: { value: number; label: string };
  selected?: number;
  onPick?: (i: number) => void;
  height?: number;
  label: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [at, setAt] = useState<number | null>(null);
  const clip = useId();
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = labels.length;
  const pad = { top: 14, bottom: 26, right: 34, left: width < 480 ? 34 : 96 };
  const inner = width - pad.left - pad.right;
  const x = (i: number) => width - pad.right - (n < 2 ? inner / 2 : (i / (n - 1)) * inner);
  const y = (v: number) => pad.top + (1 - v / 100) * (height - pad.top - pad.bottom);
  const nearest = (clientX: number) => {
    const r = wrap.current!.getBoundingClientRect();
    const px = clientX - r.left;
    let best = 0;
    for (let i = 1; i < n; i += 1) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    return best;
  };
  // أسماء الفروع عند آخر نقطة، متباعدة عشان ما تركبش على بعض.
  const ends = series
    .map((s) => {
      let i = n - 1;
      while (i >= 0 && s.values[i] === null) i -= 1;
      return i < 0 ? null : { s, i, y: y(s.values[i] as number) };
    })
    .filter((e): e is { s: TrendSeries; i: number; y: number } => e !== null)
    .sort((a, b) => a.y - b.y);
  const placed: number[] = [];
  ends.forEach((e, k) => placed.push(k ? Math.max(e.y, placed[k - 1] + 16) : e.y));
  const over = placed.length ? Math.max(0, placed[placed.length - 1] - (height - pad.bottom)) : 0;
  const every = Math.ceil(n / Math.max(2, Math.floor(inner / 72)));
  return (
    <div>
      <div
        ref={wrap}
        className={cn('relative rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', onPick && 'cursor-pointer')}
        tabIndex={0}
        role="group"
        aria-label={`${label}. السهمين يمين وشمال للتنقل${onPick ? '، وEnter للاختيار' : ''}.`}
        onPointerMove={(e) => setAt(nearest(e.clientX))}
        onPointerLeave={() => setAt(null)}
        onClick={(e) => onPick?.(nearest(e.clientX))}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            setAt((i) => Math.max(0, Math.min(n - 1, (i ?? n - 1) + (i === null ? 0 : e.key === 'ArrowLeft' ? 1 : -1))));
          } else if (e.key === 'Enter' && at !== null) onPick?.(at);
        }}
      >
        <svg width={width} height={height} className="block max-w-full" aria-hidden="true">
          {[0, 25, 50, 75, 100].map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} stroke="#efece4" />
              <text x={width - pad.right + 6} y={y(v) + 4} fontSize="11" fill="#78715f" direction="ltr">{v}</text>
            </g>
          ))}
          {selected !== undefined && selected >= 0 && <rect x={x(selected) - 14} width="28" y={pad.top - 8} height={height - pad.top - pad.bottom + 12} rx="8" fill="#f1f0f8" />}
          {line && (
            <g>
              <line x1={pad.left} x2={width - pad.right} y1={y(line.value)} y2={y(line.value)} stroke="#a39c8e" strokeDasharray="4 4" />
              <text x={width - pad.right - 4} y={y(line.value) - 5} fontSize="11" fill="#5e584d" textAnchor="start" direction="rtl">{line.label}</text>
            </g>
          )}
          {labels.map((l, i) => (i % every === (n - 1) % every ? <text key={l} x={x(i)} y={height - 8} fontSize="11" fill="#78715f" textAnchor="middle">{l}</text> : null))}
          {at !== null && <line x1={x(at)} x2={x(at)} y1={pad.top} y2={height - pad.bottom} stroke="#a39c8e" />}
          <g id={clip}>
            {series.map((s) => {
              let pen = false;
              const d = s.values.map((v, i) => { if (v === null) { pen = false; return ''; } const cmd = `${pen ? 'L' : 'M'}${x(i)} ${y(v)}`; pen = true; return cmd; }).join('');
              return (
                <g key={s.id}>
                  <path d={d} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" pathLength={1} className="bf-draw" />
                  {s.values.map((v, i) => (v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={at === i ? 6 : 4} fill={s.color} stroke="#fff" strokeWidth="2" className="bf-ease" />))}
                </g>
              );
            })}
          </g>
          {width >= 480 && ends.map((e, k) => (
            <text key={e.s.id} x={x(e.i) - 12} y={placed[k] - over + 4} fontSize="12" fontWeight="500" fill="#2f2c26" textAnchor="end" direction="ltr">
              {e.s.name}
            </text>
          ))}
        </svg>
        {at !== null && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-[9rem] rounded-lg bg-primary-900 px-3 py-2 text-xs text-white shadow-lg"
            style={x(at) > width / 2 ? { left: Math.max(0, x(at) - 170) } : { left: x(at) + 14 }}
          >
            <p className="mb-1 text-white/70">{labels[at]}</p>
            {series.map((s) => (
              <p key={s.id} className="flex items-center gap-2 leading-5">
                <span className="h-0.5 w-3 rounded ring-1 ring-white/30" style={{ background: s.color }} />
                <span className="font-semibold tabular-nums"><bdi>{s.values[at] === null ? '—' : `${s.values[at]}%`}</bdi></span>
                <span className="text-white/70">{s.name}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead><tr><th>الفترة</th>{series.map((s) => <th key={s.id}>{s.name}</th>)}</tr></thead>
        <tbody>{labels.map((l, i) => <tr key={l}><th>{l}</th>{series.map((s) => <td key={s.id}>{s.values[i] ?? 'لا يوجد'}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** مفتاح الفروع، وبيشتغل كفلتر: كل فرع بيتخفي ويظهر، وواحد على الأقل بيفضل. */
export function BranchToggles({ items, hidden, onToggle }: { items: Array<{ id: string; name: string; color: string }>; hidden: Set<string>; onToggle: (id: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="الفروع الظاهرة">
      {items.map((b) => (
        <button
          key={b.id}
          type="button"
          aria-pressed={!hidden.has(b.id)}
          disabled={!hidden.has(b.id) && items.length - hidden.size <= 1}
          onClick={() => onToggle(b.id)}
          className={cn('flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors', hidden.has(b.id) ? 'border-gray-200 text-gray-500 line-through' : 'border-gray-300 bg-white text-gray-800 hover:border-gray-400')}
        >
          <span className="h-0.5 w-4 rounded" style={{ background: hidden.has(b.id) ? '#cfc8ba' : b.color }} />
          {b.name}
        </button>
      ))}
    </div>
  );
}

export function useHidden(): [Set<string>, (id: string) => void] {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  return [hidden, (id) => setHidden((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; })];
}

// --- الجدول التفاعلي ----------------------------------------------------------------------

export interface Column<R> {
  key: string;
  label: string;
  cell: (r: R) => ReactNode;
  /** بيخلي العمود قابل للفرز. */
  sort?: (r: R) => number | string | null;
  start?: boolean;
  screenOnly?: boolean;
}

export function DataTable<R>({ rows, columns, rowKey, search, searchLabel, initial, rowProps, note, tools }: {
  rows: R[];
  columns: Array<Column<R>>;
  rowKey: (r: R) => string;
  search?: (r: R) => string;
  searchLabel?: string;
  initial?: { key: string; desc: boolean };
  rowProps?: (r: R) => Record<string, string>;
  note?: ReactNode;
  tools?: ReactNode;
}) {
  const [sort, setSort] = useState(initial ?? null);
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const needle = q.trim();
    const list = needle && search ? rows.filter((r) => search(r).includes(needle)) : [...rows];
    const by = sort && columns.find((c) => c.key === sort.key)?.sort;
    if (by) {
      list.sort((a, b) => {
        const x = by(a);
        const y = by(b);
        if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1; // الفاضي دايمًا في الآخر
        const c = typeof x === 'string' ? x.localeCompare(String(y), 'ar') : x - Number(y);
        return sort!.desc ? -c : c;
      });
    }
    return list;
  }, [rows, columns, sort, q, search]);
  return (
    <Card className="overflow-hidden">
      {(search || tools) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 p-3 print:hidden">
          {search && (
            <label className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-2 h-4 w-4 text-gray-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchLabel} aria-label={searchLabel} className="h-8 w-52 max-w-full rounded-lg border border-gray-300 bg-white pe-2 ps-8 text-sm focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-100" />
            </label>
          )}
          {tools}
        </div>
      )}
      <div className="relative overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-600">
            <tr>
              {columns.map((c) => {
                const active = sort?.key === c.key;
                const Icon = active && !sort!.desc ? ChevronUp : ChevronDown;
                return (
                  <th key={c.key} aria-sort={active ? (sort!.desc ? 'descending' : 'ascending') : undefined} className={cn('whitespace-nowrap px-3 py-2 font-medium', c.start ? 'text-start' : 'text-center', c.screenOnly && 'print:hidden')}>
                    {c.sort ? (
                      <button type="button" onClick={() => setSort({ key: c.key, desc: active ? !sort!.desc : !c.start })} className={cn('group inline-flex items-center gap-1 rounded hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', active && 'text-primary-700')}>
                        {c.label}
                        <Icon className={cn('h-3.5 w-3.5 print:hidden', active ? '' : 'opacity-30 group-hover:opacity-100')} />
                      </button>
                    ) : c.label}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {shown.map((r) => (
              <tr key={rowKey(r)} className="transition-colors hover:bg-gray-50" {...rowProps?.(r)}>
                {columns.map((c) => (
                  <td key={c.key} className={cn('px-3 py-3', c.start ? 'text-start' : 'text-center', c.screenOnly && 'print:hidden')}>{c.cell(r)}</td>
                ))}
              </tr>
            ))}
            {!shown.length && (
              <tr><td colSpan={columns.length} className="px-3 py-6 text-center text-gray-500">مفيش نتائج للبحث ده.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {note && <p className="border-t border-gray-100 p-3 text-xs text-gray-500">{note}</p>}
    </Card>
  );
}

// --- خط زمني للأحداث --------------------------------------------------------------------------

export interface TimelineEvent {
  key: string;
  when: string;
  title: ReactNode;
  note?: ReactNode;
  dot: string;
  icon: LucideIcon;
}

export function Timeline({ events }: { events: TimelineEvent[] }) {
  return (
    <ol className="relative space-y-4 before:absolute before:bottom-3 before:start-[13px] before:top-3 before:w-px before:bg-gray-200">
      {events.map((e, i) => (
        <li key={e.key} className="bf-rise relative flex gap-3" style={{ animationDelay: `${Math.min(i, 8) * 35}ms` }}>
          <span className={cn('z-[1] flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white ring-4 ring-white', e.dot)}>
            <e.icon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1 pt-0.5 text-sm">
            <div className="text-gray-900">{e.title}</div>
            <div className="text-xs text-gray-500">{e.when}{e.note && <> · {e.note}</>}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** عناوين جانبية بتتبع مكان القراءة، لصفحات طويلة. */
export function SectionNav({ items, label }: { items: Array<{ id: string; label: string; end?: ReactNode }>; label: string }) {
  const [active, setActive] = useState(items[0]?.id);
  const ids = items.map((i) => i.id).join('|');
  useEffect(() => {
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = ids.split('|').find((id) => seen.get(id));
        if (first) setActive(first);
      },
      { rootMargin: '-10% 0px -60% 0px' },
    );
    for (const id of ids.split('|')) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [ids]);
  return (
    <nav aria-label={label} className="sticky top-0 z-20 -mx-1 flex gap-1 overflow-x-auto bg-gray-50 px-1 py-2 lg:flex-col lg:overflow-visible lg:py-0 print:hidden">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          aria-current={active === i.id ? 'true' : undefined}
          onClick={() => document.getElementById(i.id)?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' })}
          className={cn('flex shrink-0 items-center justify-between gap-3 rounded-lg px-3 py-2 text-start text-sm transition-colors', active === i.id ? 'bg-primary-100 font-medium text-primary-800' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900')}
        >
          <span>{i.label}</span>
          {i.end}
        </button>
      ))}
    </nav>
  );
}
