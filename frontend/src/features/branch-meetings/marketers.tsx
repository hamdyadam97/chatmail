/**
 * «أرقام المسوقين» — المسوقين أسماء بس. مدير الفرع أو رئيس قسم التسويق يدخل أرقام
 * كل مسوّق كل أسبوع، ومدير الفرع (أو التنفيذي) يحدد المستهدف الشهري، والأسبوع
 * متوقع منه الربع. التقييم = متوسط الفعلي ÷ المتوقع للأرقام اللي ليها مستهدف.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Megaphone, Plus, Trash2, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { PdfButton, PrintHeading } from './report-tools';
import { AnimatedNumber, Segmented, toneHex, useTip } from './viz';
import { marketersApi, type MarketerFigures, type MarketersPage } from './api';
import { monthLabel, pctText, tone } from './wka';

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
type Mode = 'week' | 'target' | 'month';

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function saturdayOf(d: Date): string {
  return isoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 1) % 7)));
}

function shiftWeek(iso: string, weeks: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDay(new Date(y, m - 1, d + 7 * weeks));
}

function shortDay(iso: string): string {
  return new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(new Date(`${iso}T12:00:00`));
}

function shown(v: number | null | undefined): string {
  return v == null ? '—' : NUM.format(v);
}

function draftOf(f: MarketerFigures): Record<string, string> {
  return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v == null ? '' : String(v)]));
}

/** لوحة المنافسة: رقم واحد في المرة، وكل مسوّق شريطه قصاد المتوقع منه. */
function Leaderboard({ page, mode }: { page: MarketersPage; mode: 'week' | 'month' }) {
  const [metric, setMetric] = useState('score');
  const tip = useTip();
  const chosen = metric === 'score' || page.metrics.some((x) => x.key === metric) ? metric : 'score';
  const rows = page.marketers
    .filter((m) => !m.removed)
    .map((m) => {
      if (chosen === 'score') return { m, value: mode === 'week' ? m.week_score : m.month_score, goal: null as number | null };
      const t = m.target[chosen] ?? null;
      return { m, value: m[mode][chosen] ?? null, goal: t === null ? null : mode === 'week' ? t / 4 : t };
    })
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const max = chosen === 'score' ? 100 : Math.max(1, ...rows.map((r) => Math.max(r.value ?? 0, r.goal ?? 0)));
  return (
    <section className="space-y-4 print:hidden" data-testid="mk-board">
      <Segmented label="الرقم" value={chosen} onChange={setMetric} options={[['score', 'التقييم'], ...page.metrics.map((x) => [x.key, x.label] as [string, string])]} />
      <ol key={`${chosen}-${mode}`} className="space-y-3">
        {rows.map(({ m, value, goal }, i) => {
          const share = chosen === 'score' ? value : goal ? ((value ?? 0) / goal) * 100 : null;
          return (
            <li key={m.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[1.5rem_10rem_minmax(0,1fr)_9rem]">
              <span className="text-lg font-semibold text-gray-400">{i + 1}</span>
              <span className="truncate text-sm font-medium text-gray-900">{m.name}</span>
              <span className="relative order-last col-span-3 block h-6 rounded-md bg-gray-100 sm:order-none sm:col-span-1" {...tip(<><b className="block">{chosen === 'score' ? pctText(value) : shown(value)}</b>{m.name}{goal !== null && <span className="block">المتوقع {NUM.format(goal)}</span>}</>)}>
                <span className="bf-grow block h-full rounded-md" style={{ width: `${Math.min(100, ((value ?? 0) / max) * 100)}%`, background: share === null ? '#57529a' : toneHex(share) }} />
                {goal !== null && <span className="absolute -inset-y-1 w-0.5 rounded bg-gray-900" style={{ insetInlineStart: `calc(${Math.min(100, (goal / max) * 100)}% - 1px)` }} />}
              </span>
              <span className="text-sm">
                <b className="font-semibold text-gray-900"><AnimatedNumber value={value} format={(v) => (chosen === 'score' ? pctText(v) : shown(v))} /></b>
                {goal !== null && <span className="text-xs text-gray-600"> من <bdi>{NUM.format(goal)}</bdi></span>}
              </span>
            </li>
          );
        })}
      </ol>
      {chosen !== 'score' && <p className="text-xs text-gray-500">الخط الرأسي = المتوقع {mode === 'week' ? 'في الأسبوع (ربع المستهدف الشهري)' : 'في الشهر'}.</p>}
    </section>
  );
}

function FigureRow({ page, m, mode, onDone }: { page: MarketersPage; m: MarketersPage['marketers'][number]; mode: Mode; onDone: (p: MarketersPage) => void }) {
  const source = mode === 'target' ? m.target : mode === 'month' ? m.month : m.week;
  const editable = !m.removed && (mode === 'week' ? page.can_write : mode === 'target' ? page.can_target : false);
  const [draft, setDraft] = useState<Record<string, string>>(() => draftOf(source));
  useEffect(() => setDraft(draftOf(source)), [source]);
  const dirty = editable && page.metrics.some((x) => (draft[x.key] ?? '') !== (source[x.key] == null ? '' : String(source[x.key])));
  const save = useMutation({
    mutationFn: () =>
      mode === 'target' ? marketersApi.saveTargets(m.id, page.month, page.week_start, draft) : marketersApi.saveWeek(m.id, page.week_start, draft),
    onSuccess: onDone,
  });
  const score = mode === 'week' ? m.week_score : mode === 'month' ? m.month_score : null;
  return (
    <tr className={cn(m.removed && 'text-gray-400')} data-testid="mk-row" data-name={m.name}>
      <td className="px-2 py-2 font-medium">
        <span className={cn(m.removed && 'line-through')}>{m.name}</span>
      </td>
      {page.metrics.map((x) => (
        <td key={x.key} className="px-1 py-1 text-center">
          {editable ? (
            <span className="mx-auto block w-20"><Input
              aria-label={`${x.label} — ${m.name}`}
              className="px-1 text-center"
              dir="ltr"
              inputMode="decimal"
              value={draft[x.key] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [x.key]: e.target.value }))}
              data-testid={`mk-${mode}-${x.key}`}
            /></span>
          ) : (
            <span dir="ltr">{shown(source[x.key])}</span>
          )}
          {mode !== 'target' && m.target[x.key] ? (
            <span className="block text-[10px] text-gray-400" dir="ltr">
              / {NUM.format(mode === 'week' ? (m.target[x.key] as number) / 4 : (m.target[x.key] as number))}
            </span>
          ) : null}
        </td>
      ))}
      {mode !== 'target' && (
        <td className={cn('px-2 py-2 text-center font-semibold', tone(score))} dir="ltr" data-testid={`mk-${mode}-score`}>
          {pctText(score)}
        </td>
      )}
      <td className="px-2 py-2 text-center">
        {editable && (
          <Button size="sm" onClick={() => save.mutate()} disabled={!dirty || save.isPending} data-testid={`mk-${mode}-save`}>
            حفظ
          </Button>
        )}
        {save.error && <span className="block text-xs text-red-600">{toUserMessage(save.error, 'تعذر الحفظ')}</span>}
      </td>
    </tr>
  );
}

