/** «التقرير الأسبوعي»: تطور الفروع أسبوع بأسبوع، والضغط على أسبوع بيفتح جدوله. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarCheck2, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, EmptyState, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { branchMeetingsApi, type WeeklyRow } from './api';
import { useWeeks } from './overview';
import { PdfButton, PrintHeading, SAMPLE_ID } from './report-tools';
import { Bar, BranchToggles, Change, DataTable, Segmented, toneHex, TrendChart, useBranchColor, useHidden, type Column } from './viz';
import { pct, saturdayOf, shiftWeek, shortDay } from './time';
import { scoreText, WeekEvalConfig } from './week-eval';

type Metric = 'score' | 'meetings_rate' | 'achievement';
const METRICS: Array<[Metric, string]> = [['score', 'تقييم الأسبوع'], ['meetings_rate', 'انعقاد الاجتماعات'], ['achievement', 'إنجاز التوصيات']];

function deliveryOf(r: WeeklyRow): { text: string; cls: string; order: number } {
  if (r.submitted_at) return r.late ? { text: 'سُلّم متأخرًا', cls: 'text-amber-800', order: 1 } : { text: 'سُلّم', cls: 'text-emerald-700', order: 0 };
  return r.late ? { text: 'متأخر — لم يُسلّم', cls: 'text-red-700', order: 3 } : { text: 'لم يُسلّم بعد', cls: 'text-gray-600', order: 2 };
}

/** من السبت للأربع يفتح على الأسبوع اللي فات (آخر تقرير اتسلّم)، ومن الخميس على الحالي لأنه وقت تسليمه (قرار 2026-12-26). */
function openingWeek(current: string): string {
  const day = new Date().getDay();
  return day === 4 || day === 5 ? current : shiftWeek(current, -1);
}

