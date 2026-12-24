/**
 * «زيارات الفصول» — المدربين أسماء بس. مدير الفرع أو رئيس قسم التدريب يزور
 * فصل ويقيّم كل بند من 1 لـ 5، والنظام بيقترح مدرب كل يوم (الأقل زيارات)،
 * ونسبة الزيارات من المطلوب (زيارتين لكل مدرب) بند في قسم التدريب في معيار WKA.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, GraduationCap, Plus, Trash2, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { PdfButton, PrintHeading } from './report-tools';
import { AnimatedNumber, Ring, toneHex, useTip } from './viz';
import { monthDays } from './time';
import { classVisitsApi, type ClassVisit, type ClassVisitsPage } from './api';
import { monthLabel, pctText, shiftMonth, thisMonth, tone } from './wka';

const FIELD = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm';
const LEVELS = ['', '1 — ضعيف', '2 — مقبول', '3 — جيد', '4 — جيد جدًا', '5 — ممتاز'];

function dayLabel(iso: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${iso}T12:00:00`));
}

function useSetPage(branch: string | null, month: string) {
  const qc = useQueryClient();
  return (page: ClassVisitsPage) => {
    qc.setQueryData(['branch-meetings', 'class-visits', branch, month], (old: { branches: unknown[] } | undefined) =>
      old ? { ...old, page } : old,
    );
    qc.invalidateQueries({ queryKey: ['branch-meetings', 'wka'] });
  };
}

function VisitForm({ page, trainerId, onTrainer, onSaved }: {
  page: ClassVisitsPage;
  trainerId: string;
  onTrainer: (id: string) => void;
  onSaved: (p: ClassVisitsPage) => void;
}) {
  const [day, setDay] = useState(page.today);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [course, setCourse] = useState('');
  const [present, setPresent] = useState('');
  const [notes, setNotes] = useState('');
  const active = page.trainers.filter((t) => !t.removed);
  const filled = page.rubric.filter((i) => scores[i.key]).length;
  const total = page.rubric.reduce((sum, i) => sum + (scores[i.key] ?? 0), 0);
  const save = useMutation({
    mutationFn: () =>
      classVisitsApi.record({
        branch: page.branch.id,
        trainer: trainerId,
        date: day,
        scores,
        course,
        present: present === '' ? null : Number(present),
        notes,
      }),
    onSuccess: (p) => {
      setScores({});
      setCourse('');
      setPresent('');
      setNotes('');
      onSaved(p);
    },
  });
  return (
    <Card className="space-y-3 p-4" data-testid="cv-form">
      <h3 className="font-semibold text-gray-900">تسجيل زيارة فصل</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="cv-trainer">المدرب</Label>
          <select id="cv-trainer" value={trainerId} onChange={(e) => onTrainer(e.target.value)} className={FIELD} data-testid="cv-trainer">
            <option value="">اختار المدرب</option>
            {active.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.visits} من {page.target})
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="cv-date">التاريخ</Label>
          <Input id="cv-date" type="date" value={day} min={`${page.month}-01`} max={page.today} onChange={(e) => setDay(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="cv-course">الدورة أو المجموعة (اختياري)</Label>
          <Input id="cv-course" maxLength={120} value={course} onChange={(e) => setCourse(e.target.value)} data-testid="cv-course" />
        </div>
        <div>
          <Label htmlFor="cv-present">الطلاب الحاضرين (اختياري)</Label>
          <Input id="cv-present" type="number" min={0} max={1000} value={present} onChange={(e) => setPresent(e.target.value)} data-testid="cv-present" />
        </div>
      </div>
      <div className="space-y-2">
        {page.rubric.map((i) => (
          <div key={i.key} className="flex flex-wrap items-center gap-2">
            <label htmlFor={`cv-score-${i.key}`} className="min-w-0 flex-1 text-sm text-gray-800">
              {i.label}
            </label>
            <select
              id={`cv-score-${i.key}`}
              value={scores[i.key] ?? ''}
              onChange={(e) => setScores((s) => ({ ...s, [i.key]: Number(e.target.value) }))}
              className="w-40 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              data-testid={`cv-score-${i.key}`}
            >
              {LEVELS.map((label, n) => (
                <option key={n} value={n || ''} disabled={n === 0}>
                  {label || 'الدرجة'}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <div>
        <Label htmlFor="cv-notes">ملاحظات (اختياري)</Label>
        <textarea id="cv-notes" rows={3} maxLength={3000} value={notes} onChange={(e) => setNotes(e.target.value)} className={FIELD} data-testid="cv-notes" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => save.mutate()} disabled={!trainerId || filled < page.rubric.length || save.isPending} data-testid="cv-save">
          حفظ الزيارة
        </Button>
        {filled > 0 && (
          <span className="text-sm text-gray-600">
            الدرجة: <span dir="ltr">{total} / {page.rubric.length * page.max}</span>
            {filled === page.rubric.length && (
              <span className={cn('ms-1 font-semibold', tone((total / (page.rubric.length * page.max)) * 100))} dir="ltr">
                ({pctText(Math.round((total / (page.rubric.length * page.max)) * 1000) / 10)})
              </span>
            )}
          </span>
        )}
        {save.error && <span className="text-sm text-red-600">{toUserMessage(save.error, 'تعذر حفظ الزيارة')}</span>}
      </div>
    </Card>
  );
}

/** المطلوب لكل مدرب خانات: المليانة زيارة اتعملت. الزيادة عن المطلوب بتتكتب رقم. */
function Pips({ done, target }: { done: number; target: number }) {
  return (
    <span className="flex items-center gap-1" aria-hidden="true">
      {Array.from({ length: target }, (_, i) => <span key={i} className={cn('h-3 w-5 rounded', i < done ? 'bf-grow bg-emerald-600' : 'bg-gray-200')} />)}
      {done > target && <bdi className="text-xs font-medium text-emerald-700">+{done - target}</bdi>}
    </span>
  );
}

