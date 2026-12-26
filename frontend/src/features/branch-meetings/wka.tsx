/**
 * «معيار WKA» — تقييم الفرع الشهري بنموذج «(WKA)–Evaluation For Institute».
 * مدير الفرع يُدخل الأرقام ويرفق كشف الإثبات لكل قسم، والمدير التنفيذي يحدد
 * المستهدف وما لا ينطبق، والاجتماعات والتقارير الأسبوعية والتوصيات يحسبها
 * النظام. كل نسبة معادلتها مكتوبة جنبها.
 */
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BarChart3, CalendarPlus, ChevronLeft, ChevronRight, Download, ExternalLink, Lock, Mail, Paperclip, PenLine, Plus, TrendingUp, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { saveBlob } from '../../shared/lib/download';
import { PdfButton, useAutoPrint } from './report-tools';
import { AnimatedNumber, Ring, SectionNav, TipLayer, toneHex, useTip } from './viz';
import { WkaBoard } from './wka-views';
import { downloadAttachment } from '../correspondence/content';
import { SignatureManager } from '../approvals/SignaturePad';
import { RecipientPicker } from '../correspondence/components';
import { isWkaNode, wkaApi, type WkaConfig, type WkaLine, type WkaMonth, type WkaNode, type WkaProof, type WkaSection, type WkaVisit } from './api';

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 15));
}

export function pctText(v: number | null): string {
  if (v === null) return '—';
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

export function tone(v: number | null): string {
  if (v === null) return 'text-gray-400';
  if (v >= 85) return 'text-emerald-700';
  if (v >= 60) return 'text-amber-700';
  return 'text-red-700';
}

/** «الخصم من النهائي»: the points of the final an item cost ('' when none). */
function lossText(v: number | null | undefined): string {
  return v == null || v < 0.005 ? '' : `-${v.toFixed(2)}`;
}

function LossNote({ loss }: { loss: number | null | undefined }) {
  const text = lossText(loss);
  if (!text) return null;
  return (
    <span className="block text-[11px] font-medium text-red-600" title="الخصم من التقييم النهائي" data-testid="wka-loss">
      <span dir="ltr">{text}</span>
    </span>
  );
}

const STATUS_NOTE: Partial<Record<WkaLine['status'], string>> = {
  blank: 'text-red-600',
  no_target: 'text-gray-400',
  none: 'text-gray-400',
  off: 'text-gray-400',
};

export function TrialBadge() {
  return (
    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800" data-testid="wka-trial">
      تجريبي
    </span>
  );
}

/** مفتاح الألوان — نفس حدود tone(). */
export function ToneLegend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600" aria-label="معنى الألوان" data-testid="wka-legend">
      <li className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-600" />85% أو أكتر</li>
      <li className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-500" />من 60% لأقل من 85%</li>
      <li className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-600" />أقل من 60%</li>
    </ul>
  );
}

// --- the overview tab -------------------------------------------------------------------------

export function WkaOverview({ canConfig, canAnalyze }: { canConfig: boolean; canAnalyze: boolean }) {
  const [month, setMonth] = useState(thisMonth);
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'wka-overview', month], queryFn: () => wkaApi.overview(month) });
  const last = shiftMonth(month, -1);
  const before = useQuery({ queryKey: ['branch-meetings', 'wka-overview', last], queryFn: () => wkaApi.overview(last) });
  const pdf = useMutation({
    mutationFn: () => wkaApi.analysisPdf(month),
    onSuccess: (blob) => saveBlob(blob, `تحليل-أداء-الفروع-${month}.pdf`),
  });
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
        {canAnalyze && (
          <Button size="sm" variant="outline" className="ms-auto" loading={pdf.isPending} disabled={!data?.rows.length} onClick={() => pdf.mutate()} data-testid="wka-overview-pdf">
            <Download className="h-4 w-4" />
            تنزيل تقرير كل الفروع PDF
          </Button>
        )}
        {canAnalyze && (
          <Link
            to={`/branch-meetings/wka/analysis?month=${month}`}
            className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-primary-700 hover:bg-primary-50"
            data-testid="wka-analysis-open"
          >
            <TrendingUp className="h-4 w-4" />
            تحليل الأداء
          </Link>
        )}
        {canAnalyze && (
          <Link
            to="/branch-meetings/compare?kind=months"
            className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-primary-700 hover:bg-primary-50"
            data-testid="cmp-open-wka"
          >
            <BarChart3 className="h-4 w-4" />
            قارن الشهور
          </Link>
        )}
      </div>
      {pdf.error && <p className="text-sm text-red-600">{toUserMessage(pdf.error, 'تعذر تنزيل الملف')}</p>}
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقييم')}</p>
      ) : !data?.rows.length ? (
        <EmptyState icon={BarChart3} title="لا فروع مفعّلة لك في متابعة الفروع" />
      ) : (
        <>
          <WkaBoard rows={data.rows} prev={before.data?.rows ?? []} />
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <ToneLegend />
            <p className="text-xs text-gray-500">
              الدرجة النهائية: نصها درجة الأقسام ونصها الزيارة الإشرافية. لو مفيش زيارة، بتبقى درجة الأقسام لوحدها. السهم = الفرق عن الشهر اللي فات.
            </p>
          </div>
        </>
      )}
      {canConfig && <WkaConfigCard />}
    </div>
  );
}

