/**
 * «تقييم الموظفين» — رئيس القسم يقيّم موظفي الفرع، ومدير الفرع يقيّم رؤساء الأقسام،
 * مرة في الشهر. بعد الإرسال: المدير الإقليمي يعتمد، ثم المدير التنفيذي، وأيهما
 * يقدر يرجّعه للمقيّم بسبب. بعد الاعتماد النهائي التنفيذي أو المقيّم يرسله للموظف
 * PDF في مراسلة — الموظف مالوش شاشة هنا.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Plus, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { employeeEvalsApi, type EmployeeEval, type EmployeeEvalsPage, type EvalCriterion, type EvalKind } from './api';
import { MonthNav } from './month-nav';
import { thisMonth } from './time';
import { monthLabel, tone } from './wka';

const FIELD = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm';
const STATUS_TONE: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-700',
  manager: 'bg-amber-50 text-amber-800',
  regional: 'bg-amber-50 text-amber-800',
  executive: 'bg-amber-50 text-amber-800',
  returned: 'bg-red-50 text-red-700',
  approved: 'bg-emerald-50 text-emerald-800',
};

/** What the viewer evaluates, by the kinds in their list (up the ladder: 2027-01-02). One person can hold
 * two roles in a branch (a head who is also its regional manager), so a mixed list gets a general title. */
const MINE_TITLE: Record<EvalKind, string> = {
  staff: 'تقييم موظفي الفرع',
  head: 'تقييم رؤساء الأقسام',
  manager: 'تقييم مدير الفرع',
  regional: 'تقييم المديرين الإقليميين',
};

function mineTitle(rows: { kind: EvalKind }[]): string {
  const kinds = new Set(rows.map((r) => r.kind));
  return kinds.size === 1 ? MINE_TITLE[rows[0].kind] : 'تقييماتك';
}

function day(iso: string | null): string {
  return iso ? new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(new Date(iso)) : '';
}

function scoreText(v: number | null | undefined): string {
  return v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function Status({ ev }: { ev: EmployeeEval }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE[ev.status])} data-testid="ev-status">
      {ev.status_label}
      {ev.sent_at ? ' · أُرسل للموظف' : ''}
    </span>
  );
}

