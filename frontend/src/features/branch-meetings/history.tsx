/** «السجل»: شهر الاجتماعات خريطة (فرع × يوم)، وتحتها خط زمني بنفس الفلاتر. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarCheck2, Search } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Card, EmptyState, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { branchMeetingsApi, REASON_LABEL, STATUS_LABEL, type HistoryRow, type MeetingStatus } from './api';
import { PdfButton, PrintHeading } from './report-tools';
import { STATUS_MARK, StatusLegend, useBranchColor, useTip } from './viz';
import { dayLabel, isoDay, monthDays, thisMonth, weekday } from './time';
import { MonthNav } from './month-nav';
import { monthLabel } from './wka';

const STATUSES: MeetingStatus[] = ['held', 'partial', 'weak', 'missed', 'exempt', 'open'];
const nameOf = (s: MeetingStatus) => (s === 'exempt' ? 'معفى' : STATUS_LABEL[s]);

export function History() {
  const [month, setMonth] = useState(thisMonth);
  const [branch, setBranch] = useState('');
  const [status, setStatus] = useState<MeetingStatus | ''>('');
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'history', month], queryFn: () => branchMeetingsApi.history(month) });
  const color = useBranchColor();
  const tip = useTip();
  const rows = data ?? [];
  const branches = [...new Map(rows.map((r) => [r.branch.id, r.branch])).values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const matches = (r: HistoryRow) => (!branch || r.branch.id === branch) && (!status || r.status === status) && (!q.trim() || (r.manager?.full_name ?? '').includes(q.trim()));
  const found = rows.filter(matches);
  const filtered = Boolean(branch || status || q.trim());
  const days = monthDays(month);
  const today = isoDay(new Date());
  const byDay = [...new Set(found.map((r) => r.date))];
  const shownDays = all ? byDay : byDay.slice(0, 7);
  const count = (s: MeetingStatus) => rows.filter((r) => r.status === s && (!branch || r.branch.id === branch)).length;
  return (
    <div className="space-y-5">
      <PrintHeading title={`سجل اجتماعات الفروع — ${monthLabel(month)}`} />
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <MonthNav month={month} onMonth={(m) => { setMonth(m); setAll(false); }} />
        <select aria-label="الفرع" value={branch} onChange={(e) => setBranch(e.target.value)} className="h-8 rounded-lg border border-gray-300 bg-white pe-8 ps-3 text-sm">
          <option value="">كل الفروع</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <label className="relative">
          <Search className="pointer-events-none absolute start-2.5 top-2 h-4 w-4 text-gray-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="اسم المدير" aria-label="بحث باسم المدير" className="h-8 w-40 rounded-lg border border-gray-300 bg-white pe-2 ps-8 text-sm focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-100" />
        </label>
        {filtered && <button type="button" onClick={() => { setBranch(''); setStatus(''); setQ(''); }} className="text-sm font-medium text-primary-700 hover:underline">امسح الفلاتر</button>}
        <span className="ms-auto"><PdfButton title={`سجل اجتماعات الفروع - ${monthLabel(month)}`} disabled={!rows.length} /></span>
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل السجل')}</p>
      ) : !rows.length ? (
        <EmptyState icon={CalendarCheck2} title="لا اجتماعات في هذا الشهر" description="السجل بيعرض المحاضر اللي إنت مشارك فيها بس." />
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 print:hidden" role="group" aria-label="فلتر الحالة">
            {STATUSES.filter((s) => count(s) || s === status).map((s) => {
              const m = STATUS_MARK[s];
              return (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(status === s ? '' : s)} className={cn('flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors', status === s ? 'border-gray-900 bg-white text-gray-900' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400')}>
                  <span className={cn('flex h-4 w-4 items-center justify-center rounded text-white', m.fill)}><m.icon className="h-3 w-3" /></span>
                  {nameOf(s)} <bdi className="tabular-nums text-gray-500">{count(s)}</bdi>
                </button>
              );
            })}
          </div>
          <Card className="relative overflow-x-auto p-4" data-testid="bm-history-map">
            <table className="w-full border-separate border-spacing-[3px] text-center">
              <caption className="sr-only">اجتماعات {monthLabel(month)} لكل فرع ويوم</caption>
              <thead>
                <tr>
                  <th className="min-w-[6rem]" />
                  {days.map((d) => (
                    <th key={d} className={cn('text-[11px] font-normal leading-4 text-gray-500', d === today && 'font-semibold text-primary-700')}>
                      <span className="block">{weekday(d, 'narrow')}</span>
                      <bdi>{Number(d.slice(8))}</bdi>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {branches.map((b) => (
                  <tr key={b.id}>
                    <th className="whitespace-nowrap pe-2 text-start text-sm font-medium text-gray-900">
                      <span className="me-2 inline-block h-3 w-1 rounded-full align-middle" style={{ background: color(b.id) }} />
                      {b.name}
                    </th>
                    {days.map((d) => {
                      const r = rows.find((x) => x.branch.id === b.id && x.date === d);
                      if (!r) return <td key={d}><span className="mx-auto block h-7 min-w-[1.5rem] rounded-md bg-gray-100/70" title={`${dayLabel(d)}: ${d > today ? 'لسه ما جاش' : 'مفيش محضر'}`} /></td>;
                      const m = STATUS_MARK[r.status];
                      return (
                        <td key={d}>
                          <Link
                            to={`/branch-meetings/${r.id}`}
                            aria-label={`${b.name}، ${dayLabel(d)}: ${nameOf(r.status)}`}
                            className={cn('mx-auto flex h-7 min-w-[1.5rem] items-center justify-center rounded-md text-white transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 focus-visible:ring-offset-1', m.fill, !matches(r) && 'opacity-20')}
                            {...tip(<><b className="block">{nameOf(r.status)}</b>{b.name} · {dayLabel(d)}{r.absent > 0 && <span className="block">غياب: {r.absent}</span>}{r.mode === 'remote' && <span className="block">عن بُعد</span>}</>)}
                          >
                            <m.icon className="h-3.5 w-3.5" />
                          </Link>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 hidden print:block"><StatusLegend only={STATUSES} /></div>
          </Card>

          <section>
            <h3 className="mb-3 font-semibold text-gray-900">
              {filtered ? `${found.length} من ${rows.length} اجتماع` : `كل الاجتماعات (${rows.length})`}
            </h3>
            {!found.length && <p className="text-sm text-gray-600">مفيش اجتماعات بالفلاتر دي.</p>}
            <ol className="relative space-y-5 before:absolute before:bottom-2 before:start-[7px] before:top-2 before:w-px before:bg-gray-200">
              {byDay.map((d, i) => (
                <li key={d} className={cn('relative ps-7', !shownDays.includes(d) && 'hidden print:block')}>
                  <span className="absolute start-0 top-1.5 h-[15px] w-[15px] rounded-full border-2 border-primary-600 bg-gray-50" />
                  <p className="text-sm font-semibold text-gray-900">{dayLabel(d)}</p>
                  <ul className="mt-1 grid gap-x-6 md:grid-cols-2 xl:grid-cols-3">
                    {found.filter((r) => r.date === d).map((r) => {
                      const m = STATUS_MARK[r.status];
                      return (
                        <li key={r.id} className="bf-rise" style={{ animationDelay: `${Math.min(i, 6) * 30}ms` }}>
                          <Link to={`/branch-meetings/${r.id}`} className="flex items-start gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-white" data-testid="bm-history-row">
                            <span className={cn('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-white', m.fill)}><m.icon className="h-3 w-3" /></span>
                            <span className="min-w-0 text-sm">
                              <span className="font-medium text-gray-900">{r.branch.name}</span> <span className="text-gray-600">{nameOf(r.status)}</span>
                              <span className="flex flex-wrap gap-x-3 text-xs text-gray-500">
                                {r.manager && <span>{r.manager.full_name}</span>}
                                {r.mode === 'remote' && <span>عن بُعد{r.remote_reason ? ` (${REASON_LABEL[r.remote_reason]})` : ''}</span>}
                                {r.over_remote_limit && <span className="text-amber-800">بعد حد أيام «عن بُعد»</span>}
                                {r.absent > 0 && <span className="text-red-700">غياب: {r.absent}</span>}
                                {r.closed_by_system && r.status !== 'missed' && r.status !== 'exempt' && <span>قفله النظام</span>}
                              </span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ol>
            {byDay.length > 7 && (
              <button type="button" onClick={() => setAll((v) => !v)} className="mt-4 text-sm font-medium text-primary-700 hover:underline print:hidden">
                {all ? 'عرض آخر 7 أيام بس' : `عرض باقي الشهر (${byDay.length - 7} يوم)`}
              </button>
            )}
          </section>
        </>
      )}
    </div>
  );
}
