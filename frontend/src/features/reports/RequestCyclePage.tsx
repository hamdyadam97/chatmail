import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ChevronLeft, Download, FileDown, ListTree } from 'lucide-react';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { apiFetch, rawFetch, toUserMessage, ApiError } from '../../shared/api';
import { saveBlob } from '../../shared/lib/download';
import { cn } from '../../shared/lib/cn';
import { STATUS_LABELS, type RequestStatus } from '../approvals/api';
import { formatDate } from '../approvals/components';

// ---------------------------------------------------------------------------
// العقد — تقرير دورة الطلبات: اسم منفّذ كل خطوة ووقتها (مركزي فقط، كل عرض يُدقَّق)
// ---------------------------------------------------------------------------

interface UserRef {
  id: string;
  full_name: string;
  username: string;
}

interface CycleType {
  id: string;
  name: string;
  is_active: boolean;
}

interface CycleMeta {
  types: CycleType[];
  branches: Array<{ id: string; name: string; institute: string }>;
  default_type_name: string;
}

interface Slot {
  user: UserRef;
  decision: 'approved' | 'rejected' | 'returned' | null;
  decided_at: string | null;
  delegated: boolean;
  deferred_at: string | null;
}

interface StepRow {
  step_order: number;
  step_type: string;
  status: string;
  approvers: Slot[];
}

interface TimelineEvent {
  kind: string;
  label: string;
  actor: UserRef | null;
  step_order: number;
  round: number;
  created_at: string;
}

interface CycleRow {
  id: string;
  correspondence_id: string;
  reference_number: string | null;
  title: string | null;
  workflow_name: string | null;
  requester: UserRef;
  branch: string | null;
  institute: string | null;
  created_at: string;
  status: RequestStatus;
  decided_at: string | null;
  completed_at: string | null;
  round: number;
  presigned: { by: UserRef; disputed_at: string | null } | null;
  delivered: boolean;
  steps: StepRow[];
  execution: { executor: UserRef | null; state: 'none' | 'waiting' | 'blocked' | 'executed'; at: string | null; has_receipt: boolean };
  audit: { auditor: UserRef | null; state: '' | 'pending' | 'flagged' | 'passed'; reached: boolean; at: string | null; auto: boolean; due_at: string | null };
  /** صف «تدقيق تلقائي»: مدير مركزي يستطيع إعادته «لم يدقق» من التقرير مباشرة. */
  can_reopen: boolean;
  timeline: TimelineEvent[];
}

interface CycleReport {
  type: { id: string | null; name: string };
  period: { from: string; to: string };
  rows: CycleRow[];
  truncated: boolean;
  max_rows: number;
  summary: {
    total: number;
    by_status: Record<string, number>;
    execution: Record<'executed' | 'waiting' | 'blocked' | 'none', number>;
    audit: Record<'pending' | 'flagged' | 'passed' | 'auto', number>;
    presigned: number;
  };
  generated_at: string;
}

const DECISION_LABELS: Record<string, string> = { approved: 'اعتمد', rejected: 'رفض', returned: 'أعاد للمراجعة' };
const EXECUTION_LABELS: Record<CycleRow['execution']['state'], string> = {
  none: 'لم يبدأ التنفيذ',
  waiting: 'بانتظار التنفيذ',
  blocked: 'تعذّر التنفيذ',
  executed: 'تم التنفيذ',
};
const AUDIT_LABELS: Record<string, string> = {
  '': '—', // لم تصل إلى مرحلة التدقيق بعد
  pending: 'لم يدقق', // وصلت للتدقيق ولم تُدقَّق — تظهر تلقائيًا عند دخول المرحلة
  flagged: 'ملاحظة تدقيق — عند المنفّذ',
  passed: 'تم التدقيق — سليم',
};

/** اليوم المحلي بصيغة YYYY-MM-DD — ‏`toISOString` يعطي تاريخ UTC، وبين 00:00–03:00
 * بتوقيت الرياض يكون تاريخ الأمس فيخفي طلبات اليوم من فلاتر التقارير. */
