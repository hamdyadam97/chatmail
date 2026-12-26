/**
 * «قارن الفترات والفروع» — للمدير التنفيذي ومدير النظام. تختار أسابيع أو شهور
 * (الأسبوع ده واللي فات، الشهر ده واللي فات، أو شهور بعينها) وفرع أو أكتر،
 * والأرقام تترسم من بياناتنا على طول. «حلّل بالذكاء الاصطناعي» بيكتب المقارنة
 * ويختار الرسومات اللي تحكي القصة — والأرقام اللي في الرسم من عندنا مش منه.
 */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, BarChart3, Minus, Printer, Sparkles } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { Bar, Segmented, TrendChart, useBranchColor } from './viz';
import { branchMeetingsApi, compareApi, type CompareChart, type CompareData, type CompareKind, type CompareResult, type Comparison } from './api';
import { saturdayOf, shiftWeek, shortDay } from './time';
import { monthLabel, pctText, shiftMonth, thisMonth, TrialBadge } from './wka';

const MAX_PERIODS = 6;
const RAMP = ['#c8c5e3', '#a4a0cf', '#7b76b5', '#57529a', '#3e3a80', '#28255f'];
/** مؤشرات الأقل فيها أحسن. */
const LOWER_BETTER = new Set(['missed', 'warnings', 'head_absences']);

/** لون الفترة: نفس اللون من فاتح (الأقدم) لغامق (الأحدث). */
function periodColors(n: number): string[] {
  if (n === 1) return [RAMP[5]];
  return Array.from({ length: n }, (_, i) => RAMP[Math.round(1 + (i * 4) / (n - 1))]);
}

export function periodLabel(kind: CompareKind, key: string): string {
  return kind === 'weeks' ? `أسبوع ${shortDay(key)}` : monthLabel(key);
}

function fmt(v: number | null | undefined, unit: string): string {
  if (v == null) return '—';
  return unit === '%' ? pctText(Math.round(v * 10) / 10) : String(v);
}

function metricOf(data: CompareData, key: string) {
  return data.metrics.find((m) => m.key === key) ?? { key, label: key, unit: '%' as const };
}

function valueOf(data: CompareData, branch: string, period: string, metric: string): number | null {
  return data.values[branch]?.[period]?.[metric] ?? null;
}

function titleOf(data: CompareData, c: CompareChart): string {
  if (c.title) return c.title;
  const m = metricOf(data, c.metric);
  const first = periodLabel(data.kind, data.periods[0]);
  const last = periodLabel(data.kind, data.periods[data.periods.length - 1]);
  if (c.kind === 'change') return `تغيّر ${m.label}: من ${first} لـ ${last}`;
  if (c.kind === 'line') return `اتجاه ${m.label}`;
  if (c.kind === 'sections') return `أقسام WKA — ${data.branches.find((b) => b.id === c.branch)?.name ?? ''}`;
  return m.label;
}

function PeriodLegend({ data }: { data: CompareData }) {
  if (data.periods.length < 2) return null;
  const colors = periodColors(data.periods.length);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600" aria-label="الفترات">
      {data.periods.map((p, i) => (
        <li key={p} className="flex items-center gap-1.5">
          <span className="h-2.5 w-4 rounded-sm" style={{ background: colors[i] }} />
          {periodLabel(data.kind, p)}
        </li>
      ))}
    </ul>
  );
}

/** صف أشرطة: فترة فترة، والرقم مكتوب جنب كل شريط. */
function BarRows({ data, get, unit, max }: { data: CompareData; get: (period: string) => number | null; unit: string; max: number }) {
  const colors = periodColors(data.periods.length);
  return (
    <div className="space-y-1">
      {data.periods.map((p, i) => {
        const v = get(p);
        return (
          <div key={p} className="flex items-center gap-2">
            {data.periods.length > 1 && <span className="w-28 shrink-0 truncate text-[11px] text-gray-500">{periodLabel(data.kind, p)}</span>}
            <div className="min-w-0 flex-1">
              <Bar value={v === null ? 0 : (100 * v) / max} color={colors[i]} height={10} />
            </div>
            <span className="w-14 shrink-0 text-xs font-medium tabular-nums text-gray-800"><bdi>{fmt(v, unit)}</bdi></span>
          </div>
        );
      })}
    </div>
  );
}

