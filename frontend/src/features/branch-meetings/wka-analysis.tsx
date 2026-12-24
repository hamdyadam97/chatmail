/**
 * «تحليل الأداء» — للمدير التنفيذي ومدير النظام فقط. أرقام الشهر جنب الشهر اللي
 * فات ومتوسط آخر 3 شهور: مين طلع ومين نزل، أكتر بنود اتراجعت، الضعيف 3 شهور ورا
 * بعض، والفروع اللي ما اتزارتش. ومعاه تحليل مكتوب بالذكاء الاصطناعي بيتبعت له
 * النسب وأسماء البنود بس، والفروع برموز.
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, BarChart3, ChevronLeft, ChevronRight, Download, Lock, Minus, Send, Sparkles } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { saveBlob } from '../../shared/lib/download';
import { RecipientPicker } from '../correspondence/components';
import { TipLayer, toneHex, useTip } from './viz';
import { wkaApi, type WkaAi, type WkaAnalysisData, type WkaAnalysisRow, type WkaScores } from './api';
import { monthLabel, pctText, shiftMonth, thisMonth, tone, ToneLegend, TrialBadge } from './wka';

const SECTIONS: Array<[keyof WkaScores['sections'], string]> = [
  ['fin', 'المالي'],
  ['trn', 'التدريب'],
  ['mkt', 'التسويق'],
  ['adm', 'الإداري'],
];

function deltaText(d: number | null | undefined): string {
  if (d == null) return '';
  return `${d > 0 ? '+' : ''}${d.toFixed(1)}`;
}

function Delta({ d, testId }: { d: number | null | undefined; testId?: string }) {
  if (d == null) return <span className="text-xs text-gray-500">لا مقارنة</span>;
  const Icon = d >= 1 ? ArrowUp : d <= -1 ? ArrowDown : Minus;
  return (
    <span
      className={cn('inline-flex items-center gap-0.5 text-xs font-medium', d >= 1 ? 'text-emerald-700' : d <= -1 ? 'text-red-700' : 'text-gray-500')}
      data-testid={testId}
    >
      <Icon className="h-3 w-3" />
      <span dir="ltr">{deltaText(d)}</span>
    </span>
  );
}

/** ملخص الشهر في سطر، وتنبيه لو في فرع لسه ما كمّلش أرقامه. */
function Totals({ data }: { data: WkaAnalysisData }) {
  const t = data.totals;
  const open = data.rows.filter((r) => r.filled < r.expected);
  return (
    <div className="space-y-2">
      <p className="max-w-4xl text-lg leading-8 text-gray-900" data-testid="wka-analysis-totals">
        متوسط الفروع <b className="font-semibold"><bdi>{pctText(t.departments)}</bdi></b>
        {t.final !== t.departments && <> (بعد الزيارات <bdi>{pctText(t.final)}</bdi>)</>}. عن الشهر اللي فات اتحسّن{' '}
        <b className="font-semibold text-emerald-700" data-testid="wka-analysis-up">{t.up}</b> واتراجع <b className="font-semibold text-red-700" data-testid="wka-analysis-down">{t.down}</b>، و{t.no_visit} من {t.branches} من غير زيارة إشرافية، وسلّم التقييم {t.submitted} من {t.branches}.
        {t.best && <> الأعلى {t.best}{t.worst && <>، والأقل {t.worst}</>}.</>}
      </p>
      {open.length > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="wka-analysis-incomplete">
          الدرجات لسه ممكن تتغير: {open.map((r) => `${r.branch.name} دخّل ${r.filled} رقم من ${r.expected}`).join('، ')}.
        </p>
      )}
    </div>
  );
}