const isoDay = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

function qsOf(p: { type: string; branch: string; status: string; from: string; to: string; q: string; execution: string; audit: string }): string {
  const params = new URLSearchParams();
  if (p.type) params.set('type', p.type);
  if (p.branch) params.set('branch', p.branch);
  if (p.status) params.set('status', p.status);
  if (p.execution) params.set('execution', p.execution);
  if (p.audit) params.set('audit', p.audit);
  if (p.from) params.set('from', p.from);
  if (p.to) params.set('to', p.to);
  if (p.q.trim()) params.set('q', p.q.trim());
  return params.toString();
}

function stepsText(row: CycleRow): string {
  const multi = row.steps.length > 1;
  return row.steps
    .map((step) =>
      step.approvers
        .map((slot) => {
          let label: string;
          if (slot.decision) {
            label = DECISION_LABELS[slot.decision] ?? slot.decision;
            if (slot.delegated) label += ' (بالتفويض)';
            label += ` — ${formatDate(slot.decided_at)}`;
          } else if (slot.deferred_at) {
            label = 'أجّل القرار';
          } else {
            label = 'بانتظار قراره';
          }
          if (step.status === 'skipped') label += ' (الخطوة تُخطّي)';
          return multi ? `الخطوة ${step.step_order}: ${slot.user.full_name} — ${label}` : `${slot.user.full_name} — ${label}`;
        })
        .join(' · '),
    )
    .filter(Boolean)
    .join(' · ');
}

function executionText(row: CycleRow): string {
  const ex = row.execution;
  const label = EXECUTION_LABELS[ex.state];
  const when = ex.at && (ex.state === 'executed' || ex.state === 'blocked') ? ` — ${formatDate(ex.at)}` : '';
  const receipt = ex.has_receipt ? ' — بإيصال' : '';
  return ex.executor ? `${label} (${ex.executor.full_name})${when}${receipt}` : label;
}

function auditText(row: CycleRow): string {
  const au = row.audit;
  if (!au.reached) {
    // لم تبلغ مرحلة التدقيق: «—» أثناء الاعتماد/التنفيذ، أو «بلا تدقيق» لمنفَّذ بلا مدقق
    return row.status === 'completed' ? 'بلا تدقيق' : '—';
  }
  const label = au.auto ? 'تدقيق تلقائي — انتهت مهلة المدقق' : AUDIT_LABELS[au.state] ?? au.state;
  const when = au.state && au.at ? ` — ${formatDate(au.at)}` : '';
  return au.auditor ? `${label} (${au.auditor.full_name})${when}` : label;
}

function flagsText(row: CycleRow): string[] {
  const flags: string[] = [];
  if (row.presigned) {
    flags.push(`موقّع مسبقًا من ${row.presigned.by.full_name}` + (row.presigned.disputed_at ? ' — أفاد أنه لم يوقّعه' : ''));
  }
  if (row.delivered) flags.push('أُرسل لأصحابه بعد الاعتماد');
  if (row.round > 1) flags.push(`الجولة ${row.round}`);
  return flags;
}

/** زر «إعادة فتح التدقيق» داخل التقرير — لصف «تدقيق تلقائي» يملكه مدير مركزي. */
function ReopenAuditButton({ row }: { row: CycleRow }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reopen = useMutation({
    mutationFn: () => apiFetch(`/approvals/${row.id}/audit-reopen/`, { method: 'POST' }),
    onSuccess: () => {
      setConfirm(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['reports', 'cycle'] });
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت إعادة فتح التدقيق')),
  });
  if (!confirm) {
    return (
      <button
        type="button"
        data-testid={`cycle-reopen-${row.id}`}
        onClick={() => setConfirm(true)}
        className="mt-1 block rounded border border-gray-300 px-1.5 py-0.5 text-[11px] text-gray-600 hover:bg-gray-100"
      >
        إعادة فتح التدقيق
      </button>
    );
  }
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5" data-testid={`cycle-reopen-confirm-${row.id}`}>
      <span className="text-[11px] text-gray-600">يُعاد «لم يدقق» للمدقق بمهلة جديدة — متأكد؟</span>
      <button
        type="button"
        onClick={() => reopen.mutate()}
        disabled={reopen.isPending}
        className="rounded bg-primary-700 px-1.5 py-0.5 text-[11px] text-white hover:bg-primary-800 disabled:opacity-50"
      >
        نعم
      </button>
      <button type="button" onClick={() => setConfirm(false)} className="rounded border border-gray-300 px-1.5 py-0.5 text-[11px] text-gray-600 hover:bg-gray-100">
        إلغاء
      </button>
      {error && <span className="text-[11px] text-red-600">{error}</span>}
    </span>
  );
}