/** الدرجات وملاحظات المقيّم ومراحل الاعتماد — للقراءة. */
function EvalSummary({ ev }: { ev: EmployeeEval }) {
  return (
    <div className="space-y-3 text-sm">
      <table className="w-full">
        <tbody className="divide-y divide-gray-100">
          {ev.criteria.map((c) => (
            <tr key={c.key}>
              <td className="py-1.5">{c.label}</td>
              <td className="w-16 py-1.5 text-center text-xs text-gray-500" dir="ltr">{c.weight}%</td>
              <td className={cn('w-14 py-1.5 text-center font-semibold', tone(ev.scores[c.key] ?? null))} dir="ltr">
                {scoreText(ev.scores[c.key])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {ev.notes && <p className="whitespace-pre-line rounded-lg bg-gray-50 p-3 text-gray-800">{ev.notes}</p>}
      <ul className="space-y-0.5 text-xs text-gray-500">
        {ev.submitted_at && <li>قيّمه {ev.evaluator.full_name} — {day(ev.submitted_at)}</li>}
        {ev.manager_by && <li>اعتمده مدير الفرع {ev.manager_by.full_name} — {day(ev.manager_at)}</li>}
        {ev.regional_by && <li>اعتمده المدير الإقليمي {ev.regional_by.full_name} — {day(ev.regional_at)}</li>}
        {ev.approved_by && <li>اعتمده المدير التنفيذي {ev.approved_by.full_name} — {day(ev.approved_at)}</li>}
        {ev.sent_by && (
          <li>
            أرسله للموظف {ev.sent_by.full_name} — {day(ev.sent_at)}
            {ev.correspondence_id && (
              <>
                {' · '}
                <Link to={`/correspondence/${ev.correspondence_id}`} className="text-primary-700 hover:underline">
                  المراسلة المرسلة
                </Link>
              </>
            )}
          </li>
        )}
      </ul>
    </div>
  );
}

function draftOf(criteria: EvalCriterion[], ev: EmployeeEval | null): Record<string, string> {
  return Object.fromEntries(criteria.map((c) => [c.key, ev?.scores[c.key] == null ? '' : String(ev.scores[c.key])]));
}

function finalOf(criteria: EvalCriterion[], draft: Record<string, string>): number | null {
  const vals = criteria.map((c) => Number(draft[c.key]));
  if (criteria.some((c) => draft[c.key] === '' || draft[c.key] == null) || vals.some((v) => Number.isNaN(v))) return null;
  const total = criteria.reduce((n, c) => n + c.weight, 0);
  return total ? Math.round((criteria.reduce((n, c, i) => n + vals[i] * c.weight, 0) / total) * 10) / 10 : null;
}

/** نموذج المقيّم: درجة من 100 لكل بند وملاحظات، «حفظ مسودة» أو «إرسال للاعتماد». */
function EvalForm({ page, row, onDone }: { page: EmployeeEvalsPage; row: EmployeeEvalsPage['mine'][number]; onDone: (p: EmployeeEvalsPage) => void }) {
  const ev = row.eval;
  const criteria = ev && ev.status !== 'draft' && ev.status !== 'returned' ? ev.criteria : page.criteria;
  const [draft, setDraft] = useState(() => draftOf(criteria, ev));
  const [notes, setNotes] = useState(ev?.notes ?? '');
  const final = finalOf(criteria, draft);
  const save = useMutation({
    mutationFn: (submit: boolean) =>
      employeeEvalsApi.save({ branch: page.branch.id, month: page.month, employee: row.employee.id, scores: draft, notes, submit }),
    onSuccess: onDone,
  });
  return (
    <div className="space-y-3" data-testid="ev-form">
      {ev?.status === 'returned' && ev.return_reason && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" data-testid="ev-return-reason">
          أرجعه {ev.returned_by?.full_name}: {ev.return_reason}
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {criteria.map((c) => (
          <label key={c.key} className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2">
            <span className="text-sm text-gray-800">
              {c.label} <span className="text-xs text-gray-500">({c.weight}%)</span>
            </span>
            <span className="w-20 shrink-0">
              <Input
                aria-label={`درجة ${c.label}`}
                className="px-1 text-center"
                dir="ltr"
                inputMode="decimal"
                placeholder="من 100"
                value={draft[c.key] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [c.key]: e.target.value }))}
                data-testid={`ev-score-${c.key}`}
              />
            </span>
          </label>
        ))}
      </div>
      <textarea
        aria-label="ملاحظات المقيّم"
        rows={3}
        maxLength={3000}
        placeholder="ملاحظات على أداء الموظف (اختياري)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        className={FIELD}
        data-testid="ev-notes"
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-600">
          النهائي: <b className={cn('font-semibold', tone(final))} dir="ltr" data-testid="ev-final">{scoreText(final)}</b> من 100
        </span>
        <span className="ms-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => save.mutate(false)} disabled={save.isPending} data-testid="ev-save">
            حفظ مسودة
          </Button>
          <Button size="sm" onClick={() => save.mutate(true)} disabled={save.isPending || final === null} data-testid="ev-submit">
            إرسال للاعتماد
          </Button>
        </span>
      </div>
      <p className="text-xs text-gray-500">
        بعد الإرسال يعتمده: {row.chain}. التقييم ما بيتعدلش إلا لو اترجع لك.
      </p>
      {save.error && <p className="text-sm text-red-600">{toUserMessage(save.error, 'تعذر الحفظ')}</p>}
    </div>
  );
}

/** أزرار المعتمد والمرسل: اعتماد، إرجاع بسبب، إرسال للموظف، مسح المسودة. */
function EvalActions({ ev, onDone }: { ev: EmployeeEval; onDone: (p: EmployeeEvalsPage) => void }) {
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState('');
  const [sure, setSure] = useState<'send' | 'delete' | null>(null);
  const act = useMutation({
    mutationFn: (a: 'approve' | 'return' | 'send') => employeeEvalsApi.act(ev.id, a, reason),
    onSuccess: (p) => { setReturning(false); setReason(''); setSure(null); onDone(p); },
  });
  const remove = useMutation({ mutationFn: () => employeeEvalsApi.remove(ev.id), onSuccess: onDone });
  if (!ev.can_approve && !ev.can_return && !ev.can_send && !ev.can_delete) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {ev.can_approve && (
          <Button size="sm" onClick={() => act.mutate('approve')} disabled={act.isPending} data-testid="ev-approve">
            {ev.status === 'executive' ? 'اعتماد نهائي' : 'اعتماد وإحالة'}
          </Button>
        )}
        {ev.can_return && !returning && (
          <Button size="sm" variant="outline" onClick={() => setReturning(true)} data-testid="ev-return-open">
            إرجاع للمقيّم
          </Button>
        )}
        {ev.can_send && (sure === 'send' ? (
          <Button size="sm" onClick={() => act.mutate('send')} loading={act.isPending} loadingText="جارٍ الإرسال…" data-testid="ev-send-confirm">
            تأكيد الإرسال لـ{ev.employee.full_name}
          </Button>
        ) : (
          <Button size="sm" onClick={() => setSure('send')} data-testid="ev-send">
            إرسال التقييم للموظف
          </Button>
        ))}
        {ev.can_delete && (sure === 'delete' ? (
          <Button size="sm" variant="ghost" className="text-red-700" onClick={() => remove.mutate()} disabled={remove.isPending}>
            تأكيد مسح المسودة
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setSure('delete')}>
            مسح المسودة
          </Button>
        ))}
      </div>
      {sure === 'send' && <p className="text-xs text-gray-500">هيوصله التقييم PDF في مراسلة في «الوارد» بتاعه، ومش هيتبعت تاني.</p>}
      {returning && (
        <div className="space-y-2">
          <textarea
            aria-label="سبب الإرجاع"
            rows={2}
            maxLength={2000}
            placeholder="المقيّم يعدّل إيه؟"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={FIELD}
            data-testid="ev-return-reason-input"
          />
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => act.mutate('return')} disabled={act.isPending || !reason.trim()} data-testid="ev-return">
              إرجاع
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReturning(false)}>
              إلغاء
            </Button>
          </div>
        </div>
      )}
      {(act.error || remove.error) && <p className="text-sm text-red-600">{toUserMessage(act.error || remove.error, 'تعذر التنفيذ')}</p>}
    </div>
  );
}