// --- standards, weights and programmes ---------------------------------------------------------

/** تقسيم المعايير حسب مكانها في النموذج، وكل مجموعة بشرح رقمها. */
const TUNE_GROUPS: Array<{ title: string; hint: string; unit: string; match: (key: string, what: string) => boolean }> = [
  { title: 'إغلاق الشهر المالي', hint: 'النسبة اللي بتتخصم عن كل يوم تأخير.', unit: '% لليوم', match: (k, w) => w === 'std' && k.startsWith('close_') },
  { title: 'المدربون', hint: 'أعلى درجة للبند. اللي ياخدها كاملة = 100%.', unit: 'درجة', match: (k, w) => w === 'std' && k.startsWith('trn_') },
  { title: 'الزيارات الخارجية', hint: 'العدد المطلوب من الفرع في الشهر.', unit: 'في الشهر', match: (k, w) => w === 'std' && k.startsWith('vis_') },
  { title: 'موظف الاستقبال', hint: 'أعلى درجة للبند. اللي ياخدها كاملة = 100%.', unit: 'درجة', match: (k, w) => w === 'std' && k.startsWith('rec_') },
  { title: 'القبول والتسجيل والمسوقون', hint: 'أعلى درجة للبند. اللي ياخدها كاملة = 100%.', unit: 'درجة', match: (k, w) => w === 'std' && k.startsWith('adreg_') },
  { title: 'أوزان الدرجة', hint: 'وزن 1 للكل = كلهم بنفس التأثير. وزن 2 = تأثيره ضعف اللي وزنه 1.', unit: 'وزن', match: (_k, w) => w === 'weight' },
  { title: 'معايير تانية', hint: 'المعيار المستخدم في حساب البند.', unit: '', match: () => true },
];

function tuneGroups(items: WkaConfig['tunable']) {
  const left = [...items];
  return TUNE_GROUPS.map((g) => {
    const mine = left.filter((t) => g.match(t.key, t.what));
    for (const t of mine) left.splice(left.indexOf(t), 1);
    return { ...g, items: mine };
  }).filter((g) => g.items.length > 0);
}