function BarsChart({ data, metric }: { data: CompareData; metric: string }) {
  const m = metricOf(data, metric);
  const last = data.periods[data.periods.length - 1];
  const all = data.branches.flatMap((b) => data.periods.map((p) => valueOf(data, b.id, p, metric) ?? 0));
  const max = m.unit === '%' ? 100 : Math.max(1, ...all);
  const rows = [...data.branches].sort((a, b) => (valueOf(data, b.id, last, metric) ?? -1) - (valueOf(data, a.id, last, metric) ?? -1));
  return (
    <div className="space-y-3">
      <PeriodLegend data={data} />
      <ul className="space-y-3">
        {rows.map((b) => (
          <li key={b.id}>
            {data.branches.length > 1 && <p className="mb-1 text-sm font-medium text-gray-900">{b.name}</p>}
            <BarRows data={data} unit={m.unit} max={max} get={(p) => valueOf(data, b.id, p, metric)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChangeChart({ data, metric }: { data: CompareData; metric: string }) {
  const m = metricOf(data, metric);
  const first = data.periods[0];
  const last = data.periods[data.periods.length - 1];
  const rows = data.branches
    .map((b) => {
      const a = valueOf(data, b.id, first, metric);
      const z = valueOf(data, b.id, last, metric);
      return { b, d: a === null || z === null ? null : Math.round((z - a) * 10) / 10 };
    })
    .sort((x, y) => (y.d ?? -1e9) - (x.d ?? -1e9));
  const span = Math.max(1, ...rows.map((r) => Math.abs(r.d ?? 0)));
  return (
    <ul className="space-y-2">
      {rows.map(({ b, d }) => {
        const good = d === null || Math.abs(d) < 0.5 ? null : LOWER_BETTER.has(metric) ? d < 0 : d > 0;
        const color = good === null ? '#a39c8e' : good ? '#047857' : '#b91c1c';
        const Icon = d === null || Math.abs(d) < 0.5 ? Minus : d > 0 ? ArrowUp : ArrowDown;
        const w = d === null ? 0 : (50 * Math.abs(d)) / span;
        return (
          <li key={b.id} className="flex items-center gap-3">
            <span className="w-32 shrink-0 truncate text-sm text-gray-900">{b.name}</span>
            <div className="relative h-3 min-w-0 flex-1 rounded-full bg-gray-100" dir="ltr" aria-hidden="true">
              <span className="absolute inset-y-0 left-1/2 w-px bg-gray-400" />
              {d !== null && (
                <span className="bf-grow absolute inset-y-0 rounded-full" style={{ background: color, width: `${w}%`, ...(d >= 0 ? { left: '50%' } : { right: '50%' }) }} />
              )}
            </div>
            <span className={cn('inline-flex w-20 shrink-0 items-center gap-0.5 text-xs font-medium tabular-nums', good === null ? 'text-gray-600' : good ? 'text-emerald-700' : 'text-red-700')}>
              <Icon className="h-3 w-3" aria-hidden="true" />
              <bdi>{d === null ? 'لا يوجد' : `${d > 0 ? '+' : ''}${d}${m.unit === '%' ? ' نقطة' : ''}`}</bdi>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function LineChart({ data, metric, color }: { data: CompareData; metric: string; color: (id: string) => string }) {
  const m = metricOf(data, metric);
  if (m.unit !== '%') return <BarsChart data={data} metric={metric} />;
  return (
    <TrendChart
      labels={data.periods.map((p) => periodLabel(data.kind, p))}
      series={data.branches.map((b) => ({ id: b.id, name: b.name, color: color(b.id), values: data.periods.map((p) => valueOf(data, b.id, p, metric)) }))}
      label={m.label}
      height={240}
    />
  );
}

function SectionsChart({ data, branch }: { data: CompareData; branch: string }) {
  return (
    <div className="space-y-3">
      <PeriodLegend data={data} />
      <ul className="space-y-3">
        {data.sections.map((s) => (
          <li key={s.key}>
            <p className="mb-1 text-sm font-medium text-gray-900">{s.label}</p>
            <BarRows data={data} unit="%" max={100} get={(p) => data.section_values[branch]?.[p]?.[s.key] ?? null} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChartCard({ data, chart }: { data: CompareData; chart: CompareChart }) {
  const color = useBranchColor();
  return (
    <Card className="space-y-3 p-4 break-inside-avoid" data-testid="cmp-chart" data-kind={chart.kind} data-metric={chart.metric}>
      <div>
        <h3 className="font-semibold text-gray-900">{titleOf(data, chart)}</h3>
        {chart.caption && <p className="mt-0.5 text-sm text-gray-600">{chart.caption}</p>}
      </div>
      {chart.kind === 'change' ? <ChangeChart data={data} metric={chart.metric} />
        : chart.kind === 'line' ? <LineChart data={data} metric={chart.metric} color={color} />
        : chart.kind === 'sections' ? <SectionsChart data={data} branch={chart.branch} />
        : <BarsChart data={data} metric={chart.metric} />}
    </Card>
  );
}

function Charts({ data, charts }: { data: CompareData; charts: CompareChart[] }) {
  if (!charts.length) return <p className="text-sm text-gray-500">مفيش أرقام في الفترات دي للرسم.</p>;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {charts.map((c, i) => (
        <ChartCard key={`${c.kind}-${c.metric}-${c.branch}-${i}`} data={data} chart={c} />
      ))}
    </div>
  );
}

function Bullets({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="mb-1 text-sm font-semibold text-gray-800">{title}</p>
      <ul className="list-disc space-y-1 ps-5 text-sm text-gray-700">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

function timeOf(iso: string): string {
  return new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

function AiWritten({ c }: { c: Comparison }) {
  if (c.status === 'pending') {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-600" data-testid="cmp-ai-pending">
        <Spinner /> بيقارن… ممكن ياخد دقيقة أو اتنين، والصفحة هتتحدث لوحدها.
      </div>
    );
  }
  if (c.status === 'failed' || !c.result || !c.data) {
    return <p className="text-sm text-red-600" data-testid="cmp-ai-error">{c.error || 'تعذرت المقارنة.'}</p>;
  }
  const r: CompareResult = c.result;
  return (
    <div className="space-y-4" data-testid="cmp-ai-result">
      <p className="text-xs text-gray-500">
        {c.data.periods.map((p) => periodLabel(c.data!.kind, p)).join(' · ')} — {c.data.branches.length === 1 ? c.data.branches[0].name : `${c.data.branches.length} فروع`}
      </p>
      <p className="whitespace-pre-line text-sm leading-7 text-gray-800">{r.summary}</p>
      <Bullets title="أهم الفروق" items={r.findings} />
      {r.charts.length > 0 && <Charts data={c.data} charts={r.charts} />}
      {r.branches.map((b, i) => (
        <div key={`${b.branch}-${i}`} className="rounded border border-gray-100 p-3">
          <p className="text-sm font-semibold text-gray-900">
            {b.branch_id ? <Link to={`/branch-meetings/branch/${b.branch_id}`} className="hover:underline">{b.branch}</Link> : b.branch}
          </p>
          <p className="mt-1 text-sm text-gray-700">{b.headline}</p>
          {b.points.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 ps-5 text-xs text-gray-700">
              {b.points.map((x, j) => <li key={j}>{x}</li>)}
            </ul>
          )}
          {b.actions.length > 0 && (
            <div className="mt-2">
              <p className="text-xs font-semibold text-primary-700">المطلوب</p>
              <ul className="list-disc space-y-0.5 ps-5 text-xs text-gray-700">
                {b.actions.map((x, j) => <li key={j}>{x}</li>)}
              </ul>
            </div>
          )}
        </div>
      ))}
      <Bullets title="توصيات" items={r.recommendations} />
      <p className="text-[11px] text-gray-400">اتعملت {timeOf(c.created_at)} · قراءة آلية للأرقام، راجعها قبل ما تبني عليها قرار.</p>
    </div>
  );
}

function AiCard({ kind, periods, branches, enabled, past }: { kind: CompareKind; periods: string[]; branches: string[]; enabled: boolean; past: Comparison[] }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const live = useQuery({
    queryKey: ['branch-meetings', 'compare-ai', picked],
    queryFn: () => compareApi.one(picked!),
    enabled: Boolean(picked),
    refetchInterval: (q) => (q.state.data?.status === 'pending' ? 3000 : false),
  });
  const start = useMutation({
    mutationFn: () => compareApi.start({ kind, periods, branches }),
    onSuccess: (c) => {
      qc.setQueryData(['branch-meetings', 'compare-ai', c.id], c);
      setPicked(c.id);
      qc.invalidateQueries({ queryKey: ['branch-meetings', 'compare'] });
    },
  });
  const shown = live.data;
  const busy = shown?.status === 'pending' || start.isPending;
  return (
    <Card className={cn('space-y-3 p-4', shown?.status !== 'done' && 'print:hidden')} data-testid="cmp-ai-card">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-primary-600" />
        <h3 className="flex-1 font-semibold text-gray-900">المقارنة بالذكاء الاصطناعي</h3>
        {enabled && (
          <Button size="sm" onClick={() => start.mutate()} disabled={busy} className="print:hidden" data-testid="cmp-ai-start">
            قارن الاختيار ده
          </Button>
        )}
      </div>
      {!enabled ? (
        <p className="text-sm text-gray-500" data-testid="cmp-ai-disabled">غير مفعّل على السيرفر لسه. الرسومات اللي فوق شغالة من غيره.</p>
      ) : (
        <p className="text-xs text-gray-500 print:hidden">
          بيكتب المقارنة ويختار الرسومات. بيتبعت له الأرقام بس، والفروع برموز من غير أسمائها. كل مقارنة بتتحسب على حساب Claude.
        </p>
      )}
      {start.error && <p className="text-sm text-red-600">{toUserMessage(start.error, 'تعذر بدء المقارنة')}</p>}
      {live.isLoading && picked && <Spinner />}
      {shown && <AiWritten c={shown} />}
      {past.length > 0 && (
        <div className="flex flex-wrap gap-1 border-t border-gray-100 pt-2 text-xs print:hidden">
          <span className="text-gray-500">مقارناتك اللي فاتت:</span>
          {past.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setPicked(c.id)}
              className={cn('rounded px-1.5', c.id === picked ? 'bg-primary-50 text-primary-700' : 'text-gray-600 hover:bg-gray-100')}
              data-testid="cmp-ai-past"
            >
              {timeOf(c.created_at)} · {c.kind === 'weeks' ? `${c.periods.length} أسابيع` : `${c.periods.length} شهور`}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

function choices(kind: CompareKind): string[] {
  if (kind === 'weeks') {
    const cur = saturdayOf(new Date());
    return Array.from({ length: 12 }, (_, i) => shiftWeek(cur, -i));
  }
  return Array.from({ length: 12 }, (_, i) => shiftMonth(thisMonth(), -i));
}

function presets(kind: CompareKind): Array<[string, string[]]> {
  const c = choices(kind);
  return kind === 'weeks'
    ? [['الأسبوع ده واللي فات', [c[1], c[0]]], ['آخر 4 أسابيع', c.slice(0, 4).reverse()]]
    : [['الشهر ده واللي فات', [c[1], c[0]]], ['آخر 3 شهور', c.slice(0, 3).reverse()], ['آخر 6 شهور', c.slice(0, 6).reverse()]];
}

function chip(on: boolean) {
  return cn(
    'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 disabled:opacity-40',
    on ? 'border-primary-600 bg-primary-50 text-primary-800' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400',
  );
}

export function ComparePage() {
  const [params, setParams] = useSearchParams();
  const kind: CompareKind = params.get('kind') === 'months' ? 'months' : 'weeks';
  const valid = new Set(choices(kind));
  const fromUrl = (params.get('p') ?? '').split(',').filter((p) => valid.has(p));
  const periods = (fromUrl.length ? fromUrl : presets(kind)[0][1]).slice(0, MAX_PERIODS).sort();
  const branches = (params.get('b') ?? '').split(',').filter(Boolean).sort();
  const set = (k: CompareKind, p: string[], b: string[]) =>
    setParams({ kind: k, p: [...p].sort().join(','), ...(b.length ? { b: b.join(',') } : {}) }, { replace: true });
  const today = useQuery({ queryKey: ['branch-meetings', 'today'], queryFn: branchMeetingsApi.today });
  const all = useMemo(
    () => [...(today.data?.cards ?? [])].map((c) => c.branch).sort((a, b) => `${a.institute}${a.name}`.localeCompare(`${b.institute}${b.name}`, 'ar')),
    [today.data],
  );
  const tooFew = periods.length < 2 && branches.length === 1;
  const data = useQuery({
    queryKey: ['branch-meetings', 'compare', kind, periods.join(','), branches.join(',')],
    queryFn: () => compareApi.get(kind, periods, branches),
    enabled: periods.length > 0 && !tooFew,
  });
  const togglePeriod = (p: string) => set(kind, periods.includes(p) ? periods.filter((x) => x !== p) : [...periods, p], branches);
  const toggleBranch = (id: string) => set(kind, periods, branches.includes(id) ? branches.filter((x) => x !== id) : [...branches, id]);
  return (
    <div className="mx-auto max-w-7xl space-y-5" data-testid="cmp-page">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings?tab=overview" className="text-gray-500 hover:text-gray-800 print:hidden" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="text-lg font-semibold text-gray-900">قارن الفترات والفروع</h2>
        {data.data?.data.trial && <TrialBadge />}
        <Button size="sm" variant="outline" className="ms-auto print:hidden" onClick={() => window.print()} disabled={!data.data}>
          <Printer className="h-4 w-4" />
          اطبع / PDF
        </Button>
      </div>
      <Card className="space-y-3 p-4 print:hidden" data-testid="cmp-builder">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="نوع المقارنة"
            value={kind}
            options={[['weeks', 'أسابيع'], ['months', 'شهور']]}
            onChange={(k) => set(k, presets(k)[0][1], branches)}
          />
          {presets(kind).map(([label, p]) => (
            <button key={label} type="button" className={chip(p.join() === periods.join())} onClick={() => set(kind, p, branches)} data-testid="cmp-preset">
              {label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="الفترات" className="flex flex-wrap gap-1.5">
          {choices(kind).slice().reverse().map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={periods.includes(p)}
              disabled={!periods.includes(p) && periods.length >= MAX_PERIODS}
              className={chip(periods.includes(p))}
              onClick={() => togglePeriod(p)}
              data-testid="cmp-period"
              data-key={p}
            >
              {periodLabel(kind, p)}
            </button>
          ))}
        </div>
        <div role="group" aria-label="الفروع" className="flex flex-wrap gap-1.5 border-t border-gray-100 pt-3">
          <button type="button" aria-pressed={!branches.length} className={chip(!branches.length)} onClick={() => set(kind, periods, [])} data-testid="cmp-branch-all">
            كل الفروع
          </button>
          {all.map((b) => (
            <button key={b.id} type="button" aria-pressed={branches.includes(b.id)} className={chip(branches.includes(b.id))} onClick={() => toggleBranch(b.id)} data-testid="cmp-branch">
              {b.name}
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500">
          {tooFew ? 'فرع واحد محتاج فترتين على الأقل عشان يتقارن.' : `اختار لحد ${MAX_PERIODS} فترات. فرع واحد = تقارنه بنفسه عبر الفترات، وأكتر من فرع = فرع بفرع.`}
        </p>
      </Card>
      {!periods.length || tooFew ? (
        <EmptyState icon={BarChart3} title="اختار الفترات والفروع اللي عايز تقارنها" />
      ) : data.isLoading ? (
        <Spinner />
      ) : data.error ? (
        <p className="text-sm text-red-600">{toUserMessage(data.error, 'تعذر تحميل المقارنة')}</p>
      ) : data.data ? (
        <>
          <Charts data={data.data.data} charts={data.data.data.default_charts} />
          <AiCard kind={kind} periods={periods} branches={branches} enabled={data.data.ai_enabled} past={data.data.comparisons} />
        </>
      ) : null}
    </div>
  );
}