/** كل قسم من درجة الشهر اللي فات (الدايرة الفاضية) لدرجة الشهر ده (المليانة). */
function Dumbbell({ r }: { r: WkaAnalysisRow }) {
  const tip = useTip();
  const lines: Array<[string, number | null, number | null]> = [
    ...SECTIONS.map(([k, label]) => [label, r.prev?.sections[k] ?? null, r.sections[k]] as [string, number | null, number | null]),
    ['متوسط الأقسام', r.prev?.departments ?? null, r.departments],
  ];
  return (
    <ul>
      {lines.map(([label, a, b], i) => {
        const up = a !== null && b !== null && b >= a;
        return (
          <li key={label} className={cn('grid grid-cols-[6.5rem_minmax(0,1fr)_6.5rem] items-center gap-4 py-2.5', i === lines.length - 1 && 'border-t border-gray-200')}>
            <span className="text-sm font-medium text-gray-900">{label}</span>
            <div className="relative h-6" {...tip(<><b className="block">{label}: {pctText(b)}</b>{a !== null ? `الشهر اللي فات: ${pctText(a)}` : 'أول شهر في المقارنة'}</>)}>
              <span className="absolute inset-x-0 top-1/2 h-px bg-gray-200" />
              {[60, 85].map((t) => <span key={t} className="absolute inset-y-1 w-px bg-gray-300" style={{ insetInlineStart: `${t}%` }} />)}
              {a !== null && b !== null && <span className={cn('bf-grow absolute top-1/2 h-1 -translate-y-1/2 rounded', up ? 'bg-emerald-300' : 'bg-red-300')} style={{ insetInlineStart: `${Math.min(a, b)}%`, width: `${Math.abs(b - a)}%` }} />}
              {a !== null && <span className="absolute top-1/2 h-3 w-3 -translate-y-1/2 translate-x-1/2 rounded-full border-2 border-gray-500 bg-white" style={{ insetInlineStart: `${a}%` }} />}
              {b !== null && <span className="bf-ease absolute top-1/2 h-4 w-4 -translate-y-1/2 translate-x-1/2 rounded-full ring-2 ring-white" style={{ insetInlineStart: `${b}%`, background: toneHex(b) }} />}
            </div>
            <span className="flex items-baseline gap-2 text-sm"><bdi className={cn('font-semibold', tone(b))}>{pctText(b)}</bdi><Delta d={i < SECTIONS.length ? r.delta.sections[SECTIONS[i][0]] : r.delta.departments} /></span>
          </li>
        );
      })}
    </ul>
  );
}