/** أيام الشهر، وعلى كل يوم زياراته بلون درجتها. */
function VisitStrip({ page }: { page: ClassVisitsPage }) {
  const tip = useTip();
  const days = monthDays(page.month.slice(0, 7));
  return (
    <div className="flex items-end gap-1 overflow-x-auto pb-1" role="group" aria-label="زيارات الشهر يوم بيوم">
      {days.map((d) => {
        const list = page.visits.filter((v) => v.date === d);
        return (
          <div key={d} className="flex min-w-[1.35rem] flex-1 flex-col items-center gap-1">
            {list.map((v) => (
              <a key={v.id} href={`#cv-visit-${v.id}`} aria-label={`${v.trainer.name}، ${dayLabel(d)}: ${pctText(v.score)}`} className="bf-rise h-6 w-full rounded transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600" style={{ background: toneHex(v.score) }} {...tip(<><b className="block">{pctText(v.score)}</b>{v.trainer.name} · {dayLabel(d)}</>)} />
            ))}
            {!list.length && <span className="h-1 w-full rounded bg-gray-200" />}
            <bdi className={cn('text-[10px]', d === page.today ? 'font-semibold text-primary-700' : 'text-gray-500')}>{Number(d.slice(8))}</bdi>
          </div>
        );
      })}
    </div>
  );
}

