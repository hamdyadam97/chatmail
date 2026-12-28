/** «تقرير الشهر»: شهر كل فرع شريط واحد مقسوم على حالات اجتماعاته، وتفاصيل الفرع تقويم. */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarCheck2 } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { branchMeetingsApi, REASON_LABEL, STATUS_LABEL, type HistoryRow, type MeetingStatus, type ReportRow } from './api';
import { MonthNav } from './month-nav';
import { PdfButton, PrintHeading } from './report-tools';
import { AnimatedNumber, Change, DataTable, STATUS_MARK, StatusLegend, toneHex, useBranchColor, useTip, type Column } from './viz';
import { dayLabel, isoDay, monthDays, pct, thisMonth, weekday } from './time';
import { monthLabel, shiftMonth } from './wka';

const PARTS: MeetingStatus[] = ['held', 'partial', 'weak', 'missed', 'exempt'];
const nameOf = (s: MeetingStatus) => (s === 'exempt' ? 'معفى' : STATUS_LABEL[s]);
/** أيام عمل عدّت من غير أي محضر (قبل ما النظام يسجّل «لم يُعقد»). */
const unrecorded = (r: ReportRow) => Math.max(0, r.working_days - PARTS.reduce((n, k) => n + (r[k as keyof ReportRow] as number), 0));

function MonthBar({ r, onStatus }: { r: ReportRow; onStatus?: (s: MeetingStatus) => void }) {
  const tip = useTip();
  const rest = unrecorded(r);
  return (
    <div className="flex h-9 w-full gap-0.5 overflow-hidden rounded-lg" role="group" aria-label={`توزيع اجتماعات ${r.branch.name}`}>
      {PARTS.map((k) => {
        const n = r[k as keyof ReportRow] as number;
        if (!n) return null;
        const m = STATUS_MARK[k];
        return (
          <button key={k} type="button" onClick={() => onStatus?.(k)} style={{ flexGrow: n, flexBasis: 0 }} className={cn('bf-grow flex min-w-[1.5rem] items-center justify-center gap-1 text-xs font-semibold text-white transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white', m.fill)} aria-label={`${nameOf(k)}: ${n} من ${r.working_days}`} {...tip(<><b className="block">{n} {nameOf(k)}</b>من {r.working_days} يوم عمل</>)}>
            <m.icon className="h-3.5 w-3.5" /> <bdi>{n}</bdi>
          </button>
        );
      })}
      {rest > 0 && <span style={{ flexGrow: rest, flexBasis: 0 }} className="flex min-w-[1.5rem] items-center justify-center bg-gray-200 text-xs text-gray-700" title={`${rest} يوم من غير محضر`}><bdi>{rest}</bdi></span>}
    </div>
  );
}