/** البنود اللي خصمت من النهائي، بطول الخصم. */
function Losses({ r }: { r: WkaAnalysisRow }) {
  if (!r.reasons.length) return null;
  const max = Math.max(...r.reasons.map((x) => x.loss));
  return (
    <div data-testid="wka-analysis-reasons">
      <h4 className="mb-2 text-sm font-semibold text-gray-900">أكتر بنود خصمت من الدرجة</h4>
      <ul className="space-y-2.5">
        {r.reasons.map((x, i) => (
          <li key={`${x.label}-${i}`} className="text-sm">
            <span className="flex justify-between gap-4"><span className="text-gray-900">{x.label} <span className="text-xs text-gray-500">({x.where})</span></span><bdi className="whitespace-nowrap font-medium text-gray-900">{x.loss.toFixed(1)} نقطة</bdi></span>
            <span className="mt-1 block h-1.5 rounded-full bg-gray-100"><span className="bf-grow block h-full rounded-full bg-red-600" style={{ width: `${(x.loss / max) * 100}%` }} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** «كان X وبقى Y» — الأسهم بين رقمين بتتقري بالعكس في العربي. */
function changeText(prev: number, now: number): string {
  const a = `\u2066${pctText(prev)}\u2069`;
  const b = `\u2066${pctText(now)}\u2069`;
  return a === b ? `ثابت على ${b}، وتأثيره على الدرجة اتغيّر` : `كان ${a} وبقى ${b}`;
}

function ItemList({ title, items, tone: color, testId }: {
  title: string;
  items: Array<{ key?: string; label: string; where: string; text: string }>;
  tone: string;
  testId: string;
}) {
  if (!items.length) return null;
  return (
    <div data-testid={testId}>
      <p className={cn('mb-1.5 text-sm font-semibold', color)}>{title}</p>
      <ul className="divide-y divide-gray-100">
        {items.map((x, i) => (
          <li key={`${x.key ?? x.label}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5 text-sm">
            <span className="text-gray-800">
              {x.label} <span className="text-xs text-gray-500">({x.where})</span>
            </span>
            <span className="text-gray-600">{x.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RankItem({ r, active, onPick }: { r: WkaAnalysisRow; active: boolean; onPick: () => void }) {
  const move = r.rank != null && r.prev_rank != null ? r.prev_rank - r.rank : null;
  return (
    <li data-testid="wka-analysis-row" data-branch={r.branch.name}>
      <button type="button" aria-pressed={active} onClick={onPick} className={cn('flex w-full items-center gap-3 rounded-xl px-3 py-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', active ? 'bg-white shadow-sm ring-1 ring-gray-200' : 'hover:bg-gray-100')}>
        <span className="w-6 text-center text-2xl font-semibold text-gray-400">{r.rank ?? '—'}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-gray-900">{r.branch.name}</span>
          <span className="block text-xs text-gray-600">{move ? (move > 0 ? `طلع ${move} في الترتيب` : `نزل ${-move} في الترتيب`) : r.prev_rank != null ? 'نفس الترتيب' : 'أول شهر في المقارنة'}</span>
          {r.filled < r.expected && <span className="block text-xs text-amber-800">ناقص أرقام: {r.filled} من {r.expected}</span>}
        </span>
        <span className="text-end">
          <span className={cn('block text-lg font-semibold', tone(r.departments))} data-testid="wka-analysis-depts"><bdi>{pctText(r.departments)}</bdi></span>
          <Delta d={r.delta.departments} testId="wka-analysis-delta" />
        </span>
      </button>
    </li>
  );
}

function BranchDetail({ r, shown }: { r: WkaAnalysisRow; shown: boolean }) {
  return (
    <Card className={cn('space-y-5 p-5', shown ? 'bf-rise' : 'hidden print:block')} data-testid={shown ? 'wka-analysis-detail' : undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h3 className="text-lg font-semibold text-gray-900">{r.branch.institute} — {r.branch.name}</h3>
        <Link to={`/branch-meetings/wka/${r.wka_id}`} className="text-sm font-medium text-primary-700 hover:underline print:hidden">فتح التقييم الكامل</Link>
        <p className="w-full text-sm text-gray-600">
          الأقسام <bdi>{pctText(r.departments)}</bdi>
          {r.visit !== null ? <>، والنهائي بعد الزيارة <bdi>{pctText(r.final)}</bdi></> : '، من غير زيارة إشرافية'}
          {r.avg.months > 0 && <>، ومتوسط آخر {r.avg.months === 1 ? 'شهر' : `${r.avg.months} شهور`} <bdi>{pctText(r.avg.departments)}</bdi></>}
          {r.submitted && <span className="ms-2 inline-flex items-center gap-1 text-emerald-700"><Lock className="h-3 w-3" />مسلَّم</span>}
        </p>
      </div>
      {(r.no_visit_months >= 2 || r.weak.length > 0) && (
        <div className="space-y-1 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" data-testid="wka-analysis-alert">
          {r.no_visit_months >= 2 && <p>{r.no_visit_months === 2 ? 'شهرين' : `${r.no_visit_months} شهور`} ورا بعض من غير زيارة إشرافية.</p>}
          {r.weak.length > 0 && <p>تحت 60% تلات شهور ورا بعض: {r.weak.map((w) => w.label).join('، ')}.</p>}
        </div>
      )}
      <Dumbbell r={r} />
      <p className="text-xs text-gray-500">الدايرة الفاضية = الشهر اللي فات، والمليانة = الشهر ده. اليمين 0 والشمال 100، والخطين عند 60% و85%.</p>
      <Losses r={r} />
      <div className="grid gap-5 lg:grid-cols-2">
        <ItemList title="نزل عن الشهر اللي فات" tone="text-red-700" testId="wka-analysis-drops" items={r.drops.map((x) => ({ key: x.key, label: x.label, where: x.where, text: changeText(x.prev_pct, x.pct) }))} />
        <ItemList title="اتحسّن عن الشهر اللي فات" tone="text-emerald-700" testId="wka-analysis-rises" items={r.rises.map((x) => ({ key: x.key, label: x.label, where: x.where, text: changeText(x.prev_pct, x.pct) }))} />
      </div>
    </Card>
  );
}

function Ranking({ rows }: { rows: WkaAnalysisRow[] }) {
  const [picked, setPicked] = useState(rows[0].branch.id);
  const active = rows.some((r) => r.branch.id === picked) ? picked : rows[0].branch.id;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <ol className="space-y-1 lg:sticky lg:top-0 print:hidden">
        {rows.map((r) => <RankItem key={r.branch.id} r={r} active={r.branch.id === active} onPick={() => setPicked(r.branch.id)} />)}
      </ol>
      <div className="min-w-0 space-y-4">
        {rows.map((r) => <BranchDetail key={`${r.branch.id}-${r.branch.id === active}`} r={r} shown={r.branch.id === active} />)}
      </div>
    </div>
  );
}

function timeOf(iso: string): string {
  return new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

function Bullets({ title, items, testId }: { title: string; items: string[]; testId?: string }) {
  if (!items.length) return null;
  return (
    <div data-testid={testId}>
      <p className="mb-1 text-sm font-semibold text-gray-800">{title}</p>
      <ul className="list-disc space-y-1 ps-5 text-sm text-gray-700">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

function AiResult({ a }: { a: WkaAi }) {
  if (a.status === 'pending') {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-600" data-testid="wka-ai-pending">
        <Spinner /> بيحلّل… ممكن ياخد دقيقة أو اتنين، والصفحة هتتحدث لوحدها.
      </div>
    );
  }
  if (a.status === 'failed' || !a.result) {
    return (
      <p className="text-sm text-red-600" data-testid="wka-ai-error">
        {a.error || 'تعذر التحليل.'}
      </p>
    );
  }
  const r = a.result;
  return (
    <div className="space-y-4" data-testid="wka-ai-result">
      <p className="whitespace-pre-line text-sm leading-7 text-gray-800">{r.summary}</p>
      {r.branches.map((b, i) => (
        <div key={`${b.branch}-${i}`} className="rounded border border-gray-100 p-3">
          <p className="text-sm font-semibold text-gray-900">{b.branch}</p>
          <p className="mt-1 text-sm text-gray-700">{b.headline}</p>
          {b.points.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 ps-5 text-xs text-gray-700">
              {b.points.map((x, j) => (
                <li key={j}>{x}</li>
              ))}
            </ul>
          )}
          {b.actions.length > 0 && (
            <div className="mt-2">
              <p className="text-xs font-semibold text-primary-700">المطلوب</p>
              <ul className="list-disc space-y-0.5 ps-5 text-xs text-gray-700">
                {b.actions.map((x, j) => (
                  <li key={j}>{x}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
      <Bullets title="توصيات عامة" items={r.recommendations} />
      <Bullets title="محتاج متابعة الشهر الجاي" items={r.watch} />
      <p className="text-[11px] text-gray-400">
        اتعمل {timeOf(a.created_at)} · قراءة آلية للأرقام، راجعها قبل ما تبني عليها قرار.
      </p>
    </div>
  );
}

function AiCard({ data }: { data: WkaAnalysisData }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const current = data.analyses.find((a) => a.id === picked) ?? data.analyses[0] ?? null;
  const live = useQuery({
    queryKey: ['branch-meetings', 'wka-ai', current?.id],
    queryFn: () => wkaApi.getAi(current!.id),
    enabled: Boolean(current),
    initialData: current ?? undefined,
    refetchInterval: (q) => (q.state.data?.status === 'pending' ? 3000 : false),
  });
  const shown = live.data ?? current;
  const start = useMutation({
    mutationFn: () => wkaApi.startAi(data.month),
    onSuccess: (a) => {
      setPicked(a.id);
      qc.setQueryData(['branch-meetings', 'wka-ai', a.id], a);
      qc.invalidateQueries({ queryKey: ['branch-meetings', 'wka-analysis', data.month] });
    },
  });
  const busy = shown?.status === 'pending' || start.isPending;
  return (
    <Card className={cn('space-y-3 p-4', shown?.status !== 'done' && 'print:hidden')} data-testid="wka-ai-card">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-primary-600" />
        <h3 className="flex-1 font-semibold text-gray-900">تحليل مكتوب بالذكاء الاصطناعي</h3>
        {data.ai_enabled && (
          <Button size="sm" onClick={() => start.mutate()} disabled={busy} data-testid="wka-ai-start">
            {shown ? 'حلّل تاني' : 'حلّل الشهر ده'}
          </Button>
        )}
      </div>
      {!data.ai_enabled ? (
        <p className="text-sm text-gray-500" data-testid="wka-ai-disabled">
          غير مفعّل على السيرفر لسه. الأرقام والمقارنات اللي تحت شغالة من غيره.
        </p>
      ) : (
        <p className="text-xs text-gray-500">
          بيتبعت له النسب وأسماء البنود بس، والفروع برموز من غير أسمائها ولا أسماء الموظفين ولا المبالغ.
        </p>
      )}
      {start.error && <p className="text-sm text-red-600">{toUserMessage(start.error, 'تعذر بدء التحليل')}</p>}
      {shown && <AiResult a={shown} />}
      {data.analyses.length > 1 && (
        <div className="flex flex-wrap gap-1 border-t border-gray-100 pt-2 text-xs">
          <span className="text-gray-500">تحليلات سابقة للشهر:</span>
          {data.analyses.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setPicked(a.id)}
              className={cn('rounded px-1.5', a.id === shown?.id ? 'bg-primary-50 text-primary-700' : 'text-gray-600 hover:bg-gray-100')}
            >
              {timeOf(a.created_at)}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

/** تنزيل التحليل PDF، أو إرساله كمراسلة لمن تختاره — ومعه آخر تحليل مكتوب مكتمل لو حبيت. */
function ShareCard({ data }: { data: WkaAnalysisData }) {
  const done = data.analyses.find((a) => a.status === 'done') ?? null;
  const [withAi, setWithAi] = useState(true);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const ai = withAi && done ? done.id : null;
  const download = useMutation({
    mutationFn: () => wkaApi.analysisPdf(data.month, ai),
    onSuccess: (blob) => saveBlob(blob, `تحليل-أداء-الفروع-${data.month}.pdf`),
    onError: (err) => setError(toUserMessage(err, 'تعذر تنزيل الملف')),
  });
  const send = useMutation({
    mutationFn: () => wkaApi.sendAnalysis({ month: data.month, to_ids: to, cc_ids: cc, note: note.trim(), ai }),
    onSuccess: (r) => {
      setSent(r.reference_number);
      setOpen(false);
      setTo([]);
      setCc([]);
      setNote('');
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الإرسال')),
  });
  return (
    <Card className="space-y-3 p-4 print:hidden" data-testid="wka-share-card">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 font-semibold text-gray-900">التحليل كملف PDF</h3>
        <Button size="sm" variant="outline" loading={download.isPending} onClick={() => { setError(null); download.mutate(); }} data-testid="wka-pdf-download">
          <Download className="h-4 w-4" />
          تنزيل PDF
        </Button>
        <Button size="sm" variant="outline" onClick={() => { setSent(null); setOpen((v) => !v); }} data-testid="wka-share-open">
          <Send className="h-4 w-4" />
          إرسال كمراسلة
        </Button>
      </div>
      {done && (
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={withAi} onChange={(e) => setWithAi(e.target.checked)} />
          ضمّ التحليل المكتوب ({timeOf(done.created_at)})
        </label>
      )}
      {open && (
        <div className="space-y-3 border-t border-gray-100 pt-3" data-testid="wka-share-form">
          <RecipientPicker id="wka-share-to" label="إلى" value={to} onChange={setTo} exclude={cc} />
          <RecipientPicker id="wka-share-cc" label="نسخة" value={cc} onChange={setCc} exclude={to} />
          <div>
            <label htmlFor="wka-share-note" className="mb-1 block text-sm text-gray-700">رسالة مع الملف (اختياري)</label>
            <textarea
              id="wka-share-note"
              value={note}
              maxLength={2000}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
            />
          </div>
          <div className="flex justify-end">
            <Button size="sm" disabled={!to.length} loading={send.isPending} onClick={() => send.mutate()} data-testid="wka-share-send">
              إرسال
            </Button>
          </div>
        </div>
      )}
      {sent && (
        <p className="text-sm text-emerald-700" data-testid="wka-share-sent">
          اتبعت كمراسلة رقم <bdi>{sent}</bdi> — هتلاقيها في «المرسل».
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Card>
  );
}

export function WkaAnalysisPage() {
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : thisMonth();
  const setMonth = (m: string) => setParams({ month: m }, { replace: true });
  const { data, isLoading, error } = useQuery({
    queryKey: ['branch-meetings', 'wka-analysis', month],
    queryFn: () => wkaApi.analysis(month),
  });
  return (
    <TipLayer>
    <div className="mx-auto max-w-7xl space-y-5" data-testid="wka-analysis-page">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings?tab=wka" className="text-gray-500 hover:text-gray-800" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="text-lg font-semibold text-gray-900">تحليل الأداء</h2>
        <div className="ms-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" aria-label="الشهر السابق" onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <span className="text-sm font-medium text-gray-800" data-testid="wka-analysis-month">
            {monthLabel(month)}
          </span>
          <Button size="sm" variant="ghost" aria-label="الشهر التالي" disabled={month >= shiftMonth(thisMonth(), 1)} onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          {data?.trial && <TrialBadge />}
        </div>
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التحليل')}</p>
      ) : !data?.rows.length ? (
        <EmptyState icon={BarChart3} title="لا فروع مفعّلة في متابعة الفروع لهذا الشهر" />
      ) : (
        <>
          <Totals data={data} />
          <Ranking rows={data.rows} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToneLegend />
            <p className="text-xs text-gray-500">الدرجة والترتيب على الأقسام الأربعة بس، من غير الزيارة، عشان المقارنة تبقى عادلة. السهم = الفرق بالنقاط.</p>
          </div>
          <ShareCard data={data} />
          <AiCard data={data} />
        </>
      )}
    </div>
    </TipLayer>
  );
}
