/**
 * «معيار WKA» — تقييم الفرع الشهري بنموذج «(WKA)–Evaluation For Institute».
 * مدير الفرع يُدخل الأرقام ويرفق كشف الإثبات لكل قسم، والمدير التنفيذي يحدد
 * المستهدف وما لا ينطبق، والاجتماعات والتقارير الأسبوعية والتوصيات يحسبها
 * النظام. كل نسبة معادلتها مكتوبة جنبها.
 */
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BarChart3, ChevronLeft, ChevronRight, Download, Paperclip, Plus, Printer, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { downloadAttachment } from '../correspondence/content';
import { isWkaNode, wkaApi, type WkaConfig, type WkaLine, type WkaMonth, type WkaNode, type WkaProof, type WkaSection } from './api';

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 15));
}

function pctText(v: number | null): string {
  if (v === null) return '—';
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

function tone(v: number | null): string {
  if (v === null) return 'text-gray-400';
  if (v >= 85) return 'text-emerald-700';
  if (v >= 60) return 'text-amber-700';
  return 'text-red-700';
}

const STATUS_NOTE: Partial<Record<WkaLine['status'], string>> = {
  blank: 'text-red-600',
  no_target: 'text-gray-400',
  none: 'text-gray-400',
  off: 'text-gray-400',
};

function TrialBadge() {
  return (
    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800" data-testid="wka-trial">
      تجريبي
    </span>
  );
}

// --- the overview tab -------------------------------------------------------------------------

export function WkaOverview({ canConfig }: { canConfig: boolean }) {
  const [month, setMonth] = useState(thisMonth);
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'wka-overview', month], queryFn: () => wkaApi.overview(month) });
  return (
    <div className="space-y-3" data-testid="wka-overview">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" aria-label="الشهر السابق" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        <span className="text-sm font-medium text-gray-800" data-testid="wka-month">
          {monthLabel(month)}
        </span>
        <Button size="sm" variant="ghost" aria-label="الشهر التالي" disabled={month >= shiftMonth(thisMonth(), 1)} onClick={() => setMonth((m) => shiftMonth(m, 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        {data?.trial && <TrialBadge />}
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقييم')}</p>
      ) : !data?.rows.length ? (
        <EmptyState icon={BarChart3} title="لا فروع مفعّلة لك في متابعة الفروع" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-600">
              <tr>
                <th className="px-3 py-2 text-start">الفرع</th>
                <th className="px-3 py-2">المالي</th>
                <th className="px-3 py-2">التدريب</th>
                <th className="px-3 py-2">التسويق</th>
                <th className="px-3 py-2">الإداري</th>
                <th className="px-3 py-2">الأقسام</th>
                <th className="px-3 py-2">النهائي</th>
                <th className="px-3 py-2">الأرقام المُدخلة</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.map((r) => (
                <tr key={r.branch.id} data-testid="wka-row" data-branch={r.branch.name}>
                  <td className="px-3 py-2">
                    {r.branch.institute} — {r.branch.name}
                  </td>
                  {(['fin', 'trn', 'mkt', 'adm'] as const).map((k) => (
                    <td key={k} className={cn('px-3 py-2 text-center', tone(r.sections[k]))} dir="ltr">
                      {pctText(r.sections[k])}
                    </td>
                  ))}
                  <td className={cn('px-3 py-2 text-center font-semibold', tone(r.departments))} dir="ltr" data-testid="wka-row-depts">
                    {pctText(r.departments)}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className={cn('font-semibold', tone(r.final))} dir="ltr">
                      {pctText(r.final)}
                    </span>
                    {r.visit === null && <span className="block text-[11px] text-gray-500">بدون زيارة إشرافية</span>}
                  </td>
                  <td className="px-3 py-2 text-center text-xs text-gray-600">
                    {r.filled} من {r.expected}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <Link to={`/branch-meetings/wka/${r.wka_id}`} className="text-sm font-medium text-primary-700 hover:underline" data-testid="wka-open">
                      فتح
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="p-3 text-xs text-gray-500">
            الترتيب على درجة الأقسام عشان المقارنة تبقى عادلة بين فرع اتزار وفرع لسه متزارش. النهائي = (الأقسام + الزيارة الإشرافية) ÷ 2.
          </p>
        </Card>
      )}
      {canConfig && <WkaConfigCard />}
    </div>
  );
}

// --- standards, weights and programmes ---------------------------------------------------------

function WkaConfigCard() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['branch-meetings', 'wka-config'], queryFn: wkaApi.config, enabled: open });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [programs, setPrograms] = useState<WkaConfig['programs'] | null>(null);
  const [trial, setTrial] = useState<boolean | null>(null);
  const [newProgram, setNewProgram] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const cfg = data as WkaConfig;
      const overrides: Record<string, number> = {};
      for (const t of cfg.tunable) {
        const v = Number(draft[t.key] ?? t.value);
        if (Number.isFinite(v) && v !== cfg.defaults[t.key]) overrides[t.key] = v;
      }
      return wkaApi.saveConfig({ overrides, programs: programs ?? cfg.programs, trial: trial ?? cfg.trial });
    },
    onSuccess: (cfg) => {
      queryClient.setQueryData(['branch-meetings', 'wka-config'], cfg);
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'wka-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'wka'] });
      setDraft({});
      setPrograms(null);
      setTrial(null);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const list = programs ?? data?.programs ?? [];
  const dirty = Object.keys(draft).length > 0 || programs !== null || trial !== null;
  return (
    <Card className="space-y-3 p-4" data-testid="wka-config">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900">المعايير والأوزان</h3>
          <p className="text-xs text-gray-500">لو حاجة في النموذج طلعت محتاجة تعديل بعد التجربة، تتعدل من هنا من غير برمجة.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="wka-config-toggle">
          {open ? 'إخفاء' : 'عرض'}
        </Button>
      </div>
      {open && !data && <Spinner />}
      {open && data && (
        <>
          <label className="flex items-center gap-2 text-sm text-gray-800">
            <input type="checkbox" checked={trial ?? data.trial} onChange={(e) => setTrial(e.target.checked)} data-testid="wka-config-trial" />
            الدرجة تجريبية (تظهر «تجريبي» جنب كل درجة لحد ما نعتمدها)
          </label>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {data.tunable.map((t) => (
              <div key={t.key} className="flex items-center justify-between gap-2 text-sm">
                <Label htmlFor={`wka-cfg-${t.key}`} className="min-w-0 flex-1 text-gray-700">
                  {t.label}
                  <span className="text-xs text-gray-400"> · {t.what === 'weight' ? 'وزن' : 'المعيار'} (الأصل {NUM.format(data.defaults[t.key])})</span>
                </Label>
                <Input
                  id={`wka-cfg-${t.key}`}
                  className="h-8 w-20"
                  dir="ltr"
                  inputMode="decimal"
                  value={draft[t.key] ?? String(t.value)}
                  onChange={(e) => setDraft((d) => ({ ...d, [t.key]: e.target.value }))}
                  data-testid={`wka-cfg-${t.key}`}
                />
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <h4 className="text-sm font-medium text-gray-800">برامج «التنوع في التسجيل»</h4>
            <ul className="flex flex-wrap gap-1.5">
              {list.map((p) => (
                <li key={p.key} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-800" data-testid="wka-program">
                  {p.label}
                  <button type="button" aria-label={`حذف ${p.label}`} className="text-gray-500 hover:text-red-600" onClick={() => setPrograms(list.filter((x) => x.key !== p.key))}>
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <Input
                className="h-8"
                placeholder="اسم دبلوم أو دورة"
                value={newProgram}
                onChange={(e) => setNewProgram(e.target.value)}
                aria-label="برنامج جديد"
                data-testid="wka-program-new"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!newProgram.trim()}
                onClick={() => {
                  setPrograms([...list, { key: '', label: newProgram.trim() }]);
                  setNewProgram('');
                }}
                data-testid="wka-program-add"
              >
                <Plus className="h-4 w-4" />
                إضافة
              </Button>
            </div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="wka-config-save">
              حفظ المعايير
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

// --- the month page ------------------------------------------------------------------------------

interface Ctx {
  w: WkaMonth;
  values: Record<string, string>;
  targets: Record<string, string>;
  setValue: (key: string, v: string) => void;
  setTarget: (key: string, v: string) => void;
  toggleOff: (key: string) => void;
  offBusy: boolean;
}

const VALUE_HINT: Partial<Record<WkaLine['kind'], (l: WkaLine) => string>> = {
  target: () => 'الفعلي',
  low: () => 'الفعلي',
  std: (l) => `الفعلي · المعيار ${NUM.format(l.std ?? 0)}`,
  share: () => 'العدد',
  score: (l) => `من ${NUM.format(l.std ?? 0)}`,
  late: () => 'أيام',
  count: () => 'العدد',
  info: () => 'العدد',
};

function shown(v: number | null): string {
  return v === null ? '—' : NUM.format(v);
}

function OffToggle({ ctx, k, off }: { ctx: Ctx; k: string; off: boolean }) {
  if (!ctx.w.can_target) return null;
  return (
    <button
      type="button"
      disabled={ctx.offBusy}
      onClick={() => ctx.toggleOff(k)}
      className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium print:hidden', off ? 'bg-gray-200 text-gray-700' : 'text-gray-500 hover:bg-gray-100')}
      data-testid={`wka-off-${k}`}
      aria-pressed={off}
    >
      {off ? 'رجّعه للحساب' : 'لا ينطبق'}
    </button>
  );
}

function LineRow({ line, ctx }: { line: WkaLine; ctx: Ctx }) {
  const { w } = ctx;
  const scored = !['count', 'info'].includes(line.kind);
  const input = line.kind !== 'auto';
  const hasTarget = line.kind === 'target' || line.kind === 'low';
  const valueId = `wka-v-${line.key}`;
  const targetId = `wka-t-${line.key}`;
  return (
    <div
      className={cn('grid items-center gap-x-3 gap-y-1 py-2 sm:grid-cols-[minmax(0,1fr)_auto_4rem]', line.status === 'off' && 'opacity-60')}
      data-testid="wka-line"
      data-key={line.key}
      data-status={line.status}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm text-gray-900">{line.label}</span>
          {line.unit && <span className="text-xs text-gray-400">({line.unit})</span>}
          {scored && <OffToggle ctx={ctx} k={line.key} off={line.status === 'off'} />}
        </div>
        {line.formula && <p className={cn('text-xs text-gray-500', STATUS_NOTE[line.status])} data-testid="wka-formula">{line.formula}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {input &&
          (w.can_edit ? (
            <label className="flex items-center gap-1 text-xs text-gray-500" htmlFor={valueId}>
              {VALUE_HINT[line.kind]?.(line)}
              <Input
                id={valueId}
                className="h-8 w-28"
                dir="ltr"
                inputMode="decimal"
                value={ctx.values[line.key] ?? (line.value === null ? '' : String(line.value))}
                onChange={(e) => ctx.setValue(line.key, e.target.value)}
                data-testid={`wka-value-${line.key}`}
              />
            </label>
          ) : (
            <span className="text-sm text-gray-800" dir="ltr">
              {shown(line.value)}
            </span>
          ))}
        {hasTarget &&
          (w.can_target ? (
            <label className="flex items-center gap-1 text-xs text-gray-500" htmlFor={targetId}>
              المتوقع
              <Input
                id={targetId}
                className="h-8 w-28"
                dir="ltr"
                inputMode="decimal"
                value={ctx.targets[line.key] ?? (line.target === null ? '' : String(line.target))}
                onChange={(e) => ctx.setTarget(line.key, e.target.value)}
                data-testid={`wka-target-${line.key}`}
              />
            </label>
          ) : (
            <span className="text-xs text-gray-500">المتوقع {shown(line.target)}</span>
          ))}
      </div>
      <span className={cn('text-end text-sm font-semibold', tone(line.pct))} dir="ltr" data-testid="wka-pct">
        {scored ? pctText(line.pct) : ''}
      </span>
    </div>
  );
}

function NodeBody({ node, ctx }: { node: WkaNode; ctx: Ctx }) {
  return (
    <div className="divide-y divide-gray-100">
      {node.children.map((c) =>
        isWkaNode(c) ? (
          <div key={c.key} className={cn('my-2 rounded-lg border border-gray-200 p-3', c.status === 'off' && 'bg-gray-50')} data-testid="wka-node" data-key={c.key} data-status={c.status}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <h4 className="text-sm font-semibold text-gray-900">{c.label}</h4>
                  {c.weight > 0 && <OffToggle ctx={ctx} k={c.key} off={c.status === 'off'} />}
                </div>
                <p className="text-xs text-gray-500">{[c.note, c.formula].filter(Boolean).join(' — ')}</p>
              </div>
              {c.weight > 0 && (
                <span className={cn('text-base font-semibold', tone(c.pct))} dir="ltr" data-testid="wka-node-pct">
                  {pctText(c.pct)}
                </span>
              )}
            </div>
            {c.status !== 'off' && <NodeBody node={c} ctx={ctx} />}
          </div>
        ) : (
          <LineRow key={c.key} line={c} ctx={ctx} />
        ),
      )}
    </div>
  );
}

function ProofChip({ proof, onRemove }: { proof: WkaProof; onRemove?: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <span className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs text-gray-700" data-testid="wka-proof">
      <button
        type="button"
        disabled={busy}
        className="inline-flex items-center gap-1 hover:underline"
        onClick={async () => {
          setBusy(true);
          try {
            await downloadAttachment(proof);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Spinner size="sm" /> : <Download className="h-3.5 w-3.5" />}
        {proof.name}
      </button>
      {onRemove && (
        <button type="button" aria-label={`حذف ${proof.name}`} className="text-gray-400 hover:text-red-600 print:hidden" onClick={onRemove}>
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </span>
  );
}

function Proofs({ w, section }: { w: WkaMonth; section: WkaSection }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const apply = (next: WkaMonth) => {
    queryClient.setQueryData(['branch-meetings', 'wka', w.id], next);
    setError(null);
  };
  const add = useMutation({
    mutationFn: (files: File[]) => wkaApi.addProofs(w.id, section, files),
    onSuccess: apply,
    onError: (err) => setError(toUserMessage(err, 'تعذر رفع الملف')),
  });
  const remove = useMutation({
    mutationFn: (proofId: string) => wkaApi.removeProof(w.id, proofId),
    onSuccess: apply,
    onError: (err) => setError(toUserMessage(err, 'تعذر الحذف')),
  });
  const files = w.proofs[section] ?? [];
  if (!files.length && !w.can_edit) return <p className="pt-2 text-xs text-gray-400">لا يوجد كشف إثبات.</p>;
  const inputId = `wka-proof-${section}`;
  return (
    <div className="space-y-1.5 border-t border-gray-100 pt-3" data-testid="wka-proofs" data-section={section}>
      <p className="text-xs font-medium text-gray-600">كشف الإثبات</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {files.map((p) => (
          <ProofChip key={p.proof_id} proof={p} onRemove={w.can_edit ? () => remove.mutate(p.proof_id) : undefined} />
        ))}
        {w.can_edit && (
          <label htmlFor={inputId} className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-dashed border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 print:hidden">
            {add.isPending ? <Spinner size="sm" /> : <Paperclip className="h-3.5 w-3.5" />}
            إرفاق ملف
            <input
              id={inputId}
              type="file"
              multiple
              className="sr-only"
              data-testid={`wka-proof-input-${section}`}
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (list.length) add.mutate(list);
              }}
            />
          </label>
        )}
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

function SectionCard({ node, section, ctx }: { node: WkaNode; section: WkaSection; ctx: Ctx }) {
  return (
    <Card className="space-y-2 p-4 print:break-inside-avoid print:shadow-none" data-testid="wka-section" data-key={section}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900">{node.label}</h3>
          <p className="text-xs text-gray-500">{[node.note, section !== 'info' && node.formula].filter(Boolean).join(' — ')}</p>
        </div>
        {section !== 'info' && (
          <span className={cn('text-2xl font-semibold', tone(node.pct))} dir="ltr" data-testid="wka-section-pct">
            {pctText(node.pct)}
          </span>
        )}
      </div>
      <NodeBody node={node} ctx={ctx} />
      <Proofs w={ctx.w} section={section} />
    </Card>
  );
}

function cleanDraft(d: Record<string, string>): Record<string, string | null> {
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.trim() === '' ? null : v.trim()]));
}

function WkaMonthView({ w }: { w: WkaMonth }) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const dirty = Object.keys(values).length + Object.keys(targets).length > 0;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const apply = (next: WkaMonth) => {
    queryClient.setQueryData(['branch-meetings', 'wka', w.id], next);
    void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'wka-overview'] });
  };
  const save = useMutation({
    mutationFn: async () => {
      let next: WkaMonth | null = null;
      if (Object.keys(values).length) next = await wkaApi.save(w.id, 'values', cleanDraft(values));
      if (Object.keys(targets).length) next = await wkaApi.save(w.id, 'targets', cleanDraft(targets));
      return next as WkaMonth;
    },
    onSuccess: (next) => {
      apply(next);
      setValues({});
      setTargets({});
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const offMutation = useMutation({
    mutationFn: (keys: string[]) => wkaApi.setOff(w.id, keys),
    onSuccess: apply,
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const offKeys = (() => {
    const out: string[] = [];
    const walk = (n: WkaNode | WkaLine) => {
      if (n.status === 'off') out.push(n.key);
      if (isWkaNode(n)) n.children.forEach(walk);
    };
    walk(w.tree);
    return out;
  })();
  const ctx: Ctx = {
    w,
    values,
    targets,
    setValue: (k, v) => setValues((d) => ({ ...d, [k]: v })),
    setTarget: (k, v) => setTargets((d) => ({ ...d, [k]: v })),
    toggleOff: (k) => offMutation.mutate(offKeys.includes(k) ? offKeys.filter((x) => x !== k) : [...offKeys, k]),
    offBusy: offMutation.isPending,
  };
  const depts = w.tree.children.find((c) => c.key === 'depts') as WkaNode;
  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-16" data-testid="wka-page">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings?tab=wka" className="text-gray-500 hover:text-gray-800 print:hidden" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="flex-1 text-lg font-semibold text-gray-900">
          معيار WKA — {w.branch.name} ({monthLabel(w.month)})
        </h2>
        {w.trial && <TrialBadge />}
        <Button size="sm" variant="outline" className="print:hidden" onClick={() => window.print()}>
          <Printer className="h-4 w-4" />
          طباعة
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-gray-500">التقييم النهائي للفرع</p>
          <p className={cn('text-3xl font-semibold', tone(w.final))} dir="ltr" data-testid="wka-final">
            {pctText(w.final)}
          </p>
          <p className="text-xs text-gray-500">{w.visit === null ? 'بدون زيارة إشرافية — النهائي = تقييم الأقسام' : `الزيارة الإشرافية ${pctText(w.visit)}`}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-gray-500">تقييم الأقسام</p>
          <p className={cn('text-3xl font-semibold', tone(w.departments))} dir="ltr" data-testid="wka-departments">
            {pctText(w.departments)}
          </p>
          <p className="text-xs text-gray-500">{depts.formula}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-gray-500">الأرقام المُدخلة</p>
          <p className="text-3xl font-semibold text-gray-900" data-testid="wka-filled">
            {w.filled} <span className="text-base text-gray-500">من {w.expected}</span>
          </p>
          <p className="text-xs text-gray-500">
            {w.can_edit || w.can_target ? `التعديل متاح لحد ${new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(new Date(`${w.editable_until}T12:00:00`))}` : 'للاطلاع'}
          </p>
        </Card>
      </div>

      <Card className="p-4 text-sm text-gray-700">
        {w.can_edit
          ? 'اكتب أرقام الشهر في الخانات، وارفق كشف الإثبات لكل قسم. الخانة الفاضية بتتحسب صفر. المتوقع بيحطه المدير التنفيذي.'
          : w.can_target
            ? 'حدد المتوقع لكل بند. البند اللي ملوش متوقع مش بيدخل الحساب. «لا ينطبق» بتطلّع البند من الحساب للفرع ده الشهر ده بس.'
            : 'كل نسبة معادلتها مكتوبة تحتها.'}
      </Card>

      <SectionCard node={w.info} section="info" ctx={ctx} />
      {depts.children.filter(isWkaNode).map((sec) => (
        <SectionCard key={sec.key} node={sec} section={sec.key as WkaSection} ctx={ctx} />
      ))}
      <Card className="p-4" data-testid="wka-visit">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold text-gray-900">الزيارة الإشرافية من المدير التنفيذي</h3>
            <p className="text-xs text-gray-500">نصف الدرجة النهائية. حضوريًا أو عن بُعد، بمحضر وتقييم من 100. لو مفيش زيارة في الشهر، النهائي = تقييم الأقسام.</p>
          </div>
          <span className={cn('text-2xl font-semibold', tone(w.visit))} dir="ltr">
            {pctText(w.visit)}
          </span>
        </div>
      </Card>

      {(dirty || error) && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 bg-white p-3 shadow-lg print:hidden" data-testid="wka-savebar">
          <span className={cn('text-sm', error ? 'text-red-600' : 'text-gray-700')}>{error ?? 'عندك تعديلات لسه متحفظتش.'}</span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={!dirty}
              onClick={() => {
                setValues({});
                setTargets({});
                setError(null);
              }}
            >
              تراجع
            </Button>
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="wka-save">
              حفظ
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function WkaPage({ id }: { id: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'wka', id], queryFn: () => wkaApi.get(id) });
  if (isLoading) return <Spinner />;
  if (error || !data) return <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر فتح التقييم')}</p>;
  return <WkaMonthView w={data} />;
}

export function BranchWkaPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <WkaPage key={id} id={id} /> : null;
}