function BranchMonth({ row: r, month, focus, onBack }: { row: ReportRow; month: string; focus: MeetingStatus | ''; onBack: () => void }) {
  const [status, setStatus] = useState<MeetingStatus | ''>(focus);
  const tip = useTip();
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'history', month], queryFn: () => branchMeetingsApi.history(month) });
  const meetings = (data ?? []).filter((x) => x.branch.id === r.branch.id);
  const list = meetings.filter((m) => !status || m.status === status);
  const days = monthDays(month);
  const lead = (new Date(`${days[0]}T12:00:00`).getDay() + 1) % 7; // الأسبوع من السبت
  const today = isoDay(new Date());
  const facts: Array<[string, string | number]> = [
    ['أيام العمل', r.working_days],
    ['عن بُعد', r.over_remote_limit > 0 ? `${r.remote} (${r.over_remote_limit} فوق الحد)` : r.remote],
    ['غياب رؤساء الأقسام', r.head_absences],
    ['إنذارات', r.warnings],
  ];
  const cell = (m: HistoryRow | undefined, d: string) => {
    const base = 'flex aspect-[4/3] min-h-[2.75rem] flex-col justify-between rounded-lg p-1.5 text-start text-xs';
    if (!m) return <span className={cn(base, 'bg-gray-100/70 text-gray-500', d === today && 'ring-2 ring-primary-600')}><bdi>{Number(d.slice(8))}</bdi></span>;
    const s = STATUS_MARK[m.status];
    return (
      <Link to={`/branch-meetings/${m.id}`} aria-label={`${dayLabel(d)}: ${nameOf(m.status)}`} className={cn(base, s.soft, 'transition hover:-translate-y-0.5 hover:shadow-md', d === today && 'ring-2 ring-primary-600', status && m.status !== status && 'opacity-30')} {...tip(<><b className="block">{nameOf(m.status)}</b>{dayLabel(d)}{m.absent > 0 && <span className="block">غياب: {m.absent}</span>}</>)}>
        <bdi className="font-semibold">{Number(d.slice(8))}</bdi>
        <span className="flex items-center gap-1"><s.icon className="h-3.5 w-3.5" /><span className="hidden sm:inline">{nameOf(m.status)}</span></span>
      </Link>
    );
  };
  return (
    <div className="bf-rise space-y-5" data-testid="bm-report-branch">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" className="print:hidden" onClick={onBack}><ArrowRight className="h-4 w-4" />كل الفروع</Button>
        <h3 className="flex-1 font-semibold text-gray-900">{r.branch.institute} — {r.branch.name} · {monthLabel(month)}</h3>
        <Link to={`/branch-meetings/month/${r.branch.id}?month=${month}`} className="rounded-lg bg-primary-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-700 print:hidden" data-testid="bm-report-detail">التقرير المفصّل</Link>
        <PdfButton title={`تقرير اجتماعات ${r.branch.name} - ${monthLabel(month)}`} />
      </div>
      <div className="grid items-center gap-x-8 gap-y-3 lg:grid-cols-[auto_minmax(0,1fr)]">
        <p className="text-sm text-gray-700">
          <span className="block text-4xl font-semibold text-gray-900"><AnimatedNumber value={r.rate} format={(v) => pct(v)} /></span>
          نسبة انعقاد الاجتماعات
        </p>
        <MonthBar r={r} onStatus={(s) => setStatus(status === s ? '' : s)} />
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 border-y border-gray-200 py-3 text-sm">
        {facts.map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-2"><dt className="text-gray-600">{label}</dt><dd className="font-semibold text-gray-900">{value}</dd></div>
        ))}
      </dl>
      {isLoading ? <Spinner /> : error ? <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل الاجتماعات')}</p> : (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <Card className="p-4">
            <div className="grid grid-cols-7 gap-1.5">
              {days.slice(0, 7).map((_, i) => <span key={i} className="pb-1 text-center text-xs text-gray-500">{weekday(`2026-01-0${3 + i}`)}</span>)}
              {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}
              {days.map((d) => <div key={d}>{cell(meetings.find((m) => m.date === d), d)}</div>)}
            </div>
            <div className="mt-3"><StatusLegend only={PARTS} /></div>
          </Card>
          <section>
            <h3 className="flex flex-wrap items-center gap-2 font-semibold text-gray-900">
              {status ? `${nameOf(status)} (${list.length})` : `اجتماعات الشهر (${list.length})`}
              {status && <button type="button" onClick={() => setStatus('')} className="text-xs font-medium text-primary-700 hover:underline print:hidden">عرض الكل</button>}
            </h3>
            {!list.length ? <p className="mt-1 text-sm text-gray-600">{meetings.length ? 'مفيش اجتماعات بالحالة دي.' : 'مفيش محاضر متاحة لك للفرع في الشهر ده.'}</p> : (
              <ul className="mt-1 divide-y divide-gray-200">
                {list.map((m) => {
                  const s = STATUS_MARK[m.status];
                  return (
                    <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                      <span className={cn('flex h-5 w-5 items-center justify-center rounded text-white', s.fill)}><s.icon className="h-3 w-3" /></span>
                      <span className="flex-1 text-gray-900">{dayLabel(m.date)}</span>
                      {m.mode === 'remote' && <span className="text-xs text-gray-600">عن بُعد{m.remote_reason ? ` (${REASON_LABEL[m.remote_reason]})` : ''}</span>}
                      {m.absent > 0 && <span className="text-xs text-red-700">غياب: {m.absent}</span>}
                      <span className="text-xs text-gray-600">{nameOf(m.status)}</span>
                      <Link to={`/branch-meetings/${m.id}`} className="font-medium text-primary-700 hover:underline print:hidden">المحضر</Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** «التسويق حسب البرنامج» لكل الفروع اللي بتتابع شهرها كامل: المسجلين قدام المستهدف. */
function ProgramsCompare({ month }: { month: string }) {
  const { data } = useQuery({ queryKey: ['branch-meetings', 'programs', month], queryFn: () => branchMeetingsApi.programs(month) });
  if (!data?.rows.length || !data.programs.length) return null;
  return (
    <section className="space-y-2" data-testid="bm-programs-compare">
      <h3 className="font-semibold text-gray-900">التسويق حسب البرنامج</h3>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead className="text-xs text-gray-500">
            <tr className="border-b border-gray-200">
              <th scope="col" className="px-3 py-2 text-start font-medium">الفرع</th>
              {data.programs.map((p) => <th key={p.key} scope="col" className="px-3 py-2 text-start font-medium">{p.label}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {data.rows.map((r) => (
              <tr key={r.branch.id} data-testid="bm-programs-row">
                <td className="whitespace-nowrap px-3 py-2 font-medium text-gray-900">
                  <Link to={`/branch-meetings/month/${r.branch.id}?month=${month}`} className="hover:underline">{r.branch.name}</Link>
                </td>
                {data.programs.map((p) => {
                  const x = r.programs.find((y) => y.key === p.key);
                  return (
                    <td key={p.key} className="whitespace-nowrap px-3 py-2 tabular-nums">
                      <bdi className="font-semibold text-gray-900">{x?.registered ?? 0}</bdi>
                      {x?.target ? <span className="text-gray-500"> / {x.target} </span> : null}
                      {x?.achievement != null && <bdi className="text-xs font-semibold" style={{ color: toneHex(x.achievement) }}>{pct(x.achievement)}</bdi>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">كل خانة = المسجلين في البرنامج الشهر ده / المستهدف ونسبة تحقيقه. اضغط على الفرع تشوف تقريره المفصّل.</p>
    </section>
  );
}

export function Report() {
  const [month, setMonth] = useState(thisMonth);
  const [params, setParams] = useSearchParams();
  const [focus, setFocus] = useState<MeetingStatus | ''>('');
  const color = useBranchColor();
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'report', month], queryFn: () => branchMeetingsApi.report(month) });
  const last = shiftMonth(month, -1);
  const before = useQuery({ queryKey: ['branch-meetings', 'report', last], queryFn: () => branchMeetingsApi.report(last) });
  const pick = (id: string | null, status: MeetingStatus | '' = '') => {
    setFocus(status);
    setParams(id ? { tab: 'report', branch: id } : { tab: 'report' });
  };
  const row = data?.rows.find((r) => r.branch.id === params.get('branch'));
  if (row) return <BranchMonth key={`${row.branch.id}-${focus}`} row={row} month={month} focus={focus} onBack={() => pick(null)} />;
  const prev = (r: ReportRow) => before.data?.rows.find((x) => x.branch.id === r.branch.id)?.rate ?? null;
  const rows = [...(data?.rows ?? [])].sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  const num = (key: keyof ReportRow, label: string, bad = false): Column<ReportRow> => ({
    key, label, sort: (r) => r[key] as number,
    cell: (r) => <span className={cn('tabular-nums', bad && (r[key] as number) > 0 && 'font-semibold text-red-700')} data-testid={key === 'missed' ? 'bm-report-missed' : undefined}>{r[key] as number}</span>,
  });
  const columns: Array<Column<ReportRow>> = [
    { key: 'branch', label: 'الفرع', start: true, sort: (r) => r.branch.name, cell: (r) => <span className="whitespace-nowrap font-medium text-gray-900">{r.branch.institute} — {r.branch.name}</span> },
    { key: 'rate', label: 'النسبة', sort: (r) => r.rate, cell: (r) => <bdi className="font-semibold">{pct(r.rate)}</bdi> },
    num('working_days', 'أيام العمل'), num('held', 'تم'), num('partial', 'ناقص'), num('weak', 'إثبات ضعيف'), num('missed', 'لم يُعقد', true), num('exempt', 'معفى'),
    { key: 'remote', label: 'عن بُعد', sort: (r) => r.remote, cell: (r) => <>{r.remote}{r.over_remote_limit > 0 && <span className="text-amber-800"> ({r.over_remote_limit} فوق الحد)</span>}</> },
    num('head_absences', 'غياب رؤساء الأقسام'), num('warnings', 'إنذارات', true),
    { key: 'open', label: '', screenOnly: true, cell: (r) => <button type="button" onClick={() => pick(r.branch.id)} className="whitespace-nowrap font-medium text-primary-700 hover:underline" data-testid="bm-report-open">فتح التقرير</button> },
  ];
  return (
    <div className="space-y-6" data-testid="bm-report">
      <PrintHeading title={`تقرير اجتماعات الفروع — ${monthLabel(month)}`} />
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <MonthNav month={month} onMonth={setMonth} />
        <span className="ms-auto"><PdfButton title={`تقرير اجتماعات الفروع - ${monthLabel(month)}`} disabled={!data?.rows.length} /></span>
      </div>
      {isLoading ? <Spinner /> : error ? <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقرير')}</p> : !rows.length ? (
        <EmptyState icon={CalendarCheck2} title="لا فروع مفعّل لها الاجتماع اليومي" />
      ) : (
        <>
          <section className="space-y-4">
            <StatusLegend only={PARTS} />
            <ul className="space-y-5">
              {rows.map((r) => (
                <li key={r.branch.id} className="grid items-center gap-x-5 gap-y-1.5 md:grid-cols-[10rem_minmax(0,1fr)_7rem]">
                  <button type="button" onClick={() => pick(r.branch.id)} className="flex items-center gap-2 text-start font-semibold text-gray-900 hover:underline">
                    <span className="h-5 w-1 rounded-full" style={{ background: color(r.branch.id) }} />{r.branch.name}
                  </button>
                  <MonthBar r={r} onStatus={(s) => pick(r.branch.id, s)} />
                  <p className="flex items-baseline gap-2">
                    <span className="text-2xl font-semibold text-gray-900"><AnimatedNumber value={r.rate} format={(v) => pct(v)} /></span>
                    <Change d={r.rate !== null && prev(r) !== null ? r.rate - (prev(r) as number) : null} />
                  </p>
                </li>
              ))}
            </ul>
            <p className="text-xs text-gray-500">كل شريط = أيام عمل الشهر لحد دلوقتي. اضغط على أي جزء تشوف اجتماعاته. النسبة = اللي اتعقد (تم + ناقص + إثبات ضعيف) ÷ أيام العمل من غير المعفاة، والسهم = الفرق عن الشهر اللي فات لو ليه بيانات.</p>
          </section>
          <ProgramsCompare month={month} />
          <DataTable rows={rows} columns={columns} rowKey={(r) => r.branch.id} initial={{ key: 'rate', desc: true }} search={rows.length > 5 ? (r) => `${r.branch.institute} ${r.branch.name}` : undefined} searchLabel="بحث باسم الفرع" rowProps={() => ({ 'data-testid': 'bm-report-row' })} />
        </>
      )}
    </div>
  );
}