function CriteriaConfig({ page, onSaved }: { page: EmployeeEvalsPage; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(page.criteria.map(({ key, label, weight }) => ({ key, label, weight: String(weight) })));
  useEffect(() => setItems(page.criteria.map(({ key, label, weight }) => ({ key, label, weight: String(weight) }))), [page.criteria]);
  const total = items.reduce((n, i) => n + (Number(i.weight) || 0), 0);
  const save = useMutation({ mutationFn: () => employeeEvalsApi.saveConfig(items), onSuccess: () => { setOpen(false); onSaved(); } });
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="ev-config-open">
        بنود التقييم وأوزانها
      </Button>
    );
  }
  return (
    <Card className="space-y-2 p-4" data-testid="ev-config">
      <h3 className="font-semibold text-gray-900">بنود تقييم الموظفين</h3>
      <p className="text-xs text-gray-500">كل بند درجته من 100، والنهائي = متوسطها بالأوزان. مجموع الأوزان 100. التقييمات اللي اتبعتت بتفضل على بنودها القديمة.</p>
      {items.map((i, n) => (
        <div key={`${i.key}-${n}`} className="flex items-center gap-2">
          <Input aria-label={`البند ${n + 1}`} maxLength={120} value={i.label} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === n ? { ...x, label: e.target.value } : x)))} />
          <span className="w-20 shrink-0">
            <Input aria-label={`وزن البند ${n + 1}`} dir="ltr" inputMode="numeric" className="text-center" value={i.weight} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === n ? { ...x, weight: e.target.value } : x)))} />
          </span>
          <Button size="sm" variant="ghost" aria-label="شيل" disabled={items.length <= 1} onClick={() => setItems((xs) => xs.filter((_, j) => j !== n))}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" disabled={items.length >= 12} onClick={() => setItems((xs) => [...xs, { key: '', label: '', weight: '' }])}>
          <Plus className="h-4 w-4" /> بند
        </Button>
        <span className={cn('ms-auto text-sm', total === 100 ? 'text-emerald-700' : 'text-red-700')}>المجموع {total}</span>
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || total !== 100 || items.some((i) => !i.label.trim())}>
          حفظ
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          إلغاء
        </Button>
      </div>
      {save.error && <p className="text-sm text-red-600">{toUserMessage(save.error, 'تعذر الحفظ')}</p>}
    </Card>
  );
}