/** سطر قابل للتوسيع يعرض عند الفتح سجل أحداث الطلب. */
function Row({ row, open, onToggle }: { row: CycleRow; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="cursor-pointer border-t border-gray-100 align-top hover:bg-gray-50" onClick={onToggle} data-testid={`cycle-row-${row.id}`}>
        <td className="py-2">
          <span className="flex items-center gap-1">
            {open ? <ChevronDown className="h-3.5 w-3.5 text-gray-400" /> : <ChevronLeft className="h-3.5 w-3.5 text-gray-400" />}
            <span className="tabular-nums text-gray-700">{row.reference_number ?? '—'}</span>
          </span>
        </td>
        <td className="py-2 text-gray-800">{row.title ?? '—'}</td>
        <td className="py-2 text-gray-700">{row.requester.full_name}</td>
        <td className="py-2 text-gray-600">{row.branch ?? '—'}</td>
        <td className="py-2 tabular-nums text-gray-600">{formatDate(row.created_at)}</td>
        <td className="py-2">
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-xs font-medium',
              row.status === 'pending' && 'bg-amber-50 text-amber-700',
              row.status === 'approved' && 'bg-emerald-50 text-emerald-700',
              row.status === 'completed' && 'bg-teal-100 text-teal-800',
              row.status === 'rejected' && 'bg-red-50 text-red-700',
              row.status === 'returned' && 'bg-orange-50 text-orange-700',
              row.status === 'cancelled' && 'bg-gray-100 text-gray-600',
            )}
          >
            {STATUS_LABELS[row.status]}
          </span>
        </td>
        <td className="max-w-72 py-2 text-gray-700">{stepsText(row)}</td>
        <td className="py-2 text-gray-700">{executionText(row)}</td>
        <td className="py-2">
          {row.audit.auto ? (
            <span
              className="inline-block rounded-md bg-gray-200/80 px-2 py-1 text-xs font-medium text-gray-700"
              data-testid="cycle-auto-badge"
              title="أغلقه النظام تلقائيًا بانتهاء مهلة المدقق — دون تدقيق بشري"
            >
              {auditText(row)}
            </span>
          ) : (
            <span className="text-gray-700">{auditText(row)}</span>
          )}
          {row.audit.auto && row.can_reopen && <ReopenAuditButton row={row} />}
        </td>
      </tr>
      {open && (
        <tr className="border-t border-gray-100 bg-gray-50/60">
          <td colSpan={9} className="px-6 py-3">
            <div className="flex flex-wrap gap-x-10 gap-y-2 text-xs">
              <div>
                <div className="mb-1 font-semibold text-gray-800">التفاصيل</div>
                <p className="text-gray-600">المعهد: {row.institute ?? '—'}</p>
                <p className="text-gray-600">تاريخ آخر قرار: {formatDate(row.decided_at)}</p>
                <p className="text-gray-600">تاريخ الإتمام: {formatDate(row.completed_at)}</p>
                {flagsText(row).map((f) => (
                  <p key={f} className="text-amber-700">{f}</p>
                ))}
                {!flagsText(row).length && <p className="text-gray-400">بلا ملاحظات خاصة</p>}
              </div>
              <div className="min-w-64 flex-1">
                <div className="mb-1 font-semibold text-gray-800">سجل الأحداث</div>
                {row.timeline.length === 0 ? (
                  <p className="text-gray-400">لا أحداث مسجلة</p>
                ) : (
                  <ul className="space-y-1">
                    {row.timeline.map((e, i) => (
                      <li key={i} className="flex items-center justify-between gap-3 text-gray-600">
                        <span>
                          {e.label}
                          {e.actor ? <> — <span className="text-gray-800">{e.actor.full_name}</span></> : null}
                        </span>
                        <span className="tabular-nums text-gray-400">{formatDate(e.created_at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export function RequestCyclePage() {
  const { data: meta, isLoading: metaLoading, error: metaError } = useQuery({
    queryKey: ['reports', 'cycle', 'meta'],
    queryFn: () => apiFetch<CycleMeta>('/reports/request-cycle/meta/'),
    retry: false,
  });

  const [typeId, setTypeId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 89 * 86400_000)));
  const [to, setTo] = useState(isoDay(new Date()));
  const [q, setQ] = useState('');
  const [qf, setQf] = useState({ execution: '', audit: '' });
  const [applied, setApplied] = useState({ type: '', branch: '', status: '', from: '', to: '', q: '', execution: '', audit: '' });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [exportError, setExportError] = useState<string | null>(null);

  const reportKey = ['reports', 'cycle', applied];
  const {
    data: report,
    isFetching,
    error: reportError,
  } = useQuery({
    queryKey: reportKey,
    queryFn: () => apiFetch<CycleReport>(`/reports/request-cycle/?${qsOf(applied)}`),
    enabled: Boolean(meta) && Boolean(applied.from),
  });

  if (metaLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (metaError || !meta) {
    return (
      <EmptyState
        icon={ListTree}
        title="التقرير متاح للمدير التنفيذي ومدير النظام فقط"
        description="تقرير دورة الطلبات يعرض أسماء من نفّذ كل خطوة في كل طلب، لذلك يقتصر على من يملك صلاحية التقارير المركزية."
        className="mx-auto mt-8 max-w-lg"
      />
    );
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setExpanded(new Set());
    setApplied({ type: typeId, branch: branchId, status, from, to, q, execution: qf.execution, audit: qf.audit });
  };

  /** ضغطة بطاقة ملخص = فلتر فوري على الجدول (نفس قواعد البطاقة). */
  const applyTile = (next: { status: string; execution: string; audit: string }) => {
    setStatus(next.status);
    setQf({ execution: next.execution, audit: next.audit });
    setExpanded(new Set());
    setApplied({ type: typeId, branch: branchId, status: next.status, from, to, q, execution: next.execution, audit: next.audit });
  };

  const QUICK_LABELS: Record<string, string> = {
    waiting: 'بانتظار التنفيذ',
    executed: 'تم التنفيذ',
    blocked: 'تعذّر التنفيذ',
    pending: 'لم يدقق',
    flagged: 'ملاحظة تدقيق',
    passed: 'تم التدقيق — سليم',
    auto: 'تدقيق تلقائي',
  };
  const quickLabel = applied.status
    ? STATUS_LABELS[applied.status as RequestStatus] ?? applied.status
    : applied.execution
      ? `التنفيذ: ${QUICK_LABELS[applied.execution] ?? applied.execution}`
      : applied.audit
        ? `التدقيق: ${QUICK_LABELS[applied.audit] ?? applied.audit}`
        : '';
  const clearQuick = () => applyTile({ status: '', execution: '', audit: '' });

  const exportExcel = async () => {
    setExportError(null);
    try {
      const res = await rawFetch(`/reports/request-cycle/export/?${qsOf(applied)}`, {});
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
      const name = `دورة-الطلبات-${report?.type.name ?? ''}-${applied.from || applied.to}.xlsx`;
      saveBlob(await res.blob(), name);
    } catch (err) {
      setExportError(toUserMessage(err, 'تعذر تصدير التقرير'));
    }
  };

  /** نفس الفلاتر المطبَّقة — الخادم يبني التقرير من نفس الاستعلام. */
  const exportPdf = async () => {
    setExportError(null);
    try {
      const res = await rawFetch(`/reports/request-cycle/export/pdf/?${qsOf(applied)}`, {});
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
      saveBlob(await res.blob(), `تقرير-دورة-الطلبات-${applied.from || applied.to}.pdf`);
    } catch (err) {
      setExportError(toUserMessage(err, 'تعذر تصدير التقرير'));
    }
  };

  const s = report?.summary;
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">تقرير دورة الطلبات</h2>
          <p className="text-xs text-gray-500">
            كل طلب بخطواته: من اعتمد ومتى، من نفّذ، من دقّق — بأسماء الموظفين. متاح للمدير التنفيذي ومدير النظام، وكل عرض أو تصدير يُسجَّل في سجل التدقيق. بلا ملاحظات ولا محتوى.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => window.history.back()}>
          <ArrowLeft className="h-4 w-4" />
          رجوع
        </Button>
      </div>

      <Card className="p-4">
        <form className="grid grid-cols-1 gap-3 md:grid-cols-6" onSubmit={submit}>
          <div>
            <Label htmlFor="c-type">نوع الطلب</Label>
            <select
              id="c-type"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
              className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
            >
              <option value="">«{meta.default_type_name}» (الافتراضي)</option>
              {meta.types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.is_active ? '' : ' (مخفي)'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="c-branch">الفرع</Label>
            <select id="c-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm">
              <option value="">كل الفروع</option>
              {meta.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} — {b.institute}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="c-status">الحالة</Label>
            <select id="c-status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm">
              <option value="">كل الحالات</option>
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="c-from">من</Label>
            <Input id="c-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="c-to">إلى</Label>
            <Input id="c-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="c-q">بحث</Label>
            <Input id="c-q" placeholder="عنوان أو رقم مرجعي" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="flex items-end gap-2 md:col-span-6">
            <Button type="submit" className="flex-1" loading={isFetching}>
              عرض
            </Button>
            <Button type="button" variant="outline" onClick={() => void exportPdf()} disabled={!report} title="تصدير التقرير المعروض (بنفس الفلاتر) كملف PDF">
              <FileDown className="h-4 w-4" />
              تصدير PDF
            </Button>
            <Button type="button" variant="outline" onClick={() => void exportExcel()} disabled={!report} title="تصدير التقرير المعروض كملف Excel">
              <Download className="h-4 w-4" />
              Excel
            </Button>
          </div>
        </form>
        {exportError && <p className="mt-2 text-sm text-red-600">{exportError}</p>}
      </Card>

      {reportError && <Card className="p-4 text-sm text-red-600">{toUserMessage(reportError, 'تعذر تحميل التقرير')}</Card>}

      {report && s && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            {(
              [
                { testid: 'cycle-tile-total', label: 'إجمالي الطلبات', value: s.total, active: !applied.status && !applied.execution && !applied.audit, next: { status: '', execution: '', audit: '' }, tone: 'text-gray-900' },
                { testid: 'cycle-tile-pending', label: 'قيد الاعتماد', value: s.by_status.pending ?? 0, active: applied.status === 'pending' && !applied.execution && !applied.audit, next: { status: 'pending', execution: '', audit: '' }, tone: 'text-amber-700' },
                { testid: 'cycle-tile-waiting', label: 'بانتظار التنفيذ', value: s.execution.waiting, active: applied.execution === 'waiting', next: { status: '', execution: 'waiting', audit: '' }, tone: 'text-violet-700' },
                { testid: 'cycle-tile-executed', label: 'تم التنفيذ', value: s.execution.executed, active: applied.execution === 'executed', next: { status: '', execution: 'executed', audit: '' }, tone: 'text-teal-700' },
                { testid: 'cycle-tile-audit-passed', label: 'تم التدقيق — سليم', value: s.audit.passed, active: applied.audit === 'passed', next: { status: '', execution: '', audit: 'passed' }, tone: 'text-emerald-700' },
                { testid: 'cycle-tile-audit-pending', label: 'لم يدقق', value: s.audit.pending, active: applied.audit === 'pending', next: { status: '', execution: '', audit: 'pending' }, tone: 'text-gray-600' },
                { testid: 'cycle-tile-audit-auto', label: 'تدقيق تلقائي', value: s.audit.auto, active: applied.audit === 'auto', next: { status: '', execution: '', audit: 'auto' }, tone: 'text-gray-500' },
              ] as const
            ).map((tile) => (
              <button
                key={tile.testid}
                type="button"
                data-testid={tile.testid}
                aria-pressed={tile.active}
                onClick={() => applyTile(tile.next)}
                title="اضغط لعرض طلبات هذه الحالة"
                className={cn(
                  'rounded-xl border p-3 text-start transition',
                  tile.active ? 'border-primary-600 bg-primary-50/50 ring-2 ring-primary-600' : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50',
                )}
              >
                <div className="text-xs text-gray-500">{tile.label}</div>
                <div className={cn('mt-1 text-xl font-semibold tabular-nums', tile.tone)}>{tile.value}</div>
              </button>
            ))}
          </div>
          {quickLabel && (
            <p className="flex items-center gap-2 text-xs text-gray-600" data-testid="cycle-quickfilter">
              عرض محدد: <span className="font-medium text-gray-800">{quickLabel}</span>
              <button type="button" onClick={clearQuick} className="rounded-full border border-gray-300 px-2 py-0.5 text-gray-500 hover:bg-gray-100">
                مسح ×
              </button>
            </p>
          )}

          <Card className="overflow-x-auto p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-900">
                {report.type.name} — {report.period.from} ← {report.period.to}
              </h3>
              <span className="text-xs text-gray-400">اضغط سطرًا لسجل أحداثه</span>
            </div>
            {report.rows.length === 0 ? (
              <p className="py-10 text-center text-sm text-gray-400">لا طلبات بهذه الفلاتر</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-xs text-gray-500">
                  <tr>
                    <th className="py-2 text-start font-medium">الرقم المرجعي</th>
                    <th className="py-2 text-start font-medium">العنوان</th>
                    <th className="py-2 text-start font-medium">مقدّم الطلب</th>
                    <th className="py-2 text-start font-medium">الفرع</th>
                    <th className="py-2 text-start font-medium">قُدِّم في</th>
                    <th className="py-2 text-start font-medium">الحالة</th>
                    <th className="py-2 text-start font-medium">خطوات الاعتماد</th>
                    <th className="py-2 text-start font-medium">التنفيذ</th>
                    <th className="py-2 text-start font-medium">التدقيق</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row) => (
                    <Row
                      key={row.id}
                      row={row}
                      open={expanded.has(row.id)}
                      onToggle={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(row.id)) next.delete(row.id);
                          else next.add(row.id);
                          return next;
                        })
                      }
                    />
                  ))}
                </tbody>
              </table>
            )}
            {report.truncated && (
              <p className="mt-2 text-xs text-amber-700">
                النتائج أكثر من {report.max_rows} طلبًا في هذه الفترة — اضبط الفترة أو الفلاتر لعرض الباقي.
              </p>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

/** بطاقة تمهيد للتقرير تظهر داخل صفحة التقارير لمن يملك الوصول المركزي فقط. */
export function RequestCycleLink() {
  const { data } = useQuery({
    queryKey: ['reports', 'cycle', 'meta'],
    queryFn: () => apiFetch<CycleMeta>('/reports/request-cycle/meta/'),
    retry: false,
    staleTime: 60_000,
  });
  if (!data) return null;
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">تقرير دورة الطلبات</h3>
          <p className="text-xs text-gray-500">
            لكل طلب: من اعتمد في كل خطوة ومتى، من نفّذ، من دقّق — بأسماء الموظفين، مع فلاتر بالنوع والفرع والحالة والفترة وتصدير Excel.
          </p>
        </div>
        <Link to="/reports/request-cycle">
          <Button variant="outline" size="sm">
            فتح التقرير
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
      </div>
    </Card>
  );
}