function WkaConfigCard() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['branch-meetings', 'wka-config'], queryFn: wkaApi.config, enabled: open });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [programs, setPrograms] = useState<WkaConfig['programs'] | null>(null);
  const [trial, setTrial] = useState<boolean | null>(null);
  const [office, setOffice] = useState<string[] | null>(null);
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
      return wkaApi.saveConfig({ overrides, programs: programs ?? cfg.programs, trial: trial ?? cfg.trial, office: office ?? cfg.office.map((u) => u.id) });
    },
    onSuccess: (cfg) => {
      queryClient.setQueryData(['branch-meetings', 'wka-config'], cfg);
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'wka-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'wka'] });
      setDraft({});
      setPrograms(null);
      setTrial(null);
      setOffice(null);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const list = programs ?? data?.programs ?? [];
  const dirty = Object.keys(draft).length > 0 || programs !== null || trial !== null || office !== null;
  return (
    <Card className="space-y-3 p-4" data-testid="wka-config">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900">المعايير والأوزان</h3>
          <p className="text-xs text-gray-500">الأرقام اللي درجة كل فرع بتتحسب عليها. أي تعديل هنا بيغيّر حساب الدرجات.</p>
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
          <div className="space-y-5">
            {tuneGroups(data.tunable).map((g) => (
              <section key={g.title} data-testid="wka-config-group">
                <h4 className="text-sm font-semibold text-gray-900">{g.title}</h4>
                <p className="text-xs text-gray-500">{g.hint}</p>
                <div className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200">
                  {g.items.map((t) => {
                    const value = draft[t.key] ?? String(t.value);
                    const changed = Number(value) !== data.defaults[t.key];
                    return (
                      <div key={t.key} className="flex items-center gap-3 px-3 py-2">
                        <label htmlFor={`wka-cfg-${t.key}`} className="min-w-0 flex-1 text-sm text-gray-800">
                          {t.label.replace(/^المدربون: /, '')}
                          {changed && <span className="block text-xs text-amber-800">الأصل {NUM.format(data.defaults[t.key])}</span>}
                        </label>
                        <div className="w-20 shrink-0">
                          <Input
                            id={`wka-cfg-${t.key}`}
                            className="text-center"
                            dir="ltr"
                            inputMode="decimal"
                            value={value}
                            onChange={(e) => setDraft((d) => ({ ...d, [t.key]: e.target.value }))}
                            data-testid={`wka-cfg-${t.key}`}
                          />
                        </div>
                        <span className="w-14 shrink-0 text-xs text-gray-500">{g.unit}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
          {/* «مكتب المدير التنفيذي» اتشال من الشاشة (قرار 2026-12-26)؛ يظهر بس لو فيه أعضاء متسجلين عشان يتشالوا. */}
          {data.office.length > 0 && (
          <div className="space-y-1" data-testid="wka-config-office">
            <RecipientPicker
              id="wka-office"
              label="مكتب المدير التنفيذي (يحدد الزيارات ويرفع محضرها وتقييمها نيابةً عنه)"
              value={office ?? data.office.map((u) => u.id)}
              onChange={(v) => setOffice(v.slice(0, 10))}
            />
            <p className="text-xs text-gray-500">بيشوفوا تقييمات الفروع زي المدير التنفيذي، وما يقدروش يغيّروا الأرقام ولا المتوقع.</p>
          </div>
          )}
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
        {ctx.w.marketers?.[line.key] !== undefined && (
          <p className="text-xs text-primary-700" data-testid="wka-marketers-hint">
            مجموع المسوقين الشهر ده: <span dir="ltr">{NUM.format(ctx.w.marketers[line.key])}</span>
          </p>
        )}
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
      <div className="text-end">
        <span className={cn('text-sm font-semibold', tone(line.pct))} dir="ltr" data-testid="wka-pct">
          {scored ? pctText(line.pct) : ''}
        </span>
        <LossNote loss={line.loss} />
      </div>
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
                <div className="text-end">
                  <span className={cn('text-base font-semibold', tone(c.pct))} dir="ltr" data-testid="wka-node-pct">
                    {pctText(c.pct)}
                  </span>
                  <LossNote loss={c.loss} />
                </div>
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

function WhyBox({ node }: { node: WkaNode }) {
  const why = node.why;
  if (!why || node.status === 'off' || node.pct === null) return null;
  return (
    <div className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-gray-800" data-testid="wka-why">
      <p>
        <span className="font-semibold">لماذا {pctText(node.pct)}؟ </span>
        {why.calc}.
      </p>
      {why.top.length > 0 && (
        <p>
          <span className="font-semibold">أكثر ما خفضه: </span>
          {why.top.map((t) => `${t.label} (${pctText(t.pct)}) خصم ${t.loss.toFixed(2)} نقطة`).join('، و')} من التقييم النهائي.
        </p>
      )}
      {why.full.length > 0 && (
        <p>
          <span className="font-semibold">حقق النسبة الكاملة: </span>
          {why.full.join('، ')}.
        </p>
      )}
      {why.out.length > 0 && (
        <p>
          <span className="font-semibold">خارج الحساب: </span>
          {why.out.map((o) => `${o.label}: ${o.reason}`).join('؛ ')}.
        </p>
      )}
    </div>
  );
}

const LOSS_COLORS: Record<string, string> = { fin: '#4a4596', trn: '#0e9aa7', mkt: '#a8541a', adm: '#78715f', visit: '#b45309' };

/** الـ100 درجة راحت فين: اللي اتحقق، وخصم كل قسم من النهائي. نفس أرقام الجدول تحته. */
function LossBar({ w }: { w: WkaMonth }) {
  const tip = useTip();
  const { steps } = w.explain;
  const parts = [...steps.sections, steps.visit].filter((p) => (p.loss ?? 0) >= 0.005);
  return (
    <div className="space-y-2" data-testid="wka-loss-bar">
      <div className="flex h-10 gap-0.5 overflow-hidden rounded-lg" role="img" aria-label={`اتحقق ${pctText(w.final)}، والخصومات: ${parts.map((p) => `${p.label} ${p.loss!.toFixed(1)}`).join('، ')}`}>
        <span className="bf-grow flex items-center justify-center text-sm font-semibold text-white" style={{ flexGrow: w.final ?? 0, flexBasis: 0, background: toneHex(w.final) }} {...tip(<><b className="block">{pctText(w.final)}</b>اتحقق</>)}>
          {(w.final ?? 0) >= 15 && <bdi>{pctText(w.final)}</bdi>}
        </span>
        {parts.map((p) => (
          <span key={p.key} className="bf-grow flex items-center justify-center text-xs font-semibold text-white" style={{ flexGrow: p.loss!, flexBasis: 0, background: LOSS_COLORS[p.key] ?? '#78715f' }} {...tip(<><b className="block">خصم {p.loss!.toFixed(2)} نقطة</b>{p.label}</>)}>
            {p.loss! >= 4 && <bdi>{p.loss!.toFixed(1)}</bdi>}
          </span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-700">
        <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: toneHex(w.final) }} />اتحقق <bdi className="font-semibold">{pctText(w.final)}</bdi></li>
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: LOSS_COLORS[p.key] ?? '#78715f' }} />خصم {p.label} <bdi className="font-semibold">{p.loss!.toFixed(1)}</bdi></li>
        ))}
      </ul>
    </div>
  );
}

/** «لماذا X؟ خطوات الحساب» and the items that cost the final most — the same numbers as the signed report. */
function WhyCard({ w }: { w: WkaMonth }) {
  const { steps, reasons } = w.explain;
  if (w.final === null) return null;
  const rows = [...steps.sections, steps.departments, steps.visit];
  return (
    <Card id="wka-sec-why" className="scroll-mt-14 space-y-4 p-4 print:break-inside-avoid" data-testid="wka-why-card">
      <h3 className="font-semibold text-gray-900">لماذا {pctText(w.final)}؟ خطوات الحساب</h3>
      <LossBar w={w} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-xs text-gray-500">
              <th className="py-1.5 pe-2 text-start font-normal">الخطوة</th>
              <th className="py-1.5 pe-2 text-start font-normal">الحساب</th>
              <th className="py-1.5 pe-2 text-end font-normal">النتيجة</th>
              <th className="py-1.5 text-end font-normal">الخصم من النهائي</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => (
              <tr key={r.key} className={cn(['depts', 'visit'].includes(r.key) && 'bg-slate-50')} data-testid="wka-step" data-key={r.key}>
                <td className="py-1.5 pe-2 font-medium text-gray-900">{r.label}</td>
                <td className="py-1.5 pe-2 text-gray-600">{r.calc}</td>
                <td className="py-1.5 pe-2 text-end font-semibold">
                  <span dir="ltr">{pctText(r.pct)}</span>
                </td>
                <td className="py-1.5 text-end font-semibold text-red-700">
                  <span dir="ltr">{lossText(r.loss)}</span>
                </td>
              </tr>
            ))}
            <tr className="bg-slate-800 text-white" data-testid="wka-step" data-key="final">
              <td className="px-2 py-2 font-semibold">{steps.final.label}</td>
              <td className="py-2 pe-2">{steps.final.calc}</td>
              <td className="py-2 pe-2 text-end font-semibold">
                <span dir="ltr">{pctText(steps.final.pct)}</span>
              </td>
              <td className="py-2 pe-2 text-end font-semibold">
                <span dir="ltr">{lossText(steps.total_loss)}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {reasons.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-sm font-semibold text-gray-900">أكثر الأسباب اللي خفضت التقييم</h4>
          <ul className="divide-y divide-gray-100">
            {reasons.slice(0, 5).map((r) => (
              <li key={r.key} className="flex items-start justify-between gap-3 py-1.5 text-sm" data-testid="wka-reason">
                <div className="min-w-0">
                  <p className="font-medium text-gray-900">{r.label}</p>
                  <p className="text-xs text-gray-500">{[r.path, r.basis].filter(Boolean).join(' — ')}</p>
                </div>
                <span className="shrink-0 font-semibold text-red-700" dir="ltr">
                  {lossText(r.loss)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {steps.total_loss !== null && (
        <p className="text-xs text-gray-500">
          الخصم من النهائي = النقاط اللي خسرها التقييم النهائي بسبب البند ده لوحده. مجموع الخصومات {steps.total_loss.toFixed(2)} نقطة = الفرق بين 100% و{pctText(w.final)}.
        </p>
      )}
    </Card>
  );
}

function SectionCard({ node, section, ctx }: { node: WkaNode; section: WkaSection; ctx: Ctx }) {
  return (
    <Card id={`wka-sec-${section}`} className="scroll-mt-14 space-y-2 p-4 print:break-inside-avoid print:shadow-none" data-testid="wka-section" data-key={section}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900">{node.label}</h3>
          <p className="text-xs text-gray-500">{[node.note, section !== 'info' && node.formula].filter(Boolean).join(' — ')}</p>
        </div>
        {section !== 'info' && (
          <div className="text-end">
            <span className={cn('text-2xl font-semibold', tone(node.pct))} dir="ltr" data-testid="wka-section-pct">
              {pctText(node.pct)}
            </span>
            <LossNote loss={node.loss} />
          </div>
        )}
      </div>
      {section !== 'info' && <WhyBox node={node} />}
      <NodeBody node={node} ctx={ctx} />
      <Proofs w={ctx.w} section={section} />
    </Card>
  );
}

const FIELD = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm';
const WHEN = new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

function monthBounds(ym: string): { min: string; max: string } {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { min: `${ym}-01T00:00`, max: `${ym}-${String(last).padStart(2, '0')}T23:59` };
}

function ScheduleVisitForm({ w, onDone }: { w: WkaMonth; onDone: (next: WkaMonth) => void }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState('');
  const [mode, setMode] = useState<WkaVisit['mode']>('in_person');
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const bounds = monthBounds(w.month);
  const submit = useMutation({
    mutationFn: () => wkaApi.scheduleVisit(w.id, { at: new Date(at).toISOString(), mode, link: mode === 'remote' ? link.trim() : '' }),
    onSuccess: (next) => {
      onDone(next);
      setOpen(false);
      setAt('');
      setLink('');
      setMode('in_person');
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر تحديد الزيارة')),
  });
  if (!open) {
    return (
      <Button size="sm" variant="outline" className="print:hidden" onClick={() => setOpen(true)} data-testid="wka-visit-new">
        <CalendarPlus className="h-4 w-4" />
        تحديد زيارة
      </Button>
    );
  }
  return (
    <form
      className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3 print:hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (!at) return setError('حدد موعد الزيارة.');
        submit.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="wka-visit-at">موعد الزيارة</Label>
          <input id="wka-visit-at" type="datetime-local" min={bounds.min} max={bounds.max} value={at} onChange={(e) => setAt(e.target.value)} className={FIELD} data-testid="wka-visit-at" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="wka-visit-mode">نوع الزيارة</Label>
          <select id="wka-visit-mode" value={mode} onChange={(e) => setMode(e.target.value as WkaVisit['mode'])} className={FIELD} data-testid="wka-visit-mode">
            <option value="in_person">حضوري في الفرع</option>
            <option value="remote">عن بُعد (رابط اجتماع)</option>
          </select>
        </div>
      </div>
      {mode === 'remote' && (
        <div className="space-y-1">
          <Label htmlFor="wka-visit-link">رابط الاجتماع (اختياري)</Label>
          <Input id="wka-visit-link" dir="ltr" placeholder="https://" value={link} maxLength={500} onChange={(e) => setLink(e.target.value)} data-testid="wka-visit-link" />
          <p className="text-xs text-gray-500">Zoom أو Teams أو Google Meet — الرابط بيظهر لمدير الفرع والمدير الإقليمي بس.</p>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" loading={submit.isPending} data-testid="wka-visit-submit">
          حفظ وإبلاغ الفرع
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>
          إلغاء
        </Button>
      </div>
    </form>
  );
}

function VisitRow({ v, onDone }: { v: WkaVisit; onDone: (next: WkaMonth) => void }) {
  const [panel, setPanel] = useState<'' | 'record' | 'comment' | 'cancel'>('');
  const [minutes, setMinutes] = useState(v.minutes);
  const [score, setScore] = useState(v.score === null ? '' : String(v.score));
  const [files, setFiles] = useState<File[]>([]);
  const [busyFile, setBusyFile] = useState(false);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = (next: WkaMonth) => {
    onDone(next);
    setPanel('');
    setError(null);
  };
  const fail = (fallback: string) => (err: unknown) => setError(toUserMessage(err, fallback));
  const record = useMutation({
    mutationFn: () => wkaApi.recordVisit(v.id, { minutes, score, files }),
    onSuccess: (next) => {
      setFiles([]);
      done(next);
    },
    onError: fail('تعذر حفظ المحضر'),
  });
  const respond = useMutation({ mutationFn: (text: string) => wkaApi.respondVisit(v.id, text), onSuccess: done, onError: fail('تعذر إرسال الرد') });
  const cancel = useMutation({ mutationFn: () => wkaApi.cancelVisit(v.id), onSuccess: done, onError: fail('تعذر الإلغاء') });
  const recorded = v.status === 'recorded';
  return (
    <li className="space-y-2 rounded-lg border border-gray-200 p-3" data-testid="wka-visit-row" data-status={v.status} data-response={v.response}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <p className="text-sm font-medium text-gray-900">{WHEN.format(new Date(v.scheduled_at))}</p>
          <p className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
            <span>{v.mode === 'remote' ? 'عن بُعد' : 'حضوري'}</span>
            {v.link.startsWith('https://') && (
              <a href={v.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary-700 hover:underline print:hidden" data-testid="wka-visit-open-link">
                <ExternalLink className="h-3.5 w-3.5" />
                فتح رابط الاجتماع
              </a>
            )}
            <span data-testid="wka-visit-by">
              {recorded
                ? `سجّل المحضر ${v.recorded_by?.full_name ?? ''}${v.on_behalf ? ' نيابةً عن المدير التنفيذي' : ''}`
                : 'مجدولة — لسه محضرها ما اتسجلش'}
            </span>
          </p>
        </div>
        {recorded && (
          <span className={cn('text-xl font-semibold', tone(v.score))} dir="ltr" data-testid="wka-visit-score-value">
            {v.score}/100
          </span>
        )}
      </div>
      {recorded && v.minutes_file && (
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2 py-1 text-sm text-primary-700 hover:bg-gray-50"
          data-testid="wka-visit-minutes-file"
          onClick={async () => {
            setBusyFile(true);
            try {
              await downloadAttachment(v.minutes_file!);
            } catch (err) {
              setError(toUserMessage(err, 'تعذر التنزيل'));
            } finally {
              setBusyFile(false);
            }
          }}
        >
          {busyFile ? <Spinner size="sm" /> : <Download className="h-4 w-4" />}
          {v.minutes_file.name}
        </button>
      )}
      {recorded && v.minutes && <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-2 text-sm text-gray-800" data-testid="wka-visit-minutes-text">{v.minutes}</p>}
      {v.response === 'confirmed' && <p className="text-xs text-emerald-700">أكّد مدير الفرع المحضر{v.responded_by ? ` — ${v.responded_by.full_name}` : ''}.</p>}
      {v.response === 'commented' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
          <p className="text-xs font-medium">تعليق مدير الفرع{v.responded_by ? ` — ${v.responded_by.full_name}` : ''}</p>
          <p className="whitespace-pre-wrap" data-testid="wka-visit-response-text">{v.response_text}</p>
        </div>
      )}
      {recorded && v.response === '' && !v.can_respond && <p className="text-xs text-gray-500">في انتظار رد مدير الفرع.</p>}

      {panel === '' && (v.can_record || v.can_respond || v.can_cancel) && (
        <div className="flex flex-wrap gap-2 print:hidden">
          {v.can_record && (
            <Button size="sm" variant={recorded ? 'outline' : 'primary'} onClick={() => setPanel('record')} data-testid="wka-visit-record">
              {recorded ? (v.response ? 'تصحيح المحضر والتقييم' : 'تعديل المحضر') : 'تسجيل المحضر والتقييم'}
            </Button>
          )}
          {v.can_respond && (
            <>
              <Button size="sm" loading={respond.isPending} onClick={() => respond.mutate('')} data-testid="wka-visit-confirm">
                تأكيد المحضر
              </Button>
              <Button size="sm" variant="outline" onClick={() => setPanel('comment')} data-testid="wka-visit-comment">
                تعليق على المحضر
              </Button>
            </>
          )}
          {v.can_cancel && (
            <Button size="sm" variant="ghost" onClick={() => setPanel('cancel')} data-testid="wka-visit-cancel">
              إلغاء الزيارة
            </Button>
          )}
        </div>
      )}
      {panel === 'record' && (
        <form
          className="space-y-2 print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            record.mutate();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`wka-visit-file-${v.id}`}>ملف المحضر (PDF أو صور الورق — تتجمع في ملف واحد)</Label>
            <input
              id={`wka-visit-file-${v.id}`}
              type="file"
              multiple
              accept="application/pdf,image/jpeg,image/png"
              className="block text-sm"
              data-testid="wka-visit-file"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (picked.length) setFiles((f) => [...f, ...picked].slice(0, 10));
              }}
            />
            {files.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" data-testid="wka-visit-file-list">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-800">
                    {f.name}
                    <button type="button" aria-label={`إزالة ${f.name}`} className="text-gray-500 hover:text-red-600" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {v.minutes_file && !files.length && <p className="text-xs text-gray-500">الملف الحالي «{v.minutes_file.name}» هيفضل لو ما رفعتش ملف جديد.</p>}
          </div>
          <Label htmlFor={`wka-visit-minutes-${v.id}`}>أو اكتب المحضر / ملاحظات (اختياري لو رفعت ملف)</Label>
          <textarea id={`wka-visit-minutes-${v.id}`} rows={4} maxLength={6000} value={minutes} onChange={(e) => setMinutes(e.target.value)} className={FIELD} data-testid="wka-visit-minutes" />
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-32 space-y-1">
              <Label htmlFor={`wka-visit-score-${v.id}`}>التقييم من 100</Label>
              <Input id={`wka-visit-score-${v.id}`} inputMode="decimal" dir="ltr" value={score} onChange={(e) => setScore(e.target.value)} data-testid="wka-visit-score" />
            </div>
            <Button size="sm" type="submit" loading={record.isPending} data-testid="wka-visit-record-save">
              حفظ المحضر
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setPanel('')}>
              رجوع
            </Button>
          </div>
          <p className="text-xs text-gray-500">
            {v.response
              ? 'مدير الفرع رد على المحضر. التصحيح هيرجّعه له يراجعه تاني.'
              : 'مدير الفرع بيوصله إشعار يراجع المحضر ويأكده أو يعلّق. بعد رده التصحيح بيبقى للمدير التنفيذي بس.'}
          </p>
        </form>
      )}
      {panel === 'comment' && (
        <form
          className="space-y-2 print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            if (!comment.trim()) return setError('اكتب تعليقك، أو ارجع واضغط «تأكيد المحضر».');
            respond.mutate(comment);
          }}
        >
          <Label htmlFor={`wka-visit-comment-${v.id}`}>تعليقك على المحضر</Label>
          <textarea id={`wka-visit-comment-${v.id}`} rows={3} maxLength={6000} value={comment} onChange={(e) => setComment(e.target.value)} className={FIELD} data-testid="wka-visit-comment-text" />
          <div className="flex gap-2">
            <Button size="sm" type="submit" loading={respond.isPending} data-testid="wka-visit-comment-save">
              إرسال التعليق
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setPanel('')}>
              رجوع
            </Button>
          </div>
          <p className="text-xs text-gray-500">الرد مرة واحدة، وبعده المحضر بيتقفل.</p>
        </form>
      )}
      {panel === 'cancel' && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-800 print:hidden">
          <span className="flex-1">إلغاء الزيارة؟ مدير الفرع والمدير الإقليمي هيوصلهم إشعار بالإلغاء.</span>
          <Button size="sm" variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()} data-testid="wka-visit-cancel-yes">
            نعم، إلغاء الزيارة
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPanel('')}>
            رجوع
          </Button>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </li>
  );
}

function VisitsCard({ w, onDone }: { w: WkaMonth; onDone: (next: WkaMonth) => void }) {
  const visitNode = w.tree.children.find((c) => c.key === 'visit');
  const line = visitNode && isWkaNode(visitNode) ? visitNode.children[0] : undefined;
  return (
    <Card id="wka-sec-visit" className="scroll-mt-14 space-y-3 p-4 print:break-inside-avoid print:shadow-none" data-testid="wka-visit">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-gray-900">الزيارة الإشرافية من المدير التنفيذي</h3>
          <p className="text-xs text-gray-500">
            نصف الدرجة النهائية. حضوريًا أو عن بُعد، بمحضر وتقييم من 100. أكتر من زيارة في الشهر = متوسطهم. لو مفيش زيارة مسجلة، النهائي = تقييم الأقسام.
          </p>
          {!w.no_visit && line?.formula && <p className="text-xs text-gray-600" data-testid="wka-visit-formula">{line.formula}</p>}
        </div>
        <span className={cn('text-2xl font-semibold', tone(w.visit))} dir="ltr" data-testid="wka-visit-pct">
          {pctText(w.visit)}
        </span>
      </div>
      {w.visits.length ? (
        <ul className="space-y-2">
          {w.visits.map((v) => (
            <VisitRow key={`${v.id}-${v.status}-${v.response}`} v={v} onDone={onDone} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500">{w.can_schedule ? 'مفيش زيارة محددة الشهر ده.' : 'مفيش زيارة إشرافية محددة الشهر ده.'}</p>
      )}
      {w.can_schedule && <ScheduleVisitForm w={w} onDone={onDone} />}
    </Card>
  );
}

const STAMP = new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

function SubmitCard({ w, onDone }: { w: WkaMonth; onDone: (next: WkaMonth) => void }) {
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [reopening, setReopening] = useState(false);
  const [busyFile, setBusyFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = useMutation({
    mutationFn: () => wkaApi.submit(w.id, password),
    onSuccess: (next) => {
      onDone(next);
      setPassword('');
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر التسليم')),
  });
  const reopen = useMutation({
    mutationFn: () => wkaApi.reopen(w.id, reason),
    onSuccess: (next) => {
      onDone(next);
      setReason('');
      setReopening(false);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر إعادة الفتح')),
  });
  const sub = w.submission;
  if (!sub && !w.can_submit && !(w.pledge && w.month_over === false)) return null;
  return (
    <Card className="space-y-3 p-4 print:hidden" data-testid="wka-submit">
      <h3 className="flex items-center gap-2 font-semibold text-gray-900">
        <PenLine className="h-4 w-4" />
        تعهد مسؤول الفرع وتسليم التقييم
      </h3>
      {sub && (
        <div className={cn('space-y-2 rounded-lg border p-3 text-sm', w.locked ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50')} data-testid="wka-submission" data-locked={String(w.locked)}>
          <p className={w.locked ? 'text-emerald-800' : 'text-amber-900'}>
            {w.locked
              ? `مسلَّم بتوقيع التعهد — ${sub.submitted_by?.full_name ?? ''}، ${STAMP.format(new Date(sub.submitted_at))}${sub.version > 1 ? ` (نسخة ${sub.version})` : ''}. التقييم مقفول.`
              : `أعاد ${sub.reopened_by?.full_name ?? 'المدير التنفيذي'} فتح التقييم للتعديل${sub.reopened_at ? ` — ${STAMP.format(new Date(sub.reopened_at))}` : ''}. بعد التعديل وقّع التعهد وسلّمه تاني.`}
          </p>
          {!w.locked && sub.reopen_reason && (
            <p className="whitespace-pre-wrap text-amber-900" data-testid="wka-reopen-reason">
              السبب: {sub.reopen_reason}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={busyFile}
              data-testid="wka-submission-pdf"
              onClick={async () => {
                setBusyFile(true);
                try {
                  await downloadAttachment(sub.file);
                } catch (err) {
                  setError(toUserMessage(err, 'تعذر التنزيل'));
                } finally {
                  setBusyFile(false);
                }
              }}
            >
              <Download className="h-4 w-4" />
              {w.locked ? 'تقرير التقييم الموقّع (PDF)' : `النسخة ${sub.version} الموقّعة (PDF)`}
            </Button>
            {sub.correspondence_id && (
              <Link to={`/correspondence/${sub.correspondence_id}`} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50" data-testid="wka-submission-mail">
                <Mail className="h-4 w-4" />
                المراسلة المرسلة
              </Link>
            )}
            {w.can_reopen && !reopening && (
              <Button size="sm" variant="ghost" onClick={() => setReopening(true)} data-testid="wka-reopen">
                إعادة فتح للتعديل
              </Button>
            )}
          </div>
          {reopening && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!reason.trim()) return setError('اكتب سبب إعادة الفتح.');
                reopen.mutate();
              }}
            >
              <Label htmlFor="wka-reopen-text">سبب إعادة الفتح (مدير الفرع هيشوفه)</Label>
              <textarea id="wka-reopen-text" rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} data-testid="wka-reopen-text" />
              <div className="flex gap-2">
                <Button size="sm" type="submit" variant="danger" loading={reopen.isPending} data-testid="wka-reopen-save">
                  إعادة الفتح وإبلاغ مدير الفرع
                </Button>
                <Button size="sm" type="button" variant="ghost" onClick={() => setReopening(false)}>
                  رجوع
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
      {w.pledge && !w.locked && (
        <>
          <p className="rounded-lg bg-gray-50 p-3 text-sm leading-7 text-gray-800" data-testid="wka-pledge">
            {w.pledge}
          </p>
          {!w.month_over ? (
            <p className="text-sm text-gray-600">التعهد بيتوقّع وبيتسلّم بعد ما الشهر يخلص، ولحد {new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(new Date(`${w.editable_until}T12:00:00`))}.</p>
          ) : w.can_submit ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                submit.mutate();
              }}
            >
              {w.submit_blockers.map((b) => (
                <p key={b} className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900" data-testid="wka-submit-blocker">
                  {b}
                </p>
              ))}
              <div className="space-y-1">
                <p className="text-sm font-medium text-gray-700">توقيعك</p>
                <SignatureManager compact />
              </div>
              <div className="max-w-xs space-y-1">
                <Label htmlFor="wka-submit-password">كلمة المرور للتأكيد</Label>
                <Input id="wka-submit-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="wka-submit-password" />
              </div>
              <Button type="submit" loading={submit.isPending} disabled={!password || w.submit_blockers.length > 0} data-testid="wka-submit-go">
                <PenLine className="h-4 w-4" />
                توقيع التعهد وتسليم التقييم
              </Button>
              <p className="text-xs text-gray-500">
                هيتعمل ملف PDF بالتقييم كله والتعهد عليه توقيعك، ويتبعت مراسلة للمدير التنفيذي ونسخة للمدير الإقليمي. بعد التسليم التقييم بيتقفل، والتعديل بيبقى لو المدير التنفيذي أعاد فتحه.
              </p>
            </form>
          ) : null}
        </>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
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
  const title = `تقييم WKA - ${w.branch.name} - ${monthLabel(w.month)}`;
  useAutoPrint(title);
  const secs = depts.children.filter(isWkaNode);
  const mark = (v: number | null) => <bdi className="text-xs font-semibold" style={{ color: toneHex(v) }}>{pctText(v)}</bdi>;
  const nav = [
    ...(w.final !== null ? [{ id: 'wka-sec-why', label: 'خطوات الحساب' }] : []),
    { id: 'wka-sec-info', label: w.info.label },
    ...secs.map((n) => ({ id: `wka-sec-${n.key}`, label: n.label, end: mark(n.pct) })),
    { id: 'wka-sec-visit', label: 'الزيارة الإشرافية', end: mark(w.visit) },
  ];
  // رابط من المصفوفة على قسم بعينه.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id.startsWith('wka-sec-')) document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <TipLayer>
    <div className="mx-auto max-w-7xl space-y-4 pb-16" data-testid="wka-page">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings?tab=wka" className="text-gray-500 hover:text-gray-800 print:hidden" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="flex-1 text-lg font-semibold text-gray-900">
          معيار WKA — {w.branch.name} ({monthLabel(w.month)})
        </h2>
        {w.trial && <TrialBadge />}
        <PdfButton title={title} />
      </div>

      <div className="flex flex-wrap items-center gap-x-10 gap-y-4">
        <Ring value={w.final} color={toneHex(w.final)} size={128}>
          <span className="text-2xl font-semibold text-gray-900" data-testid="wka-final">
            <AnimatedNumber value={w.final} format={pctText} />
          </span>
          <span className="text-[11px] text-gray-600">الدرجة النهائية</span>
        </Ring>
        <dl className="grid flex-1 gap-x-10 gap-y-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-gray-600">تقييم الأقسام</dt>
            <dd className="text-lg font-semibold" style={{ color: toneHex(w.departments) }}><bdi data-testid="wka-departments">{pctText(w.departments)}</bdi></dd>
            <dd className="text-xs text-gray-500">{depts.formula}</dd>
          </div>
          <div>
            <dt className="text-gray-600">الزيارة الإشرافية</dt>
            <dd className="text-lg font-semibold" style={{ color: toneHex(w.visit) }}><bdi>{pctText(w.visit)}</bdi></dd>
            <dd className="text-xs text-gray-500">{w.visit === null ? 'بدون زيارة إشرافية — النهائي = تقييم الأقسام' : 'نصف الدرجة النهائية'}</dd>
          </div>
          <div>
            <dt className="text-gray-600">الأرقام المُدخلة</dt>
            <dd className="text-lg font-semibold text-gray-900" data-testid="wka-filled">{w.filled} <span className="text-sm font-normal text-gray-600">من {w.expected}</span></dd>
            <dd className="mt-1 h-1.5 max-w-[10rem] overflow-hidden rounded-full bg-gray-200"><span className="bf-grow block h-full rounded-full bg-primary-500" style={{ width: `${w.expected ? (w.filled / w.expected) * 100 : 0}%` }} /></dd>
            <dd className="mt-1 text-xs text-gray-500">{w.can_edit || w.can_target ? `التعديل متاح لحد ${new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(new Date(`${w.editable_until}T12:00:00`))}` : 'للاطلاع'}</dd>
          </div>
        </dl>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <SectionNav label="أقسام التقييم" items={nav} />
      <div className="min-w-0 space-y-4">
      <WhyCard w={w} />

      {w.locked && (
        <Card className="flex items-center gap-2 border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800" data-testid="wka-locked">
          <Lock className="h-4 w-4 shrink-0" />
          التقييم مسلَّم بتوقيع تعهد مسؤول الفرع، ومقفول. {w.can_reopen ? 'تقدر تعيد فتحه للتعديل من آخر الصفحة.' : ''}
        </Card>
      )}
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
      <VisitsCard w={w} onDone={apply} />
      <SubmitCard w={w} onDone={apply} />
      </div>
      </div>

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
    </TipLayer>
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