export function EmployeeEvalsTab() {
  const qc = useQueryClient();
  const [branch, setBranch] = useState<string | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [openRow, setOpenRow] = useState<string | null>(null);
  const key = ['branch-meetings', 'employee-evals', branch, month];
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => employeeEvalsApi.get(branch, month) });
  const page = data?.page ?? null;
  const setPage = (p: EmployeeEvalsPage) => {
    qc.setQueryData(key, (old: { branches: unknown[] } | undefined) => (old ? { ...old, page: p } : old));
    qc.invalidateQueries({ queryKey: ['branch-meetings', 'employee-evals'] });
    setOpenRow(null);
  };
  const pending = page?.review.filter((r) => r.pending_me).length ?? 0;
  return (
    <div className="space-y-6" data-testid="ev-tab">
      <div className="flex flex-wrap items-center gap-2">
        {data && data.branches.length > 1 && (
          <select aria-label="الفرع" value={page?.branch.id ?? ''} onChange={(e) => setBranch(e.target.value)} className="max-w-full rounded-lg border border-gray-300 bg-white py-2 pe-8 ps-3 text-sm" data-testid="ev-branch">
            {data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.institute} — {b.name}{b.pending ? ` (${b.pending} بانتظارك)` : ''}
              </option>
            ))}
          </select>
        )}
        <MonthNav month={month} onMonth={(m) => { setMonth(m); setOpenRow(null); }} />
        {page?.can_configure && <span className="ms-auto"><CriteriaConfig page={page} onSaved={() => qc.invalidateQueries({ queryKey: ['branch-meetings', 'employee-evals'] })} /></span>}
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل تقييم الموظفين')}</p>
      ) : !page ? (
        <EmptyState icon={ClipboardCheck} title="لا فروع تقيّم موظفيها" />
      ) : (
        <>
          {(page.review.length > 0 || (page.role !== 'head' && page.role !== 'manager')) && (
            <section className="space-y-3" data-testid="ev-review">
              <h3 className="font-semibold text-gray-900">
                تقييمات {monthLabel(page.month)} {pending > 0 && <span className="text-sm font-normal text-amber-700">— {pending} بانتظار اعتمادك</span>}
              </h3>
              {page.review.length === 0 ? (
                <Card className="p-4 text-sm text-gray-500">مفيش تقييمات اتبعتت للاعتماد في الشهر ده.</Card>
              ) : (
                page.review.map((ev) => (
                  <Card key={ev.id} className={cn('space-y-3 p-4', ev.pending_me && 'ring-1 ring-amber-300')} data-testid="ev-review-row" data-name={ev.employee.full_name}>
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-gray-900">{ev.employee.full_name}</b>
                      {ev.job_title && <span className="text-xs text-gray-500">{ev.job_title}</span>}
                      <Status ev={ev} />
                      <span className="ms-auto text-sm">
                        <b className={cn('text-lg', tone(ev.final))} dir="ltr">{scoreText(ev.final)}</b>
                        <span className="text-gray-500"> {ev.grade}</span>
                      </span>
                    </div>
                    <p className="text-xs text-gray-500">
                      {ev.kind === 'head' ? 'رئيس قسم — قيّمه مدير الفرع' : ev.kind === 'manager' ? 'مدير الفرع — قيّمه المدير الإقليمي' : ev.kind === 'regional' ? 'مدير إقليمي — قيّمه المدير التنفيذي' : `قيّمه ${ev.department_label ? `رئيس ${ev.department_label}` : 'رئيس القسم'}`} {ev.evaluator.full_name}
                      {ev.status === 'returned' && ev.returned_by ? ` · أرجعه ${ev.returned_by.full_name}` : ''}
                    </p>
                    <EvalSummary ev={ev} />
                    <EvalActions ev={ev} onDone={setPage} />
                  </Card>
                ))
              )}
            </section>
          )}
          {page.mine.length > 0 && (
            <section className="space-y-3" data-testid="ev-mine">
              <h3 className="font-semibold text-gray-900">
                {mineTitle(page.mine)} — {monthLabel(page.month)}
              </h3>
              {!page.open && <p className="text-xs text-gray-500">التقييم الجديد للشهر الحالي أو اللي قبله بس — الشهر ده للقراءة.</p>}
              {page.mine.map((row) => {
                const ev = row.eval;
                const expanded = openRow === row.employee.id;
                return (
                  <Card key={row.employee.id} className="space-y-3 p-4" data-testid="ev-row" data-name={row.employee.full_name} data-kind={row.kind}>
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-gray-900">{row.employee.full_name}</b>
                      <span className="text-xs text-gray-500">{row.employee.job_title || row.kind_label}</span>
                      {ev && <Status ev={ev} />}
                      {ev && ev.final !== null && <b className={cn('ms-auto', tone(ev.final))} dir="ltr">{scoreText(ev.final)}</b>}
                      {row.taken ? (
                        <span className="ms-auto text-xs text-gray-500">قيّمه رئيس قسم تاني</span>
                      ) : (ev?.can_edit || (!ev && page.open)) && !expanded ? (
                        <Button size="sm" variant={ev ? 'outline' : 'primary'} className={cn(!ev && 'ms-auto')} onClick={() => setOpenRow(row.employee.id)} data-testid="ev-open">
                          {ev ? 'تعديل التقييم' : 'تقييم'}
                        </Button>
                      ) : null}
                    </div>
                    {expanded ? (
                      <EvalForm page={page} row={row} onDone={setPage} />
                    ) : ev && ev.status !== 'draft' && !ev.can_edit ? (
                      <EvalSummary ev={ev} />
                    ) : ev?.status === 'returned' && ev.return_reason ? (
                      <p className="text-sm text-red-700">اترجع لك: {ev.return_reason}</p>
                    ) : null}
                    {ev && !expanded && <EvalActions ev={ev} onDone={setPage} />}
                  </Card>
                );
              })}
            </section>
          )}
          {page.mine.length === 0 && page.review.length === 0 && (page.role === 'head' || page.role === 'manager') && (
            <Card className="p-4 text-sm text-gray-500">مفيش موظفين تقيّمهم في الشهر ده.</Card>
          )}
        </>
      )}
    </div>
  );
}