function Trainers({ page, onDone, onVisit }: { page: ClassVisitsPage; onDone: (p: ClassVisitsPage) => void; onVisit: (id: string) => void }) {
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => classVisitsApi.addTrainer(page.branch.id, name),
    onSuccess: (p) => {
      setName('');
      onDone(p);
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => classVisitsApi.removeTrainer(id), onSuccess: (p) => { setConfirm(null); onDone(p); } });
  return (
    <Card className="space-y-3 p-4" data-testid="cv-trainers">
      <h3 className="font-semibold text-gray-900">المدربين</h3>
      {page.trainers.length === 0 ? (
        <p className="text-sm text-gray-500">لسه مفيش مدربين. ضيف أسماء المدربين عشان الزيارات تتحسب.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {page.trainers.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm" data-testid="cv-trainer-row" data-name={t.name}>
              <span className={cn('min-w-0 flex-1 font-medium', t.removed ? 'text-gray-400 line-through' : 'text-gray-900')}>{t.name}</span>
              <Pips done={t.visits} target={page.target} />
              <span className={cn('w-20 text-xs', t.visits >= page.target ? 'text-emerald-700' : 'text-gray-600')} data-testid="cv-trainer-visits">
                {t.visits} من {page.target} زيارة
              </span>
              <span className="w-24 text-xs text-gray-500">
                {t.avg !== null ? (
                  <>
                    متوسط <span dir="ltr">{pctText(t.avg)}</span>
                  </>
                ) : (
                  'لا زيارات'
                )}
              </span>
              {page.can_write && !t.removed && (
                <Button size="sm" variant="ghost" onClick={() => onVisit(t.id)}>
                  زيارة
                </Button>
              )}
              {page.can_edit_trainers && !t.removed &&
                (confirm === t.id ? (
                  <span className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="text-red-700" onClick={() => remove.mutate(t.id)} disabled={remove.isPending}>
                      تأكيد الشيل
                    </Button>
                    <Button size="sm" variant="ghost" aria-label="إلغاء" onClick={() => setConfirm(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </span>
                ) : (
                  <Button size="sm" variant="ghost" aria-label={`شيل ${t.name}`} onClick={() => setConfirm(t.id)}>
                    <Trash2 className="h-4 w-4 text-gray-500" />
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {page.can_edit_trainers && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) add.mutate();
          }}
        >
          <div className="min-w-0 flex-1">
            <Label htmlFor="cv-trainer-name">اسم مدرب جديد</Label>
            <Input id="cv-trainer-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="cv-trainer-name" />
          </div>
          <Button type="submit" variant="outline" disabled={!name.trim() || add.isPending} data-testid="cv-trainer-add">
            <Plus className="h-4 w-4" /> إضافة
          </Button>
        </form>
      )}
      {(add.error || remove.error) && <p className="text-sm text-red-600">{toUserMessage(add.error || remove.error, 'تعذر الحفظ')}</p>}
    </Card>
  );
}

function VisitRow({ v, onDone }: { v: ClassVisit; onDone: (p: ClassVisitsPage) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({ mutationFn: () => classVisitsApi.remove(v.id), onSuccess: onDone });
  return (
    <li id={`cv-visit-${v.id}`} className="scroll-mt-4 rounded-lg px-2 py-2 transition-colors target:bg-primary-50" data-testid="cv-visit">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button type="button" className="min-w-0 flex-1 text-start" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="font-medium text-gray-900">{v.trainer.name}</span>
          <span className="ms-2 text-xs text-gray-500">
            {dayLabel(v.date)} · {v.visitor?.full_name}
            {v.course && ` · ${v.course}`}
            {v.present !== null && ` · ${v.present} طالب`}
          </span>
        </button>
        <span className={cn('font-semibold', tone(v.score))} dir="ltr" data-testid="cv-visit-score">
          {pctText(v.score)}
        </span>
        {v.can_delete &&
          (confirm ? (
            <Button size="sm" variant="ghost" className="text-red-700" onClick={() => remove.mutate()} disabled={remove.isPending}>
              تأكيد الحذف
            </Button>
          ) : (
            <Button size="sm" variant="ghost" aria-label="حذف الزيارة" onClick={() => setConfirm(true)}>
              <Trash2 className="h-4 w-4 text-gray-500" />
            </Button>
          ))}
      </div>
      {open && (
        <div className="mt-2 space-y-1 rounded bg-gray-50 p-2 text-xs text-gray-700">
          {v.scores.map((x) => (
            <p key={x.key}>
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">{x.label}</span>
                <span className="flex gap-0.5" aria-hidden="true">{Array.from({ length: x.max }, (_, i) => <span key={i} className={cn('h-2 w-4 rounded-sm', i < x.score ? 'bg-primary-500' : 'bg-gray-200')} />)}</span>
                <span dir="ltr">{x.score} / {x.max}</span>
              </span>
            </p>
          ))}
          {v.notes && <p className="whitespace-pre-line pt-1 text-gray-800">{v.notes}</p>}
        </div>
      )}
      {remove.error && <p className="text-xs text-red-600">{toUserMessage(remove.error, 'تعذر الحذف')}</p>}
    </li>
  );
}

function FormConfig({ page, onSaved }: { page: ClassVisitsPage; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(page.rubric);
  const [target, setTarget] = useState(String(page.target));
  useEffect(() => {
    setItems(page.rubric);
    setTarget(String(page.target));
  }, [page.rubric, page.target]);
  const save = useMutation({
    mutationFn: () => classVisitsApi.saveConfig({ items, target: Number(target) }),
    onSuccess: () => {
      setOpen(false);
      onSaved();
    },
  });
  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="cv-config-open">
        نموذج الزيارة والمطلوب في الشهر
      </Button>
    );
  }
  return (
    <Card className="space-y-3 p-4" data-testid="cv-config">
      <h3 className="font-semibold text-gray-900">نموذج زيارة الفصل</h3>
      <p className="text-xs text-gray-500">كل بند بيتقيّم من 1 لـ 5. التعديل بيسري على الزيارات الجديدة بس.</p>
      {items.map((i, n) => (
        <div key={`${i.key}-${n}`} className="flex items-center gap-2">
          <Input
            aria-label={`البند ${n + 1}`}
            maxLength={120}
            value={i.label}
            onChange={(e) => setItems((xs) => xs.map((x, j) => (j === n ? { ...x, label: e.target.value } : x)))}
          />
          <Button size="sm" variant="ghost" aria-label="شيل البند" disabled={items.length <= 1} onClick={() => setItems((xs) => xs.filter((_, j) => j !== n))}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button size="sm" variant="ghost" disabled={items.length >= 12} onClick={() => setItems((xs) => [...xs, { key: '', label: '' }])}>
        <Plus className="h-4 w-4" /> بند
      </Button>
      <div className="w-48">
        <Label htmlFor="cv-target">زيارات لكل مدرب في الشهر</Label>
        <Input id="cv-target" type="number" min={1} max={10} value={target} onChange={(e) => setTarget(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || items.some((i) => !i.label.trim())}>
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

export function ClassVisitsTab() {
  const qc = useQueryClient();
  const [branch, setBranch] = useState<string | null>(null);
  const [month, setMonth] = useState(thisMonth);
  const [trainerId, setTrainerId] = useState('');
  const { data, isLoading, error } = useQuery({
    queryKey: ['branch-meetings', 'class-visits', branch, month],
    queryFn: () => classVisitsApi.get(branch, month),
  });
  const setPage = useSetPage(branch, month);
  const page = data?.page ?? null;
  const title = `زيارات الفصول - ${page?.branch.name ?? ''} - ${monthLabel(month)}`;
  const writes = Boolean(page?.can_write && page.trainers.some((t) => !t.removed));
  const pick = (id: string) => {
    setTrainerId(id);
    document.getElementById('cv-trainer')?.scrollIntoView({ block: 'center' });
  };
  return (
    <div className="space-y-6" data-testid="cv-tab">
      <PrintHeading title={title} />
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {data && data.branches.length > 1 && (
          <select
            aria-label="الفرع"
            value={page?.branch.id ?? ''}
            onChange={(e) => {
              setBranch(e.target.value);
              setTrainerId('');
            }}
            className="max-w-full rounded-lg border border-gray-300 bg-white py-2 pe-8 ps-3 text-sm"
            data-testid="cv-branch"
          >
            {data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.institute} — {b.name}
              </option>
            ))}
          </select>
        )}
        <Button size="sm" variant="ghost" aria-label="الشهر السابق" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        <span className="text-sm font-medium text-gray-800">{monthLabel(month)}</span>
        <Button size="sm" variant="ghost" aria-label="الشهر التالي" disabled={month >= thisMonth()} onClick={() => setMonth((m) => shiftMonth(m, 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="ms-auto">
          <PdfButton title={title} disabled={!page} />
        </span>
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل زيارات الفصول')}</p>
      ) : !page ? (
        <EmptyState icon={GraduationCap} title="لا فروع تتابع زيارات فصولها" />
      ) : (
        <>
          <section className="grid items-center gap-x-8 gap-y-4 md:grid-cols-[auto_minmax(0,1fr)]">
            <div className="flex items-center gap-4" data-testid="cv-progress">
              <Ring value={page.progress.pct} color={toneHex(page.progress.pct)} size={96}>
                <span className="text-lg font-semibold text-gray-900"><AnimatedNumber value={page.progress.pct} format={pctText} /></span>
              </Ring>
              <div className="max-w-[15rem] text-sm">
                <p className="font-semibold text-gray-900">الزيارات من المطلوب</p>
                <p className="text-gray-600">{page.progress.detail}</p>
                <p className="text-xs text-gray-500">{page.target} لكل مدرب، وبيدخل في قسم التدريب في WKA</p>
              </div>
            </div>
            <div className="min-w-0 space-y-3">
              <VisitStrip page={page} />
              <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="cv-suggestion">
                <span className="text-gray-600">مقترح النهارده:</span>
                {page.suggestion ? (
                  <>
                    <span className="font-semibold text-gray-900" data-testid="cv-suggestion-name">{page.suggestion.name}</span>
                    {page.can_write && (
                      <Button size="sm" variant="outline" onClick={() => pick(page.suggestion!.id)} data-testid="cv-suggestion-visit">
                        سجّل زيارته
                      </Button>
                    )}
                    <span className="text-xs text-gray-500">الأقل زيارات الشهر ده. تقدر تزور أي مدرب تاني عادي.</span>
                  </>
                ) : (
                  <span className="text-gray-700">
                    {page.month !== thisMonth() ? 'الاقتراح للشهر الحالي بس.' : page.trainers.length ? 'كل المدربين خدوا زياراتهم الشهر ده.' : 'ضيف المدربين الأول.'}
                  </span>
                )}
              </div>
            </div>
          </section>
          {page.locked && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">تقييم WKA للشهر ده اتسلّم بالتعهد — الزيارات للقراءة بس.</p>}
          <div className={cn('grid items-start gap-6', writes && 'xl:grid-cols-[minmax(0,1fr)_26rem]')}>
            {writes && (
              <div className="xl:sticky xl:top-0 xl:order-2 print:hidden">
                <VisitForm page={page} trainerId={trainerId} onTrainer={setTrainerId} onSaved={(p) => { setTrainerId(''); setPage(p); }} />
              </div>
            )}
            <div className={cn('grid min-w-0 items-start gap-6', !writes && 'lg:grid-cols-2')}>
              <Trainers page={page} onDone={setPage} onVisit={pick} />
              <Card className="p-4" data-testid="cv-visits">
                <h3 className="font-semibold text-gray-900">زيارات الشهر ({page.visits.length})</h3>
                {page.visits.length === 0 ? (
                  <p className="mt-1 text-sm text-gray-600">لا زيارات مسجلة الشهر ده.</p>
                ) : (
                  <ul className="mt-1 divide-y divide-gray-100">
                    {page.visits.map((v) => (
                      <VisitRow key={v.id} v={v} onDone={setPage} />
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
          {page.can_configure && <FormConfig page={page} onSaved={() => qc.invalidateQueries({ queryKey: ['branch-meetings', 'class-visits'] })} />}
        </>
      )}
    </div>
  );
}
