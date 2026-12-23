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
import { wkaApi, type WkaAi, type WkaAnalysisData, type WkaAnalysisRow, type WkaScores } from './api';
import { monthLabel, pctText, shiftMonth, thisMonth, tone, TrialBadge } from './wka';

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
  if (d == null) return <span className="text-[11px] text-gray-400">لا مقارنة</span>;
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

function Tile({ label, value, note, testId }: { label: string; value: string; note?: string; testId?: string }) {
  return (
    <Card className="p-3" data-testid={testId}>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="mt-1 text-xl font-semibold text-gray-900" dir="auto">
        {value}
      </p>
      {note && <p className="mt-0.5 text-[11px] text-gray-500">{note}</p>}
    </Card>
  );
}

function Totals({ data }: { data: WkaAnalysisData }) {
  const t = data.totals;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" data-testid="wka-analysis-totals">
      <Tile label="متوسط الأقسام" value={pctText(t.departments)} note={`النهائي ${pctText(t.final)}`} />
      <Tile label="اتحسّن" value={String(t.up)} note="عن الشهر اللي فات" testId="wka-analysis-up" />
      <Tile label="اتراجع" value={String(t.down)} note="عن الشهر اللي فات" testId="wka-analysis-down" />
      <Tile label="من غير زيارة إشرافية" value={String(t.no_visit)} note={`من ${t.branches} فرع`} />
      <Tile label="مسلَّم بالتعهد" value={String(t.submitted)} note={`من ${t.branches} فرع`} />
    </div>
  );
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
      <p className={cn('mb-1 text-xs font-semibold', color)}>{title}</p>
      <ul className="space-y-0.5 text-xs text-gray-700">
        {items.map((x, i) => (
          <li key={`${x.key ?? x.label}-${i}`}>
            {x.label} <span className="text-gray-400">({x.where})</span> <span dir="ltr">{x.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BranchRow({ r }: { r: WkaAnalysisRow }) {
  const rankMove = r.rank != null && r.prev_rank != null ? r.prev_rank - r.rank : null;
  return (
    <Card className="space-y-3 p-3" data-testid="wka-analysis-row" data-branch={r.branch.name}>
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-sm font-semibold text-gray-700" title="الترتيب على الأقسام">
          {r.rank ?? '—'}
        </span>
        <div className="min-w-0 flex-1">
          <Link to={`/branch-meetings/wka/${r.wka_id}`} className="font-medium text-gray-900 hover:underline">
            {r.branch.institute} — {r.branch.name}
          </Link>
          <p className="text-[11px] text-gray-500">
            {rankMove ? (rankMove > 0 ? `طلع ${rankMove} في الترتيب` : `نزل ${-rankMove} في الترتيب`) : r.prev_rank != null ? 'نفس الترتيب' : 'أول شهر في المقارنة'}
            {' · '}
            الأرقام المُدخلة {r.filled} من {r.expected}
            {r.submitted && (
              <span className="ms-1 inline-flex items-center gap-0.5 text-emerald-700">
                <Lock className="h-3 w-3" /> مسلَّم
              </span>
            )}
          </p>
        </div>
        <div className="text-center">
          <p className="text-[11px] text-gray-500">الأقسام</p>
          <p className={cn('font-semibold', tone(r.departments))} dir="ltr" data-testid="wka-analysis-depts">
            {pctText(r.departments)}
          </p>
          <Delta d={r.delta.departments} testId="wka-analysis-delta" />
        </div>
        <div className="text-center">
          <p className="text-[11px] text-gray-500">النهائي</p>
          <p className={cn('font-semibold', tone(r.final))} dir="ltr">
            {pctText(r.final)}
          </p>
          <Delta d={r.delta.final} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        {SECTIONS.map(([k, label]) => (
          <span key={k} className="rounded bg-gray-50 px-2 py-1">
            {label} <span className={cn('font-medium', tone(r.sections[k]))} dir="ltr">{pctText(r.sections[k])}</span>{' '}
            <Delta d={r.delta.sections[k]} />
          </span>
        ))}
        {r.avg.months > 0 && (
          <span className="rounded bg-gray-50 px-2 py-1 text-gray-600">
            متوسط آخر {r.avg.months === 1 ? 'شهر' : `${r.avg.months} شهور`}: <span dir="ltr">{pctText(r.avg.departments)}</span>
          </span>
        )}
      </div>
      {(r.no_visit_months >= 2 || r.weak.length > 0) && (
        <div className="space-y-1 rounded bg-red-50 p-2 text-xs text-red-800" data-testid="wka-analysis-alert">
          {r.no_visit_months >= 2 && <p>{r.no_visit_months} شهور ورا بعض من غير زيارة إشرافية.</p>}
          {r.weak.length > 0 && <p>تحت 60% تلات شهور ورا بعض: {r.weak.map((w) => w.label).join('، ')}.</p>}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <ItemList
          title="أكتر اللي نزل"
          tone="text-red-700"
          testId="wka-analysis-drops"
          items={r.drops.map((x) => ({ key: x.key, label: x.label, where: x.where, text: `${pctText(x.prev_pct)} → ${pctText(x.pct)}` }))}
        />
        <ItemList
          title="أكتر اللي اتحسّن"
          tone="text-emerald-700"
          testId="wka-analysis-rises"
          items={r.rises.map((x) => ({ key: x.key, label: x.label, where: x.where, text: `${pctText(x.prev_pct)} → ${pctText(x.pct)}` }))}
        />
        <ItemList
          title="أكبر الخصومات من النهائي"
          tone="text-gray-700"
          testId="wka-analysis-reasons"
          items={r.reasons.map((x) => ({ label: x.label, where: x.where, text: `-${x.loss.toFixed(2)}` }))}
        />
      </div>
    </Card>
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
    <Card className="space-y-3 p-4" data-testid="wka-ai-card">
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
    <Card className="space-y-3 p-4" data-testid="wka-share-card">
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
    <div className="space-y-4" data-testid="wka-analysis-page">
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
          {data.totals.best && (
            <p className="text-sm text-gray-700">
              الأعلى على الأقسام: <span className="font-medium">{data.totals.best}</span>
              {data.totals.worst && (
                <>
                  {' · '}الأقل: <span className="font-medium">{data.totals.worst}</span>
                </>
              )}
            </p>
          )}
          <AiCard data={data} />
          <ShareCard data={data} />
          <div className="space-y-2">
            {data.rows.map((r) => (
              <BranchRow key={r.branch.id} r={r} />
            ))}
          </div>
          <p className="text-xs text-gray-500">
            المقارنة على درجة الأقسام (من غير الزيارة) عشان تبقى عادلة. «نزل» و«اتحسّن» على البند = قد إيه الخصم بتاعه من النهائي زاد أو قلّ عن الشهر اللي فات.
          </p>
        </>
      )}
    </div>
  );
}