function MetricsConfig({ page, onSaved }: { page: MarketersPage; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(page.metrics.map(({ key, label }) => ({ key, label })));
  useEffect(() => setItems(page.metrics.map(({ key, label }) => ({ key, label }))), [page.metrics]);
  const save = useMutation({ mutationFn: () => marketersApi.saveConfig(items), onSuccess: () => { setOpen(false); onSaved(); } });
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="mk-config-open">
        الأرقام اللي بتتابع لكل مسوّق
      </Button>
    );
  }
  return (
    <Card className="space-y-2 p-4">
      <h3 className="font-semibold text-gray-900">أرقام المسوّق الأسبوعية</h3>
      {items.map((i, n) => (
        <div key={`${i.key}-${n}`} className="flex items-center gap-2">
          <Input aria-label={`الرقم ${n + 1}`} maxLength={120} value={i.label} onChange={(e) => setItems((xs) => xs.map((x, j) => (j === n ? { ...x, label: e.target.value } : x)))} />
          <Button size="sm" variant="ghost" aria-label="شيل" disabled={items.length <= 1} onClick={() => setItems((xs) => xs.filter((_, j) => j !== n))}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button size="sm" variant="ghost" disabled={items.length >= 12} onClick={() => setItems((xs) => [...xs, { key: '', label: '' }])}>
        <Plus className="h-4 w-4" /> رقم
      </Button>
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

export function MarketersTab() {
  const qc = useQueryClient();
  const [branch, setBranch] = useState<string | null>(null);
  const [week, setWeek] = useState(() => saturdayOf(new Date()));
  const [mode, setMode] = useState<Mode>('week');
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const key = ['branch-meetings', 'marketers', branch, week];
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => marketersApi.get(branch, week) });
  const page = data?.page ?? null;
  const setPage = (p: MarketersPage) => {
    qc.setQueryData(key, (old: { branches: unknown[] } | undefined) => (old ? { ...old, page: p } : old));
    qc.invalidateQueries({ queryKey: ['branch-meetings', 'wka'] });
  };
  const add = useMutation({ mutationFn: () => marketersApi.add(page!.branch.id, name), onSuccess: () => { setName(''); qc.invalidateQueries({ queryKey: ['branch-meetings', 'marketers'] }); } });
  const remove = useMutation({ mutationFn: (id: string) => marketersApi.remove(id), onSuccess: () => { setConfirm(null); qc.invalidateQueries({ queryKey: ['branch-meetings', 'marketers'] }); } });
  const thisWeek = saturdayOf(new Date());
  const title = `أرقام المسوقين - ${page?.branch.name ?? ''} - ${mode === 'week' ? `أسبوع ${week}` : monthLabel(page?.month ?? week.slice(0, 7))}`;
  return (
    <div className="space-y-6" data-testid="mk-tab">
      <PrintHeading title={title} />
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {data && data.branches.length > 1 && (
          <select aria-label="الفرع" value={page?.branch.id ?? ''} onChange={(e) => setBranch(e.target.value)} className="max-w-full rounded-lg border border-gray-300 bg-white py-2 pe-8 ps-3 text-sm" data-testid="mk-branch">
            {data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.institute} — {b.name}
              </option>
            ))}
          </select>
        )}
        <Button size="sm" variant="ghost" aria-label="الأسبوع السابق" onClick={() => setWeek((w) => shiftWeek(w, -1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        <span className="text-sm font-medium text-gray-800" data-testid="mk-week">
          {page ? `${shortDay(page.week_start)} – ${shortDay(page.week_end)}` : '…'}
        </span>
        <Button size="sm" variant="ghost" aria-label="الأسبوع التالي" disabled={week >= thisWeek} onClick={() => setWeek((w) => shiftWeek(w, 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="ms-auto flex gap-1" role="tablist">
          {([['week', 'أرقام الأسبوع'], ['target', 'المستهدف الشهري'], ['month', 'إجمالي الشهر']] as Array<[Mode, string]>).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={mode === k}
              onClick={() => setMode(k)}
              className={cn('rounded-full px-3 py-1 text-xs font-medium', mode === k ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}
              data-testid={`mk-mode-${k}`}
            >
              {label}
            </button>
          ))}
        </div>
        <PdfButton title={title} disabled={!page?.marketers.length} />
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل أرقام المسوقين')}</p>
      ) : !page ? (
        <EmptyState icon={Megaphone} title="لا فروع تتابع أرقام مسوقيها" />
      ) : (
        <>
          {page.locked && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">تقييم WKA للشهر ده اتسلّم بالتعهد — الأرقام للقراءة بس.</p>}
          {mode === 'week' && !page.can_write && page.can_edit_marketers && !page.locked && (
            <p className="text-xs text-gray-500">الأرقام بتتدخل للأسبوع الحالي واللي قبله بس.</p>
          )}
          {page.marketers.length === 0 ? (
            <Card className="p-4 text-sm text-gray-500">لسه مفيش مسوقين. ضيف أسماء المسوقين الأول.</Card>
          ) : (
            <>
            {mode !== 'target' && page.marketers.some((m) => !m.removed) && <Leaderboard page={page} mode={mode} />}
            <Card className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-xs text-gray-600">
                  <tr>
                    <th className="px-2 py-2 text-start">المسوّق</th>
                    {page.metrics.map((x) => (
                      <th key={x.key} className="px-1 py-2">
                        {x.label}
                      </th>
                    ))}
                    {mode !== 'target' && <th className="px-2 py-2">التقييم</th>}
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {page.marketers.map((m) => (
                    <FigureRow key={`${m.id}-${mode}`} page={page} m={m} mode={mode} onDone={setPage} />
                  ))}
                  {mode !== 'target' && (
                    <tr className="bg-gray-50 font-medium" data-testid="mk-total">
                      <td className="px-2 py-2">الإجمالي</td>
                      {page.metrics.map((x) => (
                        <td key={x.key} className="px-1 py-2 text-center" dir="ltr">
                          {shown(page.totals[mode === 'month' ? 'month' : 'week'][x.key])}
                        </td>
                      ))}
                      <td colSpan={2} />
                    </tr>
                  )}
                </tbody>
              </table>
              <p className="p-3 text-xs text-gray-500">
                {mode === 'week'
                  ? 'الرقم الصغير تحت كل خانة = المتوقع في الأسبوع (ربع المستهدف الشهري). التقييم = متوسط الفعلي ÷ المتوقع للأرقام اللي ليها مستهدف.'
                  : mode === 'month'
                    ? `إجمالي أسابيع ${monthLabel(page.month)} (${page.weeks_in_month} أسابيع بتبدأ فيه) قصاد المستهدف الشهري.`
                    : `المستهدف الشهري لـ${monthLabel(page.month)}. يحدده مدير الفرع أو المدير التنفيذي.`}
                {page.metrics.some((x) => x.wka) && ' العروض والمسجلين منها بيظهر مجموعهم جنب بندهم في معيار WKA.'}
              </p>
            </Card>
            </>
          )}
          {page.can_edit_marketers && (
            <Card className="space-y-2 p-4 print:hidden" data-testid="mk-list">
              <h3 className="font-semibold text-gray-900">قائمة المسوقين</h3>
              <ul className="flex flex-wrap gap-2">
                {page.marketers.filter((m) => !m.removed).map((m) => (
                  <li key={m.id} className="flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1 text-sm">
                    {m.name}
                    {confirm === m.id ? (
                      <Button size="sm" variant="ghost" className="h-6 px-1 text-red-700" onClick={() => remove.mutate(m.id)} disabled={remove.isPending}>
                        تأكيد الشيل
                      </Button>
                    ) : (
                      <button type="button" aria-label={`شيل ${m.name}`} onClick={() => setConfirm(m.id)}>
                        <Trash2 className="h-3.5 w-3.5 text-gray-500" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim()) add.mutate();
                }}
              >
                <div className="min-w-0 flex-1">
                  <Label htmlFor="mk-name">اسم مسوّق جديد</Label>
                  <Input id="mk-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} data-testid="mk-name" />
                </div>
                <Button type="submit" variant="outline" disabled={!name.trim() || add.isPending} data-testid="mk-add">
                  <Plus className="h-4 w-4" /> إضافة
                </Button>
              </form>
              {(add.error || remove.error) && <p className="text-sm text-red-600">{toUserMessage(add.error || remove.error, 'تعذر الحفظ')}</p>}
            </Card>
          )}
          {page.can_configure && <MetricsConfig page={page} onSaved={() => qc.invalidateQueries({ queryKey: ['branch-meetings', 'marketers'] })} />}
        </>
      )}
    </div>
  );
}
