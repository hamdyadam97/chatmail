/** «تقرير الشهر المفصّل» لفرع: التوصيات اتعملت ولا لأ وفي كام يوم، وتقارير الأقسام، والقرارات،
 *  والتسويق حسب البرنامج قدام المستهدف. رئيس القسم بيشوف قسمه بس. */
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { branchMeetingsApi, DEPT_LABEL, STATUS_LABEL, type MonthAction, type MonthDetail, type ProgramStat } from './api';
import { Stat } from './highlights';
import { MonthNav } from './month-nav';
import { fieldSummary, groupEntries, PdfButton, PrintHeading } from './report-tools';
import { AnimatedNumber, Bar, Change, Segmented, STATUS_MARK, toneHex } from './viz';
import { dayLabel, pct, shortDay, thisMonth } from './time';
import { monthLabel } from './wka';
import { BoxFilesByDay } from './box-files';
import { NoneSummary } from './nothing-new';

const num = (v: number | null) => (v === null ? '—' : String(v));
const days = (n: number) => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يوم`);

/** حالة التوصية بالكلام: اتعملت إمتى وبعد كام يوم، أو مفتوحة من كام يوم. */
function actionState(a: MonthAction): [string, string] {
  if (a.status === 'dropped') return ['أُلغيت', 'text-gray-500'];
  if (a.status === 'done') {
    const when = a.done_at ? shortDay(a.done_at.slice(0, 10)) : '';
    const took = a.done_days === null ? '' : a.done_days === 0 ? ' في نفس اليوم' : ` بعد ${days(a.done_days)}`;
    return [`تمت ${when}${took}${a.done_in_month ? '' : ' (بعد الشهر)'}`, 'text-emerald-700'];
  }
  return [`مفتوحة من ${days(a.open_days ?? 0)}`, a.overdue ? 'text-red-700' : 'text-amber-700'];
}

type ActionFilter = 'all' | 'open' | 'overdue' | 'done' | 'dropped';

function ActionsSection({ r }: { r: MonthDetail }) {
  const [filter, setFilter] = useState<ActionFilter>(r.actions_summary.overdue > 0 ? 'overdue' : 'all');
  const sm = r.actions_summary;
  const list = r.actions.filter((a) =>
    filter === 'all' ? true : filter === 'open' ? a.status === 'open' : filter === 'overdue' ? a.overdue : a.status === filter,
  );
  return (
    <Card className="space-y-3 p-4" data-testid="bm-month-actions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-gray-900">التوصيات ومتابعتها ({r.actions.length})</h3>
        <Segmented
          label="عرض التوصيات"
          value={filter}
          onChange={setFilter}
          options={[['all', 'الكل'], ['open', `مفتوحة ${r.actions.filter((a) => a.status === 'open').length}`], ['overdue', `متأخرة ${sm.overdue}`], ['done', `تمت ${r.actions.filter((a) => a.status === 'done').length}`], ['dropped', `أُلغيت ${sm.dropped}`]]}
        />
      </div>
      {!list.length ? (
        <p className="text-sm text-gray-600">{r.actions.length ? 'مفيش توصيات بالحالة دي.' : 'مفيش توصيات الشهر ده.'}</p>
      ) : (
        <ul className="divide-y divide-gray-100 text-sm">
          {list.map((a) => {
            const [label, tone] = actionState(a);
            return (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5" data-testid="bm-month-action" data-status={a.status} data-overdue={a.overdue ? '1' : '0'}>
                <div className="min-w-0 flex-1">
                  <p className={cn('whitespace-pre-wrap text-gray-900', a.status === 'dropped' && 'text-gray-500 line-through')}>{a.text}</p>
                  <p className="text-xs text-gray-500">
                    {a.department ? DEPT_LABEL[a.department] : 'عامة'} · اتكتبت {shortDay(a.date)}
                    {a.carried && ' (من شهر سابق)'}
                    {a.done_by && a.status === 'done' && ` · علّمها ${a.done_by}`}
                  </p>
                  {a.orders.map((o, i) => (
                    <p key={i} className="text-xs text-gray-600">
                      مهمة: {o.assignee} — {o.status === 'created' ? 'أُنشئت المهمة' : 'بانتظار إنشاء المهمة'}
                    </p>
                  ))}
                </div>
                <span className={cn('flex items-center gap-1 whitespace-nowrap text-xs font-semibold', tone)} data-testid="bm-month-action-state">
                  {a.overdue && <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
                  {label}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-gray-500">
        النسبة = اللي اتعمل قبل آخر الشهر ÷ توصيات الشهر (المكتوبة فيه واللي فضلت مفتوحة من قبله)، من غير الملغاة. المتأخرة = مفتوحة أكتر من {days(sm.overdue_after)}.
      </p>
    </Card>
  );
}

function TargetsEditor({ r, onDone }: { r: MonthDetail; onDone: () => void }) {
  const queryClient = useQueryClient();
  const programs = r.programs ?? [];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(programs.map((p) => [p.key, p.target ? String(p.target) : ''])));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => branchMeetingsApi.saveTargets({ branch_id: r.branch.id, month: r.month, targets: Object.fromEntries(programs.map((p) => [p.key, values[p.key] ? Number(values[p.key]) : null])) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'month-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'programs'] });
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر حفظ المستهدف')),
  });
  return (
    <div className="space-y-3 rounded-lg bg-gray-50 p-3" data-testid="bm-targets">
      <p className="text-sm font-medium text-gray-900">مستهدف التسجيل لشهر {monthLabel(r.month)}</p>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {programs.map((p) => (
          <label key={p.key} className="block text-xs text-gray-700">
            {p.label}
            <input
              type="number"
              min={0}
              inputMode="numeric"
              value={values[p.key] ?? ''}
              onChange={(e) => setValues({ ...values, [p.key]: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm"
              data-testid="bm-target-input"
              data-program={p.key}
            />
          </label>
        ))}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>إلغاء</Button>
        <Button size="sm" loading={save.isPending} onClick={() => save.mutate()} data-testid="bm-targets-save">حفظ المستهدف</Button>
      </div>
    </div>
  );
}

function ProgramRow({ p }: { p: ProgramStat }) {
  return (
    <tr data-testid="bm-program" data-program={p.key}>
      <td className="px-3 py-2 font-medium text-gray-900">{p.label}</td>
      <td className="px-3 py-2 tabular-nums">{num(p.inquiries)}</td>
      <td className="px-3 py-2 font-semibold tabular-nums text-gray-900" data-testid="bm-program-registered">{num(p.registered)}</td>
      <td className="px-3 py-2 tabular-nums">{p.target ?? <span className="text-gray-400">لم يُحدد</span>}</td>
      <td className="min-w-[9rem] px-3 py-2">
        {p.achievement === null ? <span className="text-xs text-gray-400">—</span> : (
          <div className="space-y-1">
            <bdi className="text-sm font-semibold" style={{ color: toneHex(p.achievement) }} data-testid="bm-program-achievement">{pct(p.achievement)}</bdi>
            <Bar value={p.achievement} color={toneHex(p.achievement)} height={6} />
          </div>
        )}
      </td>
      <td className="px-3 py-2 tabular-nums">{p.conversion === null ? '—' : pct(p.conversion)}</td>
      <td className="px-3 py-2">{p.last_registered === null ? <span className="text-xs text-gray-400">—</span> : <span className="flex items-center gap-1.5"><Change d={p.change} unit="مسجل" /><span className="text-xs text-gray-500">({p.last_registered})</span></span>}</td>
      <td className="px-3 py-2 text-xs text-gray-700">
        {p.projection === null ? '—' : (
          <>
            <bdi className="font-semibold">{p.projection}</bdi>
            {p.target ? <span className={cn(p.projection >= p.target ? 'text-emerald-700' : 'text-red-700')}> {p.projection >= p.target ? 'هيحقق المستهدف' : `ناقص ${p.target - p.projection}`}</span> : null}
          </>
        )}
      </td>
    </tr>
  );
}

function ProgramsSection({ r }: { r: MonthDetail }) {
  const [editing, setEditing] = useState(false);
  const programs = r.programs ?? [];
  const reg = programs.reduce((n, p) => n + (p.registered ?? 0), 0);
  const inq = programs.reduce((n, p) => n + (p.inquiries ?? 0), 0);
  const target = programs.reduce((n, p) => n + (p.target ?? 0), 0);
  return (
    <Card className="space-y-3 p-4" data-testid="bm-month-programs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900">التسويق حسب البرنامج</h3>
          <p className="text-xs text-gray-600">
            المسجلين {reg}{target > 0 && ` من مستهدف ${target} (${pct(Math.round((100 * reg) / target))})`} · الاستفسارات {inq}
          </p>
        </div>
        {r.can_target && !editing && <Button size="sm" variant="outline" className="print:hidden" onClick={() => setEditing(true)} data-testid="bm-targets-edit">تحديد المستهدف</Button>}
      </div>
      {editing && <TargetsEditor r={r} onDone={() => setEditing(false)} />}
      {!programs.length ? <p className="text-sm text-gray-600">لا برامج — تتضاف من الإعدادات.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="text-xs text-gray-500">
              <tr className="border-b border-gray-200">
                {['البرنامج', 'الاستفسارات', 'المسجلين', 'المستهدف', 'تحقيق المستهدف', 'التحويل', 'عن الشهر اللي فات', 'المتوقع لآخر الشهر'].map((h) => <th key={h} scope="col" className="px-3 py-2 text-start font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {programs.map((p) => <ProgramRow key={p.key} p={p} />)}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-gray-500">
        الأرقام من خانات البرامج في تقرير قسم التسويق اليومي. التحويل = المسجلين ÷ الاستفسارات. المتوقع = المسجلين لحد النهارده بنفس المعدل لآخر أيام عمل الشهر.
      </p>
    </Card>
  );
}

/** «تقارير الأقسام في الاجتماعات»: كل قسم كتب كام من الاجتماعات المنعقدة، واللي ما كتبش خالص يبان الأول بالأحمر. */
function CoverageSection({ r }: { r: MonthDetail }) {
  const rows = r.coverage ?? [];
  if (!rows.length) return null;
  const none = rows.filter((c) => c.written === 0);
  return (
    <Card className="space-y-3 p-4" data-testid="bm-month-coverage">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-gray-900">تقارير الأقسام في الاجتماعات</h3>
        {none.length > 0 && (
          <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-800" data-testid="bm-month-coverage-none">
            {none.length === 1 ? 'قسم ما كتبش ولا تقرير' : `${none.length} أقسام ما كتبتش ولا تقرير`}
          </span>
        )}
      </div>
      <ul className="divide-y divide-gray-100 text-sm">
        {rows.map((c) => {
          const rate = c.expected ? Math.round((100 * c.written) / c.expected) : null;
          return (
            <li key={c.department} className="space-y-1 py-2" data-testid="bm-month-coverage-row" data-dept={c.department} data-written={c.written}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-gray-900">{c.label}</span>
                <span className={cn('text-xs', c.written === 0 ? 'font-medium text-red-700' : 'text-gray-600')}>
                  {c.written === 0 ? `ما كتبش ولا تقرير من ${c.expected} اجتماع` : `كتب ${c.written} من ${c.expected} اجتماع`}
                </span>
              </div>
              <Bar value={rate} color={toneHex(rate)} height={6} />
              {c.missing.length > 0 && c.written > 0 && (
                <p className="text-xs text-gray-500">ما كتبش يوم: {c.missing.map(shortDay).join('، ')}</p>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-gray-500">بيتحسب على الاجتماعات اللي اتعقدت بس. «القسم الإداري» بيتحسب لما يبقى له رئيس في الفرع.</p>
    </Card>
  );
}

function Report({ r }: { r: MonthDetail }) {
  const sm = r.actions_summary;
  const held = r.meetings ? r.meetings.held + r.meetings.partial + r.meetings.weak : 0;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {r.meetings && (
          <Stat label="انعقاد الاجتماعات" note={`اتعقد ${held} من ${r.meetings.working_days - r.meetings.exempt} يوم عمل`}>
            <p className="text-2xl font-semibold" style={{ color: toneHex(r.meetings.rate) }}><AnimatedNumber value={r.meetings.rate} format={pct} /></p>
          </Stat>
        )}
        <Stat label="تنفيذ التوصيات" note={`اتعمل ${sm.done} من ${sm.total}`}>
          <p className="text-2xl font-semibold" style={{ color: toneHex(sm.rate) }} data-testid="bm-month-rate"><AnimatedNumber value={sm.rate} format={pct} /></p>
          <div className="mt-2"><Bar value={sm.rate} color={toneHex(sm.rate)} height={6} /></div>
        </Stat>
        <Stat label="توصيات متأخرة" note={`مفتوحة أكتر من ${days(sm.overdue_after)}`}>
          <p className={cn('text-2xl font-semibold', sm.overdue > 0 ? 'text-red-700' : 'text-gray-900')} data-testid="bm-month-overdue">{sm.overdue}</p>
        </Stat>
        <Stat label="متوسط مدة التنفيذ" note="من كتابة التوصية لحد ما اتعلّمت «تمت»">
          <p className="text-2xl font-semibold text-gray-900">{sm.avg_days === null ? '—' : days(Math.round(sm.avg_days))}</p>
        </Stat>
      </div>

      {r.programs && <ProgramsSection r={r} />}
      <ActionsSection r={r} />
      <CoverageSection r={r} />

      {r.reports.length > 0 ? r.reports.map((d) => (
        <Card key={d.department} className="space-y-2 p-4" data-testid="bm-month-dept" data-dept={d.department}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-gray-900">{d.label}</h3>
            <span className={cn('text-xs', d.approved < d.days ? 'text-amber-800' : 'text-gray-500')}>كتب {days(d.days)} · اعتمد المدير {d.approved}</span>
          </div>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
            {d.fields.map((f) => (
              <div key={f.label} className={cn(f.kind === 'text' && 'sm:col-span-2')}>
                <dt className="text-xs text-gray-500">{f.label}</dt>
                <dd className="font-medium text-gray-900">{f.kind === 'text' ? null : fieldSummary(f)}</dd>
                {f.kind === 'text' && groupEntries(f.entries).map((e) => (
                  <dd key={e.dates[0]} className="whitespace-pre-wrap text-gray-800">
                    <span className="text-xs text-gray-500">{e.dates.map(shortDay).join('، ')}: </span>
                    {e.value}
                  </dd>
                ))}
                <BoxFilesByDay files={f.files} day={shortDay} />
                <NoneSummary f={f} />
              </div>
            ))}
          </dl>
        </Card>
      )) : <Card className="p-4 text-sm text-gray-600">مفيش تقارير أقسام الشهر ده.</Card>}

      {(r.decisions.length > 0 || r.directives.length > 0) && (
        <Card className="space-y-2 p-4">
          <h3 className="font-semibold text-gray-900">{r.scope === 'full' ? 'القرارات وتوجيهات المدير' : 'توجيهات المدير'}</h3>
          <ul className="space-y-1.5 text-sm">
            {[...r.decisions.map((d) => ({ ...d, label: 'قرار' })), ...r.directives].sort((a, b) => a.date.localeCompare(b.date)).map((d, i) => (
              <li key={i} className="whitespace-pre-wrap"><span className="text-xs text-gray-500">{shortDay(d.date)} · {d.label}: </span>{d.text}</li>
            ))}
          </ul>
        </Card>
      )}

      {r.marketers && r.marketers.some((m) => m.total !== null) && (
        <Card className="space-y-2 p-4">
          <h3 className="font-semibold text-gray-900">أرقام المسوقين في الشهر</h3>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            {r.marketers.map((m) => <div key={m.key}><dt className="text-xs text-gray-500">{m.label}</dt><dd className="font-semibold text-gray-900">{num(m.total)}</dd></div>)}
          </dl>
        </Card>
      )}

      <Card className="overflow-x-auto">
        <h3 className="border-b border-gray-100 p-4 font-semibold text-gray-900">أيام الشهر ({r.days.length})</h3>
        {!r.days.length ? <p className="p-4 text-sm text-gray-600">مفيش محاضر الشهر ده.</p> : (
          <table className="w-full text-sm">
            <tbody className="divide-y divide-gray-100">
              {r.days.map((d) => {
                const m = STATUS_MARK[d.status];
                return (
                  <tr key={d.date}>
                    <td className="px-4 py-2">{dayLabel(d.date)}</td>
                    <td className="px-4 py-2"><span className="inline-flex items-center gap-1.5"><span className={cn('flex h-4 w-4 items-center justify-center rounded text-white', m.fill)}><m.icon className="h-2.5 w-2.5" /></span>{d.status === 'exempt' ? 'معفى' : STATUS_LABEL[d.status]}{d.mode === 'remote' && ' · عن بُعد'}</span></td>
                    <td className="px-4 py-2 text-xs text-gray-600">{d.reports > 0 && `تقارير ${d.reports}`}{d.absent > 0 && <span className="text-red-700"> · غياب {d.absent}</span>}</td>
                    <td className="px-4 py-2 text-end print:hidden">{d.meeting_id && <Link to={`/branch-meetings/${d.meeting_id}`} className="text-xs text-primary-700 hover:underline">المحضر</Link>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

export function MonthDetailPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || thisMonth();
  const setMonth = (m: string) => setParams((p) => { p.set('month', m); return p; }, { replace: true });
  const { data: r, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'month-detail', id, month], queryFn: () => branchMeetingsApi.monthDetail(id, month) });
  const title = r ? `تقرير الشهر المفصل - ${r.branch.name} - ${monthLabel(month)}` : '';
  return (
    <div className="mx-auto max-w-5xl space-y-5" data-testid="bm-month-detail">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Link to={`/branch-meetings?tab=report&branch=${id}`} className="flex items-center gap-1 text-sm text-primary-700 hover:underline"><ArrowRight className="h-4 w-4" />تقرير الشهر</Link>
        <span className="ms-auto flex items-center gap-2">
          <MonthNav month={month} onMonth={setMonth} />
          <PdfButton title={title} disabled={!r} />
        </span>
      </div>
      {isLoading ? <Spinner /> : error || !r ? <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر فتح التقرير')}</p> : (
        <>
          <PrintHeading title={title} />
          <header>
            <h2 className="text-xl font-semibold text-gray-900" data-testid="bm-month-title">{r.branch.name} — تقرير الشهر المفصّل</h2>
            <p className="text-sm text-gray-600">{r.branch.institute} · {monthLabel(month)}</p>
            {r.scope === 'department' && <p className="mt-1 text-sm text-gray-700" data-testid="bm-month-scope">بتشوف {r.departments.map((d) => d.label).join(' و')} بس.</p>}
          </header>
          <Report key={`${r.branch.id}-${r.month}`} r={r} />
        </>
      )}
    </div>
  );
}
