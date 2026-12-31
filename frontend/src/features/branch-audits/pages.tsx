/**
 * «طلبات التدقيق» للفروع: يرسلها موظف يحدده المسؤول لفرع واحد (مدير الفرع
 * ومحاسبه في الطلب نفسه)، يرد أيهما، ويقفله المرسل أو يعيده. بعد المهلة يُسجَّل
 * «إنذار» ويدخل المدير التنفيذي ويقرر.
 */
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, ClipboardCheck, Download, FilePlus2, Paperclip } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { FileDrop } from '../../shared/ui/FileDrop';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { downloadAttachment } from '../correspondence/content';
import type { AttachmentMeta } from '../correspondence/api';
import { RecipientPicker } from '../correspondence/components';
import { formatDate } from '../approvals/components';
import {
  branchAuditsApi,
  decisionText,
  DECISION_LABEL,
  EVENT_LABEL,
  STATUS_LABEL,
  type AuditDecision,
  type BranchAudit,
} from './api';

type Filter = '' | 'open' | 'overdue' | 'answered' | 'closed';
const FILTERS: Array<[Filter, string]> = [
  ['', 'الكل'],
  ['open', 'عند الفرع'],
  ['overdue', 'متأخرة'],
  ['answered', 'تم الرد'],
  ['closed', 'مغلقة'],
];

export function useBranchAuditMeta() {
  return useQuery({ queryKey: ['branch-audits', 'meta'], queryFn: branchAuditsApi.meta, staleTime: 60_000 });
}

export function StatusPill({ r }: { r: Pick<BranchAudit, 'status' | 'overdue'> }) {
  if (r.overdue) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700" data-testid="ba-status" data-status="overdue">
        <AlertTriangle className="h-3 w-3" />
        متأخر — انتهت المهلة
      </span>
    );
  }
  const tone = r.status === 'open' ? 'bg-amber-100 text-amber-800' : r.status === 'answered' ? 'bg-sky-100 text-sky-800' : 'bg-emerald-100 text-emerald-800';
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', tone)} data-testid="ba-status" data-status={r.status}>
      {STATUS_LABEL[r.status]}
    </span>
  );
}

function FileChip({ meta }: { meta: AttachmentMeta }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await downloadAttachment(meta);
        } finally {
          setBusy(false);
        }
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
    >
      {busy ? <Spinner size="sm" /> : <Download className="h-3.5 w-3.5" />}
      {meta.name}
    </button>
  );
}

function FilesInput({ id, files, onChange }: { id: string; files: File[]; onChange: (f: File[]) => void }) {
  return (
    <FileDrop onFiles={(picked) => onChange([...files, ...picked])}>
      <Label htmlFor={id}>ملفات (اختياري)</Label>
      <input
        id={id}
        type="file"
        multiple
        onChange={(e) => { onChange([...files, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }}
        className="block w-full text-sm text-gray-700 file:me-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-primary-700"
      />
      {files.length > 0 && (
        <p className="mt-1 text-xs text-gray-500">
          {files.map((f) => f.name).join('، ')}{' '}
          <button type="button" className="text-primary-700 hover:underline" onClick={() => onChange([])}>مسح</button>
        </p>
      )}
    </FileDrop>
  );
}

function NewAudit({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const { data: meta } = useBranchAuditMeta();
  const [branchId, setBranchId] = useState('');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const branch = meta?.branches.find((b) => b.id === branchId);
  const create = useMutation({
    mutationFn: () => branchAuditsApi.create({ branch_id: branchId, title, note, files }),
    onSuccess: (r) => onDone(r.id),
    onError: (err) => setError(toUserMessage(err, 'تعذر الإرسال')),
  });
  return (
    <Card className="space-y-3 p-4" data-testid="ba-new">
      <h3 className="font-semibold text-gray-900">طلب تدقيق جديد</h3>
      <div>
        <Label htmlFor="ba-branch">الفرع</Label>
        <select
          id="ba-branch"
          value={branchId}
          onChange={(e) => setBranchId(e.target.value)}
          className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">اختر الفرع…</option>
          {meta?.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.institute} — {b.name}
            </option>
          ))}
        </select>
        {branch && (
          <p className={cn('mt-1 text-xs', branch.has_manager && branch.has_accountant ? 'text-gray-500' : 'text-amber-700')}>
            يصل لمدير الفرع ومحاسبه
            {!branch.has_manager && ' — لا مدير مسجَّل لهذا الفرع'}
            {!branch.has_accountant && ' — لا محاسب محدد لهذا الفرع (من «أنواع الطلبات»)'}
          </p>
        )}
      </div>
      <div>
        <Label htmlFor="ba-title">العنوان</Label>
        <Input id="ba-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="مثل: مراجعة إيراد يوم الخميس" />
      </div>
      <div>
        <Label htmlFor="ba-note">المطلوب من الفرع</Label>
        <textarea id="ba-note" value={note} rows={4} maxLength={4000} onChange={(e) => setNote(e.target.value)} className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm" />
      </div>
      <FilesInput id="ba-files" files={files} onChange={setFiles} />
      <p className="text-xs text-gray-500">
        مهلة الرد {meta?.hours ?? 48} ساعة. لو انتهت دون رد يُسجَّل «إنذار» على الفرع ويصل الطلب للمدير التنفيذي ليقرر.
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          إلغاء
        </Button>
        <Button size="sm" disabled={!branchId || !title.trim()} loading={create.isPending} onClick={() => create.mutate()} data-testid="ba-send">
          إرسال للفرع
        </Button>
      </div>
    </Card>
  );
}