export function WeeklyOverview() {
  const current = saturdayOf(new Date());
  const [week, setWeek] = useState(() => openingWeek(current));
  const [metric, setMetric] = useState<Metric>('score');
  const [span, setSpan] = useState<'4' | '8' | '12'>('8');
  const [hidden, toggle] = useHidden();
  const color = useBranchColor();
  const { weeks, loading } = useWeeks(Number(span));
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'weekly-overview', week], queryFn: () => branchMeetingsApi.weeklyOverview(week) });
  const before = useQuery({ queryKey: ['branch-meetings', 'weekly-overview', shiftWeek(week, -1)], queryFn: () => branchMeetingsApi.weeklyOverview(shiftWeek(week, -1)) });
  const known = weeks.filter((w) => w.rows.length);
  const trend = known.length ? weeks.slice(weeks.indexOf(known[0])) : [];
  const branches = [...new Map(weeks.flatMap((w) => w.rows.map((r) => [r.branch.id, { id: r.branch.id, name: r.branch.name, color: color(r.branch.id) }] as const))).values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const alert = data?.evaluation.alert ?? 0;
  const prevOf = (r: WeeklyRow) => before.data?.rows.find((x) => x.branch.id === r.branch.id)?.score ?? null;
  const columns: Array<Column<WeeklyRow>> = [
    { key: 'branch', label: 'الفرع', start: true, sort: (r) => r.branch.name, cell: (r) => (
      <span className="flex items-center gap-2 whitespace-nowrap font-medium text-gray-900"><span className="h-4 w-1 rounded-full" style={{ background: color(r.branch.id) }} />{r.branch.institute} — {r.branch.name}</span>
    ) },
    { key: 'score', label: 'تقييم الأسبوع', sort: (r) => r.score, cell: (r) => (
      <span className="inline-flex items-center gap-2">
        <bdi className="text-base font-semibold tabular-nums" style={{ color: toneHex(r.score, alert) }} data-testid="bm-weekly-score">{scoreText(r.score)}</bdi>
        <Change d={r.score !== null && prevOf(r) !== null ? r.score - (prevOf(r) as number) : null} />
      </span>
    ) },
    { key: 'meetings', label: 'الاجتماعات', sort: (r) => r.meetings_rate, cell: (r) => (
      <div className="mx-auto w-32 text-start">
        <span className="text-xs text-gray-700">{r.held} من {r.working_days} <bdi className="text-gray-500">({pct(r.meetings_rate)})</bdi></span>
        <Bar value={r.meetings_rate} color={color(r.branch.id)} height={5} />
      </div>
    ) },
    { key: 'actions', label: 'التوصيات المنجزة', sort: (r) => r.achievement, cell: (r) => (
      <div className="mx-auto w-32 text-start">
        <span className="text-xs text-gray-700">{r.actions_done} من {r.actions_total} <bdi className="text-gray-500">({pct(r.achievement)})</bdi></span>
        <Bar value={r.achievement} color={color(r.branch.id)} height={5} />
      </div>
    ) },
    { key: 'delivery', label: 'التسليم', sort: (r) => deliveryOf(r).order, cell: (r) => <span className={cn('whitespace-nowrap text-xs font-medium', deliveryOf(r).cls)}>{deliveryOf(r).text}</span> },
    { key: 'open', label: '', screenOnly: true, cell: (r) => (r.report_id ? (
      <span className="flex items-center justify-center gap-3 whitespace-nowrap">
        <Link to={`/branch-meetings/weekly/${r.report_id}`} className="text-sm font-medium text-primary-700 hover:underline" data-testid="bm-weekly-open">فتح التقرير</Link>
        <Link to={`/branch-meetings/weekly/${r.report_id}?print=1`} className="text-sm font-medium text-primary-700 hover:underline">PDF</Link>
      </span>
    ) : <span className="text-xs text-gray-500">للمشاركين في الاجتماع بس</span>) },
  ];
  return (
    <div className="space-y-6" data-testid="bm-weekly">
      <PrintHeading title={data ? `التقرير الأسبوعي للفروع — ${shortDay(data.week_start)} – ${shortDay(data.week_end)}` : ''} />
      <section className="space-y-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="المؤشر" value={metric} options={METRICS} onChange={setMetric} />
          <Segmented label="المدة" value={span} options={[['4', '4 أسابيع'], ['8', '8 أسابيع'], ['12', '12 أسبوع']]} onChange={setSpan} />
          <span className="ms-auto"><BranchToggles items={branches} hidden={hidden} onToggle={toggle} /></span>
        </div>
        {loading ? (
          <Spinner />
        ) : trend.length ? (
          <TrendChart
            key={metric}
            label={`${METRICS.find(([k]) => k === metric)![1]} لكل فرع`}
            labels={trend.map((w) => shortDay(w.week))}
            series={branches.filter((b) => !hidden.has(b.id)).map((b) => ({ ...b, values: trend.map((w) => w.rows.find((r) => r.branch.id === b.id)?.[metric] ?? null) }))}
            line={metric === 'score' && alert ? { value: alert, label: `حد التنبيه ${alert}%` } : undefined}
            selected={trend.findIndex((w) => w.week === week)}
            onPick={(i) => setWeek(trend[i].week)}
          />
        ) : null}
        {trend.length > 1 && <p className="text-xs text-gray-500">اضغط على أي أسبوع في الرسم تشوف جدوله تحت. الأسبوع الحالي لسه بيتحسب.</p>}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button size="sm" variant="ghost" aria-label="الأسبوع السابق" onClick={() => setWeek((w) => shiftWeek(w, -1))}><ChevronRight className="h-4 w-4" /></Button>
          <h3 className="text-sm font-semibold text-gray-900" data-testid="bm-weekly-range">{data ? `${shortDay(data.week_start)} – ${shortDay(data.week_end)}` : '…'}</h3>
          <Button size="sm" variant="ghost" aria-label="الأسبوع التالي" onClick={() => setWeek((w) => shiftWeek(w, 1))}><ChevronLeft className="h-4 w-4" /></Button>
          {week !== current && <button type="button" onClick={() => setWeek(current)} className="text-sm font-medium text-primary-700 hover:underline">الأسبوع الحالي</button>}
          <span className="ms-auto flex items-center gap-3">
            {import.meta.env.DEV && <Link to={`/branch-meetings/weekly/${SAMPLE_ID}`} className="text-sm font-medium text-primary-700 hover:underline" data-testid="bm-weekly-sample">شوف مثال للتقرير</Link>}
            <PdfButton title={`التقرير الأسبوعي للفروع - ${week}`} disabled={!data?.rows.length} />
          </span>
        </div>
        {isLoading ? (
          <Spinner />
        ) : error ? (
          <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقرير')}</p>
        ) : !data?.rows.length ? (
          <EmptyState icon={CalendarCheck2} title="لا اجتماعات في هذا الأسبوع" description="تقرير كل فرع بيظهر هنا، ومعاه زرار الفتح والـPDF، لما يتسجل له اجتماعات في الأسبوع." />
        ) : (
          <DataTable
            key={week}
            rows={data.rows}
            columns={columns}
            rowKey={(r) => r.branch.id}
            initial={{ key: 'score', desc: false }}
            search={data.rows.length > 5 ? (r) => `${r.branch.institute} ${r.branch.name}` : undefined}
            searchLabel="بحث باسم الفرع"
            rowProps={(r) => ({ 'data-testid': 'bm-weekly-row', 'data-branch': r.branch.name })}
            note="نسبة الإنجاز = التوصيات اللي تمت لحد آخر الأسبوع ÷ توصيات الأسبوع (ومعها المفتوح من قبله)، من غير الملغاة. تقييم الأسبوع من الاجتماعات وتقارير الأقسام والتوصيات والتقرير الأسبوعي وزيارات الفصول، وتفاصيله جوه التقرير."
          />
        )}
      </section>
      {data?.evaluation.can_edit && <div className="print:hidden"><WeekEvalConfig settings={data.evaluation} /></div>}
    </div>
  );
}