function AuditRow({ r }: { r: BranchAudit }) {
  return (
    <Link to={`/branch-audits/${r.id}`} className="block px-4 py-3 hover:bg-gray-50" data-testid="ba-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-gray-900">{r.title}</span>
        <StatusPill r={r} />
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
        <span>
          {r.branch.institute} — {r.branch.name}
        </span>
        <span>من {r.requested_by.full_name}</span>
        {r.status === 'open' && r.due_at && <span>المهلة حتى {formatDate(r.due_at)}</span>}
        {r.warnings > 0 && <span className="font-medium text-red-700">إنذارات: {r.warnings}</span>}
        {r.reference_number && <span dir="ltr">{r.reference_number}</span>}
      </div>
    </Link>
  );
}

function AuditList() {
  const [filter, setFilter] = useState<Filter>('');
  const { data, isLoading } = useQuery({ queryKey: ['branch-audits', 'list', filter], queryFn: () => branchAuditsApi.list(filter) });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" data-testid="ba-filters">
        {FILTERS.map(([k, label]) => (
          <Chip key={k} active={filter === k} onClick={() => setFilter(k)}>
            {label}
          </Chip>
        ))}
      </div>
      {isLoading ? (
        <Spinner />
      ) : !data?.length ? (
        <EmptyState icon={ClipboardCheck} title="لا طلبات تدقيق" />
      ) : (
        <Card className="divide-y divide-gray-100 overflow-hidden">
          {data.map((r) => (
            <AuditRow key={r.id} r={r} />
          ))}
        </Card>
      )}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn('rounded-full px-3 py-1 text-xs font-medium', active ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}
    >
      {children}
    </button>
  );
}

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function Report() {
  const [month, setMonth] = useState(thisMonth);
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-audits', 'report', month], queryFn: () => branchAuditsApi.report(month), enabled: Boolean(month) });
  return (
    <div className="space-y-3" data-testid="ba-report">
      <div className="flex items-center gap-2">
        <Label htmlFor="ba-month">الشهر</Label>
        <input id="ba-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-gray-300 px-2 py-1 text-sm" />
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقرير')}</p>
      ) : !data?.rows.length ? (
        <EmptyState icon={ClipboardCheck} title="لا طلبات تدقيق في هذا الشهر" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-600">
              <tr>
                <th className="px-3 py-2 text-start">الفرع</th>
                <th className="px-3 py-2">أُرسل</th>
                <th className="px-3 py-2">عند الفرع</th>
                <th className="px-3 py-2">تم الرد</th>
                <th className="px-3 py-2">مغلق</th>
                <th className="px-3 py-2">إنذارات</th>
                <th className="px-3 py-2 text-start">قرارات المدير التنفيذي</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.map((r) => {
                const decisions = (Object.keys(DECISION_LABEL) as AuditDecision[])
                  .filter((k) => r.decisions[k] > 0)
                  .map((k) => `${DECISION_LABEL[k]} ${r.decisions[k]}${k === 'deduction' ? ` (${r.deduction_days} يوم)` : ''}`);
                return (
                  <tr key={r.branch.id} data-testid="ba-report-row">
                    <td className="px-3 py-2">
                      {r.branch.institute} — {r.branch.name}
                    </td>
                    <td className="px-3 py-2 text-center">{r.sent}</td>
                    <td className="px-3 py-2 text-center">{r.open}</td>
                    <td className="px-3 py-2 text-center">{r.answered}</td>
                    <td className="px-3 py-2 text-center">{r.closed}</td>
                    <td className={cn('px-3 py-2 text-center', r.warnings ? 'font-semibold text-red-700' : '')} data-testid="ba-report-warnings">
                      {r.warnings}
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-700">{decisions.join('، ') || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

export function BranchAuditsPage() {
  const navigate = useNavigate();
  const { data: meta } = useBranchAuditMeta();
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState<'list' | 'report'>('list');
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link to="/approvals" className="text-gray-500 hover:text-gray-800" aria-label="الموافقات">
            <ArrowRight className="h-5 w-5" />
          </Link>
          <h2 className="text-lg font-semibold text-gray-900">طلبات التدقيق</h2>
        </div>
        {meta?.can_file && !creating && (
          <Button size="sm" onClick={() => setCreating(true)} data-testid="ba-new-btn">
            <FilePlus2 className="h-4 w-4" />
            طلب تدقيق جديد
          </Button>
        )}
      </div>
      {creating && <NewAudit onCancel={() => setCreating(false)} onDone={(id) => navigate(`/branch-audits/${id}`)} />}
      {meta?.can_report && (
        <div className="flex gap-1 border-b border-gray-200">
          {([['list', 'الطلبات'], ['report', 'تقرير الفروع']] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cn('border-b-2 px-4 py-2 text-sm font-medium', tab === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-800')}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {tab === 'report' ? <Report /> : <AuditList />}
    </div>
  );
}

function NoteBox({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <textarea id={id} value={value} rows={3} maxLength={4000} onChange={(e) => onChange(e.target.value)} className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm" />
    </div>
  );
}

function AnswerPanel({ r, onDone }: { r: BranchAudit; onDone: (x: BranchAudit) => void }) {
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: () => branchAuditsApi.answer(r.id, note, files),
    onSuccess: onDone,
    onError: (err) => setError(toUserMessage(err, 'تعذر الإرسال')),
  });
  return (
    <Card className="space-y-3 border-amber-200 p-4" data-testid="ba-answer-panel">
      <p className="text-sm font-medium text-gray-900">رد الفرع {r.overdue ? '— المهلة انتهت، رُدّ في أقرب وقت' : `— قبل ${formatDate(r.due_at)}`}</p>
      <NoteBox id="ba-answer-note" label="الرد" value={note} onChange={setNote} />
      <FilesInput id="ba-answer-files" files={files} onChange={setFiles} />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button size="sm" disabled={!note.trim() && !files.length} loading={act.isPending} onClick={() => act.mutate()} data-testid="ba-answer-send">
          إرسال الرد
        </Button>
      </div>
    </Card>
  );
}

function ReviewPanel({ r, onDone }: { r: BranchAudit; onDone: (x: BranchAudit) => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: (kind: 'close' | 'return') => (kind === 'close' ? branchAuditsApi.close(r.id, note) : branchAuditsApi.sendBack(r.id, note)),
    onSuccess: (x) => {
      setNote('');
      onDone(x);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  return (
    <Card className="space-y-3 border-sky-200 p-4" data-testid="ba-review-panel">
      <p className="text-sm font-medium text-gray-900">{r.status === 'answered' ? 'رد الفرع — راجعه' : 'الطلب عند الفرع'}</p>
      <NoteBox id="ba-review-note" label={r.can_return ? 'ملاحظة (مطلوبة للإعادة)' : 'ملاحظة (اختياري)'} value={note} onChange={setNote} />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        {r.can_return && (
          <Button size="sm" variant="outline" disabled={!note.trim()} loading={act.isPending && act.variables === 'return'} onClick={() => act.mutate('return')} data-testid="ba-return">
            إعادة للفرع
          </Button>
        )}
        <Button size="sm" loading={act.isPending && act.variables === 'close'} onClick={() => act.mutate('close')} data-testid="ba-close">
          {r.status === 'answered' ? 'قبول وإغلاق الطلب' : 'إغلاق الطلب'}
        </Button>
      </div>
    </Card>
  );
}

function DecidePanel({ r, onDone }: { r: BranchAudit; onDone: (x: BranchAudit) => void }) {
  const [decision, setDecision] = useState<AuditDecision>('notice');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const needsAmount = decision === 'deduction' || decision === 'extension';
  const choices = (Object.keys(DECISION_LABEL) as AuditDecision[]).filter((k) => k !== 'extension' || r.status === 'open');
  const act = useMutation({
    mutationFn: () => branchAuditsApi.decide(r.id, { decision, amount: needsAmount ? Number(amount) : null, note }),
    onSuccess: (x) => {
      setNote('');
      setAmount('');
      setError(null);
      onDone(x);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  return (
    <Card className="space-y-3 border-red-200 p-4" data-testid="ba-decide-panel">
      <p className="flex items-center gap-2 text-sm font-medium text-gray-900">
        <AlertTriangle className="h-4 w-4 text-red-600" />
        الفرع لم يُنجز الطلب في المهلة — قرارك
      </p>
      <div role="group" className="flex flex-wrap gap-1.5">
        {choices.map((k) => (
          <Chip key={k} active={decision === k} onClick={() => setDecision(k)}>
            {DECISION_LABEL[k]}
          </Chip>
        ))}
      </div>
      {needsAmount && (
        <div className="max-w-xs">
          <Label htmlFor="ba-amount">{decision === 'deduction' ? 'عدد أيام الخصم' : 'المهلة الإضافية بالساعات'}</Label>
          <Input id="ba-amount" type="number" min={1} max={decision === 'deduction' ? 30 : 720} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      )}
      <NoteBox id="ba-decide-note" label="ملاحظة (اختياري)" value={note} onChange={setNote} />
      <p className="text-xs text-gray-500">يصل القرار لمدير الفرع ومحاسبه ومرسل الطلب، ويُسجَّل على الطلب وفي تقرير الفروع.</p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button size="sm" variant="danger" disabled={needsAmount && !Number(amount)} loading={act.isPending} onClick={() => act.mutate()} data-testid="ba-decide">
          تسجيل القرار
        </Button>
      </div>
    </Card>
  );
}

function AuditDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: r, isLoading, error } = useQuery({ queryKey: ['branch-audits', 'detail', id], queryFn: () => branchAuditsApi.get(id) });
  const done = (x: BranchAudit) => {
    queryClient.setQueryData(['branch-audits', 'detail', id], x);
    void queryClient.invalidateQueries({ queryKey: ['branch-audits', 'list'] });
  };
  if (isLoading) return <Spinner />;
  if (error || !r) return <EmptyState icon={ClipboardCheck} title="لا يمكن عرض هذا الطلب" />;
  return (
    <div className="mx-auto max-w-3xl space-y-4" data-testid="ba-detail">
      <Link to="/branch-audits" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800">
        <ArrowRight className="h-4 w-4" />
        طلبات التدقيق
      </Link>
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900" data-testid="ba-title">
            {r.title}
          </h2>
          <StatusPill r={r} />
        </div>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <div>
            <dt className="inline text-gray-500">الفرع: </dt>
            <dd className="inline text-gray-900">
              {r.branch.institute} — {r.branch.name}
            </dd>
          </div>
          <div>
            <dt className="inline text-gray-500">من: </dt>
            <dd className="inline text-gray-900">{r.requested_by.full_name}</dd>
          </div>
          <div>
            <dt className="inline text-gray-500">إلى: </dt>
            <dd className="inline text-gray-900" data-testid="ba-recipients">
              {r.recipients?.map((u) => u.full_name).join('، ')}
            </dd>
          </div>
          <div>
            <dt className="inline text-gray-500">أُرسل: </dt>
            <dd className="inline text-gray-900">{formatDate(r.created_at)}</dd>
          </div>
          {r.status === 'open' && (
            <div>
              <dt className="inline text-gray-500">المهلة حتى: </dt>
              <dd className={cn('inline', r.overdue ? 'font-medium text-red-700' : 'text-gray-900')} data-testid="ba-due">
                {formatDate(r.due_at)}
              </dd>
            </div>
          )}
          {r.warnings > 0 && (
            <div>
              <dt className="inline text-gray-500">إنذارات: </dt>
              <dd className="inline font-medium text-red-700" data-testid="ba-warnings">
                {r.warnings}
              </dd>
            </div>
          )}
          {r.reference_number && (
            <div>
              <dt className="inline text-gray-500">الرقم: </dt>
              <dd className="inline text-gray-900" dir="ltr">
                {r.reference_number}
              </dd>
            </div>
          )}
        </dl>
        {r.note && <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm text-gray-800">{r.note}</p>}
        {!!r.attachments?.length && (
          <div className="flex flex-wrap items-center gap-2">
            <Paperclip className="h-4 w-4 text-gray-400" />
            {r.attachments.map((a) => (
              <FileChip key={a.id} meta={a} />
            ))}
          </div>
        )}
      </Card>

      {r.can_decide && <DecidePanel r={r} onDone={done} />}
      {r.can_answer && <AnswerPanel r={r} onDone={done} />}
      {(r.can_close || r.can_return) && <ReviewPanel r={r} onDone={done} />}

      <Card className="p-4">
        <h3 className="mb-3 text-sm font-semibold text-gray-900">السجل</h3>
        <ol className="space-y-3" data-testid="ba-timeline">
          {r.events?.map((e) => (
            <li key={e.id} className="border-s-2 border-gray-200 ps-3" data-testid="ba-event" data-kind={e.kind}>
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className={cn('font-medium', e.kind === 'overdue' ? 'text-red-700' : 'text-gray-900')}>
                  {e.kind === 'decision' ? `${EVENT_LABEL.decision}: ${decisionText(e)}` : EVENT_LABEL[e.kind]}
                </span>
                <span className="text-xs text-gray-500">
                  {e.actor ? e.actor.full_name : 'النظام'} · {formatDate(e.created_at)}
                </span>
              </div>
              {e.note && <p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">{e.note}</p>}
              {e.files.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-2">
                  {e.files.map((f) => (
                    <FileChip key={f.id} meta={f} />
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

export function BranchAuditDetailPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <AuditDetail key={id} id={id} /> : null;
}

/** في «أنواع الطلبات»: من يرسل طلبات التدقيق، والمهلة، ومحاسب كل فرع. */
export function BranchAuditSettingsCard() {
  const { data: meta } = useBranchAuditMeta();
  return meta?.can_manage ? <SettingsCard /> : null;
}

function SettingsCard() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['branch-audits', 'settings'], queryFn: branchAuditsApi.settings });
  const [hours, setHours] = useState<string | null>(null);
  const [filers, setFilers] = useState<string[] | null>(null);
  const [accountants, setAccountants] = useState<Record<string, string | null>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      branchAuditsApi.saveSettings({
        ...(hours !== null ? { hours: Number(hours) } : {}),
        ...(filers !== null ? { filer_ids: filers } : {}),
        accountants,
      }),
    onSuccess: (out) => {
      queryClient.setQueryData(['branch-audits', 'settings'], out);
      void queryClient.invalidateQueries({ queryKey: ['branch-audits', 'meta'] });
      setHours(null);
      setFilers(null);
      setAccountants({});
      setError(null);
      setMessage('تم الحفظ');
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  if (isLoading || !data) return null;
  const dirty = hours !== null || filers !== null || Object.keys(accountants).length > 0;
  const accOf = (branchId: string, current: string | null) =>
    branchId in accountants ? (accountants[branchId] ? [accountants[branchId] as string] : []) : current ? [current] : [];
  return (
    <Card className="space-y-4 p-4" data-testid="ba-settings">
      <div>
        <h3 className="flex items-center gap-2 font-semibold text-gray-900">
          <ClipboardCheck className="h-4 w-4 text-primary-700" />
          طلب تدقيق للفروع
        </h3>
        <p className="mt-1 text-xs text-gray-500">
          يرسله الموظفون المحددون هنا لفرع واحد، فيصل لمدير الفرع ومحاسبه معًا ويرد أيهما. بعد المهلة دون رد يُسجَّل «إنذار» ويصل
          الطلب للمدير التنفيذي ليقرر.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
        <RecipientPicker
          id="ba-filers"
          label="من يرسل طلبات التدقيق"
          value={filers ?? data.filers.map((u) => u.id)}
          onChange={(v) => {
            setFilers(v);
            setMessage(null);
          }}
        />
        <div>
          <Label htmlFor="ba-hours">مهلة الفرع (ساعة)</Label>
          <Input
            id="ba-hours"
            type="number"
            min={1}
            max={720}
            value={hours ?? String(data.hours)}
            onChange={(e) => {
              setHours(e.target.value);
              setMessage(null);
            }}
          />
        </div>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium text-gray-800">محاسب كل فرع</p>
        <div className="divide-y divide-gray-100 rounded-lg border border-gray-200">
          {data.branches.map((b) => (
            <div key={b.id} className="grid items-end gap-2 p-3 sm:grid-cols-[14rem_1fr]" data-testid="ba-branch-row">
              <div className="text-sm">
                <p className="font-medium text-gray-900">
                  {b.institute} — {b.name}
                </p>
                <p className="text-xs text-gray-500">المدير: {b.managers.map((m) => m.full_name).join('، ') || 'لا أحد'}</p>
              </div>
              <RecipientPicker
                id={`ba-acc-${b.id}`}
                label="المحاسب"
                value={accOf(b.id, b.accountant?.id ?? null)}
                onChange={(v) => {
                  setAccountants((prev) => ({ ...prev, [b.id]: v.length ? v[v.length - 1] : null }));
                  setMessage(null);
                }}
              />
            </div>
          ))}
        </div>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        {message && <span className="text-xs text-emerald-700" data-testid="ba-settings-msg">{message}</span>}
        <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="ba-settings-save">
          حفظ
        </Button>
      </div>
    </Card>
  );
}

export const BranchAuditsPages = { List: BranchAuditsPage, Detail: BranchAuditDetailPage };
