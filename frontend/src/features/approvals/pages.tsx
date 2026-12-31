import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CheckCheck, Clock, Download, FilePlus2, FileSignature, Lock, Paperclip, PenLine, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { FileDrop } from '../../shared/ui/FileDrop';
import { toUserMessage } from '../../shared/api';
import { useAuth } from '../auth/AuthContext';
import { useBranchAuditMeta } from '../branch-audits/pages';
import { ConversationTasks, TaskOrderButton, useTaskOrderMeta } from '../task-orders/components';
import { correspondenceApi } from '../correspondence/api';
import { RecipientPicker } from '../correspondence/components';
import {
  approvalsApi,
  DECISION_LABELS,
  type ApprovalRequest,
  type AuditStage,
  type Decision,
  type ExecutorFilters,
  type ExecutorStage,
  type FileKind,
  type FilePlacement,
  type FileRef,
  type RequestFile,
  type WorkflowTemplate,
} from './api';
import { SignatureManager } from './SignaturePad';
import { SignPlacer, type Placement } from './SignPlacer';
import { saveBlob } from '../../shared/lib/download';
import { NoteBanner, StatusBadge, StepsView, Timeline, formatDate } from './components';

type Tab = 'pending_mine' | 'received' | 'watching' | 'requested_by_me' | 'executor' | 'auditor' | 'delegations';
type Box = Exclude<Tab, 'delegations' | 'auditor'>;
/**
 * أين الطلب الآن (للقوائم غير «للتنفيذ»): عند المعتمدين، عند المنفّذ (كالمحاسب) بعد اكتمال
 * التوقيع، أو وصله مباشرة لأنه رُفع موقّعًا ورقيًا (لم يُوقَّع في النظام)، منفَّذ، مرفوض / معاد.
 */
type ListStage = 'approvers' | 'executor' | 'direct' | 'done' | 'closed';
const LIST_STAGES: Array<[ListStage, string]> = [
  ['approvers', 'عند المعتمدين — لم يكتمل التوقيع'],
  ['executor', 'عند المنفّذ — موقّع وبانتظار التنفيذ'],
  ['direct', 'عند المنفّذ مباشرة — موقّع ورقيًا'],
  ['done', 'منفَّذ'],
  ['closed', 'مرفوض / معاد / ملغى'],
];
function listStage(r: ApprovalRequest): ListStage | null {
  if (r.status === 'pending') return 'approvers';
  if (r.status === 'approved') return r.executor ? (r.presigned_by ? 'direct' : 'executor') : null;
  if (r.status === 'completed') return 'done';
  return 'closed';
}

const EMPTY_TITLES: Record<Box, string> = {
  pending_mine: 'لا طلبات بانتظار قرارك',
  received: 'لم يصلك أي طلب اعتماد',
  watching: 'لا طلبات أنت نسخة فيها للعلم',
  requested_by_me: 'لم تقدّم طلبات اعتماد',
  executor: 'لا طلبات',
};

/** أين الطلب الآن (للمنفّذ): في خطوتي، عند المعتمدين، بانتظار التنفيذ، منفَّذ، مرفوض/معاد. */
const STAGES: Array<[ExecutorStage, string]> = [
  ['mine', 'في خطوتي'],
  ['approvers', 'عند المعتمدين'],
  ['waiting', 'بانتظار التنفيذ'],
  ['done', 'منفَّذ'],
  ['closed', 'مرفوض / معاد'],
];
/** من ينتظره الطلب الآن: معتمدو الخطوة الجارية الذين لم يقرروا. */
function waitingOn(r: ApprovalRequest): string {
  const step = r.steps.find((s) => s.status === 'active');
  return (step?.approvers ?? []).filter((a) => !a.decision).map((a) => a.user.full_name).join(' أو ');
}

function RequestRow({ r, disabled = false, showWaiting = true }: { r: ApprovalRequest; disabled?: boolean; showWaiting?: boolean }) {
  const body = <RowBody r={r} showWaiting={showWaiting} />;
  // طلب أُلغي وكان بانتظاري: يبقى ظاهرًا للعلم، ولا يُفتح.
  if (disabled) {
    return (
      <div
        aria-disabled="true"
        title="أُلغي هذا الطلب — لا يمكن اعتماده"
        data-testid="cancelled-request-row"
        className="flex cursor-not-allowed select-none items-center gap-3 border-b border-gray-100 bg-gray-50/70 px-4 py-3 text-sm text-gray-400 opacity-70 last:border-0"
      >
        {body}
      </div>
    );
  }
  return (
    <Link
      to={`/approvals/${r.id}`}
      className="flex items-center gap-3 border-b border-gray-100 px-4 py-3 text-sm last:border-0 hover:bg-gray-50"
    >
      {body}
    </Link>
  );
}

function RowBody({ r, showWaiting = true }: { r: ApprovalRequest; showWaiting?: boolean }) {
  return (
    <>
      <span dir="ltr" className="w-48 shrink-0 font-mono text-xs text-gray-600">
        {r.correspondence.reference_number}
      </span>
      <span className="min-w-0 flex-1 text-gray-800">
        {r.signable && (
          <span className="me-2 inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700">
            <PenLine className="h-3 w-3" />
            {r.workflow_name}
          </span>
        )}
        {r.title ? <span className="font-medium">{r.title.replace(`${r.workflow_name}: `, '')} — </span> : null}
        مقدّم الطلب: {r.requested_by.full_name}
      </span>
      <span className="text-xs text-gray-500">
        الخطوة {r.current_step_order}/{r.steps.length}
        {showWaiting && r.status === 'pending' && waitingOn(r) && <span className="block text-gray-600" data-testid="waiting-on">عند: {waitingOn(r)}</span>}
      </span>
      {r.my_slot?.delegated && <span className="text-xs text-purple-700">بالتفويض</span>}
      {r.my_early_step != null && (
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800" data-testid="awaiting-manager-chip">
          بانتظار المدير المباشر
        </span>
      )}
      {r.reopen_state === 'pending' && (
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800" data-testid="reopen-chip">
          طلب إعادة فتح
        </span>
      )}
      {r.status === 'pending' &&
        r.steps.some((s) => s.status === 'active' && s.approvers.some((a) => a.deferred_at && !a.decision)) && (
          <span className="rounded-full bg-sky-50 px-2 py-0.5 text-xs text-sky-700">مؤجَّل</span>
        )}
      <StatusBadge status={r.status} request={r} />
      <span className="w-36 text-end text-xs text-gray-500">{formatDate(r.created_at)}</span>
    </>
  );
}

/** «وصلتني»: قراري في الطلب — بانتظاره، اعتمدته (وقّعته)، رفضته أو أعدته. */
type MineFilter = 'all' | 'waiting' | 'approved' | 'closed';
const MINE_FILTERS: Array<[MineFilter, string]> = [
  ['all', 'الكل'],
  ['waiting', 'بانتظار قراري'],
  ['approved', 'اعتمدتها'],
  ['closed', 'رفضتها / أعدتها'],
];

function mineStage(r: ApprovalRequest, me: string | undefined): MineFilter | null {
  if ((r.status === 'pending' && (r.my_slot || r.my_early_step != null)) || r.can_decide_reopen) return 'waiting';
  for (const s of r.steps) {
    for (const a of s.approvers) {
      if (a.decision && (a.user.id === me || a.decision.approver.id === me)) {
        return a.decision.decision === 'approved' ? 'approved' : 'closed';
      }
    }
  }
  return null;
}

/** بحث عربي متسامح: بلا تشكيل/تطويل، والألف والياء والتاء المربوطة موحّدة. */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

function localDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA');
}

function countBy(rows: ApprovalRequest[], key: (r: ApprovalRequest) => [string, string] | null) {
  const m = new Map<string, { label: string; count: number }>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    const cur = m.get(k[0]);
    m.set(k[0], { label: k[1], count: (cur?.count ?? 0) + 1 });
  }
  return [...m.entries()].sort((a, b) => b[1].count - a[1].count);
}

function RequestList({ box }: { box: Exclude<Box, 'executor'> }) {
  const { user } = useAuth();
  const me = user?.id != null ? String(user.id) : undefined;
  const { data: all, isLoading, error } = useQuery({
    queryKey: ['approvals', box],
    queryFn: () => approvalsApi.list(box),
    refetchInterval: 60_000,
  });
  // «طلباتي» و«وصلتني»: تصفية الطلبات التي لها منفّذ — بانتظار التنفيذ / منفَّذ.
  const [stage, setStage] = useState<ListStage | 'all'>('all');
  const [mine, setMine] = useState<MineFilter>('all');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [requester, setRequester] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const rows = all ?? [];
  const stageCounts: Partial<Record<ListStage, number>> = {};
  if (box !== 'pending_mine') {
    for (const r of rows) {
      const st = listStage(r);
      if (st) stageCounts[st] = (stageCounts[st] ?? 0) + 1;
    }
  }
  const showStages = Object.keys(stageCounts).length > 1 || stage !== 'all';
  const mineCounts: Record<MineFilter, number> = { all: rows.length, waiting: 0, approved: 0, closed: 0 };
  if (box === 'received') {
    for (const r of rows) {
      const st = mineStage(r, me);
      if (st) mineCounts[st] += 1;
    }
  }
  const types = countBy(rows, (r) => (r.workflow_id && r.workflow_name ? [r.workflow_id, r.workflow_name] : null));
  const requesters = box === 'requested_by_me' ? [] : countBy(rows, (r) => [r.requested_by.id, r.requested_by.full_name]);
  const needle = norm(q.trim());
  const filtersOn = Boolean(needle || type || requester || from || to);
  const data = rows.filter((r) => {
    if (stage !== 'all' && listStage(r) !== stage) return false;
    if (box === 'received' && mine !== 'all' && mineStage(r, me) !== mine) return false;
    if (type && r.workflow_id !== type) return false;
    if (requester && r.requested_by.id !== requester) return false;
    if (from && localDay(r.created_at) < from) return false;
    if (to && localDay(r.created_at) > to) return false;
    if (needle) {
      const hay = norm([r.title, r.workflow_name, r.correspondence.reference_number, r.requested_by.full_name].filter(Boolean).join(' '));
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
  const narrowed = filtersOn || stage !== 'all' || (box === 'received' && mine !== 'all');
  const clear = () => {
    setQ('');
    setType('');
    setRequester('');
    setFrom('');
    setTo('');
  };
  const { data: cancelled } = useQuery({
    queryKey: ['approvals', 'cancelled_mine'],
    queryFn: () => approvalsApi.list('cancelled_mine'),
    enabled: box === 'pending_mine',
  });
  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (error) return <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>;
  const greyed = box === 'pending_mine' ? cancelled ?? [] : [];
  return (
    <div className="space-y-3">
      {box === 'received' && rows.length > 0 && (
        <div role="group" aria-label="قراري" className="flex flex-wrap gap-1.5" data-testid="mine-filter">
          {MINE_FILTERS.map(([k, label]) =>
            k !== 'all' && mineCounts[k] === 0 && mine !== k ? null : (
              <Chip key={k} active={mine === k} onClick={() => setMine(k)}>
                {label} ({mineCounts[k]})
              </Chip>
            ),
          )}
        </div>
      )}
      {showStages && (
        <div role="group" aria-label="مرحلة الطلب" className="flex flex-wrap gap-1.5" data-testid="stage-filter-list">
          <Chip active={stage === 'all'} onClick={() => setStage('all')}>
            كل المراحل ({rows.length})
          </Chip>
          {LIST_STAGES.map(([k, label]) =>
            !stageCounts[k] && stage !== k ? null : (
              <Chip key={k} active={stage === k} onClick={() => setStage(k)}>
                {label} ({stageCounts[k] ?? 0})
              </Chip>
            ),
          )}
        </div>
      )}
      {(rows.length > 1 || filtersOn) && (
        <Card className="flex flex-wrap items-end gap-3 p-3" data-testid="list-filters">
          <div className="min-w-[12rem] flex-1">
            <Label htmlFor={`lf-q-${box}`}>بحث بالعنوان أو الرقم</Label>
            <Input id={`lf-q-${box}`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="بنزين، FAS-QSM…" />
          </div>
          {types.length > 0 && (
            <div>
              <Label htmlFor={`lf-type-${box}`}>نوع الطلب</Label>
              <select
                id={`lf-type-${box}`}
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="h-10 w-56 rounded-lg border border-gray-300 bg-white px-2 text-sm"
              >
                <option value="">الكل</option>
                {types.map(([id, t]) => (
                  <option key={id} value={id}>
                    {t.label} ({t.count})
                  </option>
                ))}
              </select>
            </div>
          )}
          {requesters.length > 1 && (
            <div>
              <Label htmlFor={`lf-req-${box}`}>مقدّم الطلب</Label>
              <select
                id={`lf-req-${box}`}
                value={requester}
                onChange={(e) => setRequester(e.target.value)}
                className="h-10 w-56 rounded-lg border border-gray-300 bg-white px-2 text-sm"
              >
                <option value="">الكل</option>
                {requesters.map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.label} ({p.count})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <Label htmlFor={`lf-from-${box}`}>من تاريخ</Label>
            <Input id={`lf-from-${box}`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label htmlFor={`lf-to-${box}`}>إلى تاريخ</Label>
            <Input id={`lf-to-${box}`} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          {filtersOn && (
            <Button size="sm" variant="ghost" onClick={clear}>
              مسح الفلاتر
            </Button>
          )}
        </Card>
      )}
      {narrowed && rows.length > 0 && (
        <p className="text-xs text-gray-500" data-testid="list-count">
          {data.length} من {rows.length} طلب
        </p>
      )}
      {!data.length ? (
        <EmptyState icon={CheckCheck} title={narrowed ? 'لا طلبات بهذه الفلاتر' : EMPTY_TITLES[box]} />
      ) : (
        <Card className="overflow-hidden">
          {data.map((r) => (
            <RequestRow key={r.id} r={r} disabled={r.status === 'cancelled'} showWaiting={box !== 'pending_mine'} />
          ))}
        </Card>
      )}
      {greyed.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-gray-500">طلبات أُلغيت (آخر 30 يومًا) — للعلم فقط، لا يمكن اعتمادها:</p>
          <Card className="overflow-hidden">
            {greyed.map((r) => (
              <RequestRow key={r.id} r={r} disabled />
            ))}
          </Card>
        </div>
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
      className={cn(
        'rounded-full px-3 py-1 text-xs font-medium',
        active ? 'bg-primary-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200',
      )}
    >
      {children}
    </button>
  );
}

/**
 * «طلبات للتنفيذ» (المحاسب): كل طلبات النوع من تقديمها — فلتر بالمرحلة (بأعدادها)
 * ومقدّم الطلب والتاريخ والبحث، وتحديد عدة طلبات معتمدة وتعليمها «تم التنفيذ» مرة واحدة.
 */
function ExecutorList() {
  const queryClient = useQueryClient();
  const { data: summary } = useQuery({ queryKey: ['approvals', 'executor-summary'], queryFn: approvalsApi.executorSummary });
  const [stage, setStage] = useState<ExecutorStage | 'all' | null>(null);
  const [requester, setRequester] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkNote, setBulkNote] = useState('');
  const [bulkResult, setBulkResult] = useState<string | null>(null);
  const activeStage = stage ?? (summary && summary.counts.waiting > 0 ? 'waiting' : 'all');
  const filters: ExecutorFilters = { stage: activeStage === 'all' ? '' : activeStage, requester, from, to, q: query };
  const { data, isLoading, error } = useQuery({
    queryKey: ['approvals', 'executor', filters],
    queryFn: () => approvalsApi.executorList(filters),
    enabled: summary !== undefined,
  });
  const bulk = useMutation({
    mutationFn: () => approvalsApi.executeBulk([...selected], bulkNote),
    onSuccess: (r) => {
      setBulkResult(`عُلّم ${r.done.length} طلبًا «منفَّذ»${r.failed.length ? ` — تعذّر ${r.failed.length} (ليست بانتظار تنفيذك)` : ''}.`);
      setSelected(new Set());
      setBulkNote('');
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (err) => setBulkResult(toUserMessage(err, 'تعذر الحفظ')),
  });
  const rows = data?.results ?? [];
  const selectable = rows.filter((r) => r.can_execute);
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const clear = () => {
    setRequester('');
    setFrom('');
    setTo('');
    setQ('');
    setQuery('');
  };
  const filtered = Boolean(requester || from || to || query);

  return (
    <div className="space-y-3" data-testid="executor-list">
      <div role="group" aria-label="المرحلة" className="flex flex-wrap gap-1.5" data-testid="stage-filter">
        {([['all', 'الكل'] as const, ...STAGES]).map(([k, label]) => {
          const n = k === 'all' ? summary?.total ?? 0 : summary?.counts[k] ?? 0;
          if (k !== 'all' && n === 0) return null;
          return (
            <Chip
              key={k}
              active={activeStage === k}
              onClick={() => {
                setStage(k);
                setSelected(new Set());
              }}
            >
              {label} ({n})
            </Chip>
          );
        })}
      </div>
      <Card className="flex flex-wrap items-end gap-3 p-3" data-testid="executor-filters">
        <div className="min-w-[12rem] flex-1">
          <Label htmlFor="ex-q">بحث بالعنوان أو الرقم</Label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(q.trim());
            }}
          >
            <Input id="ex-q" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => setQuery(q.trim())} placeholder="بنزين، FAS-QSM…" />
          </form>
        </div>
        <div>
          <Label htmlFor="ex-requester">مقدّم الطلب</Label>
          <select
            id="ex-requester"
            value={requester}
            onChange={(e) => setRequester(e.target.value)}
            className="h-10 w-56 rounded-lg border border-gray-300 bg-white px-2 text-sm"
          >
            <option value="">الكل</option>
            {(summary?.requesters ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name} ({p.count})
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="ex-from">من تاريخ</Label>
          <Input id="ex-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="ex-to">إلى تاريخ</Label>
          <Input id="ex-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {filtered && (
          <Button size="sm" variant="ghost" onClick={clear}>
            مسح الفلاتر
          </Button>
        )}
      </Card>

      {selected.size > 0 && (
        <Card className="flex flex-wrap items-center gap-2 border-teal-200 bg-teal-50/60 p-3 text-sm" data-testid="bulk-execute">
          <span className="font-medium text-teal-900">تحديد {selected.size} طلب</span>
          <Input
            value={bulkNote}
            onChange={(e) => setBulkNote(e.target.value)}
            placeholder="ملاحظة (اختياري) — مثل: نُفّذت سابقًا"
            className="min-w-[14rem] flex-1"
          />
          <Button size="sm" loading={bulk.isPending} onClick={() => bulk.mutate()}>
            <CheckCheck className="h-4 w-4" />
            تم التنفيذ للمحدد
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            إلغاء التحديد
          </Button>
        </Card>
      )}
      {bulkResult && (
        <p className="text-sm text-teal-800" data-testid="bulk-result">
          {bulkResult}
        </p>
      )}

      {isLoading || !summary ? (
        <div className="flex justify-center py-16">
          <Spinner size="lg" />
        </div>
      ) : error ? (
        <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>
      ) : !rows.length ? (
        <EmptyState icon={CheckCheck} title={filtered || activeStage !== 'all' ? 'لا طلبات بهذه الفلاتر' : 'لا طلبات'} />
      ) : (
        <>
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span>
              {data!.count} طلب{data!.truncated ? ' — يُعرض أحدث 200، ضيّق الفلاتر لرؤية الباقي' : ''}
            </span>
            {selectable.length > 1 && (
              <button
                type="button"
                className="text-primary-700 hover:underline"
                onClick={() => setSelected(new Set(selected.size === selectable.length ? [] : selectable.map((r) => r.id)))}
              >
                {selected.size === selectable.length ? 'إلغاء تحديد الكل' : `تحديد كل المعتمد (${selectable.length})`}
              </button>
            )}
          </div>
          <Card className="overflow-hidden">
            {rows.map((r) => (
              <div key={r.id} className="flex items-center border-b border-gray-100 last:border-0">
                <span className="flex w-10 shrink-0 justify-center">
                  {r.can_execute && (
                    <input
                      type="checkbox"
                      aria-label="تحديد"
                      checked={selected.has(r.id)}
                      onChange={() => toggle(r.id)}
                      className="h-4 w-4 accent-teal-700"
                    />
                  )}
                </span>
                <Link to={`/approvals/${r.id}`} className="flex min-w-0 flex-1 items-center gap-3 py-3 pe-4 text-sm hover:bg-gray-50">
                  <RowBody r={r} />
                </Link>
              </div>
            ))}
          </Card>
        </>
      )}
    </div>
  );
}

function Delegations() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['approvals', 'delegations'], queryFn: approvalsApi.delegations });
  const [delegate, setDelegate] = useState<string[]>([]);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['approvals', 'delegations'] });
  const create = useMutation({
    mutationFn: () =>
      approvalsApi.createDelegation({
        delegate_id: delegate[0],
        starts_at: new Date(startsAt || Date.now()).toISOString(),
        ends_at: new Date(endsAt).toISOString(),
      }),
    onSuccess: () => {
      setDelegate([]);
      setEndsAt('');
      setError(null);
      void refresh();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر إنشاء التفويض')),
  });
  const revoke = useMutation({ mutationFn: approvalsApi.revokeDelegation, onSuccess: refresh });
  const now = Date.now();
  const live = (d: { revoked_at: string | null; starts_at: string; ends_at: string }) =>
    !d.revoked_at && new Date(d.starts_at).getTime() <= now && new Date(d.ends_at).getTime() > now;

  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-semibold text-gray-900">تفويض مؤقت لصلاحية الاعتماد</h3>
        <p className="text-xs text-gray-500">
          يستطيع المفوَّض اتخاذ القرار نيابة عنك فقط في الطلبات التي هو أصلًا من مستلمي مراسلتها — التفويض لا يمنح أي
          اطلاع على المحتوى. الحد الأقصى 90 يومًا، ويُسجّل كل قرار بالتفويض مع هوية المفوَّض.
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <RecipientPicker
            id="delegate"
            label="المفوَّض"
            value={delegate}
            onChange={(ids) => setDelegate(ids.slice(-1))}
          />
          <div>
            <Label htmlFor="d-start">من (اختياري — الآن)</Label>
            <Input id="d-start" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="d-end">إلى</Label>
            <Input id="d-end" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
          </div>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end">
          <Button size="sm" disabled={!delegate.length || !endsAt} loading={create.isPending} onClick={() => create.mutate()}>
            إنشاء التفويض
          </Button>
        </div>
      </Card>
      {(['given', 'received'] as const).map((side) => (
        <Card key={side} className="p-5">
          <h3 className="mb-2 text-sm font-semibold text-gray-900">{side === 'given' ? 'تفويضات منحتُها' : 'تفويضات ممنوحة لي'}</h3>
          {(data?.[side] ?? []).length === 0 ? (
            <p className="text-sm text-gray-400">لا شيء</p>
          ) : (
            <ul className="space-y-2">
              {data![side].map((d) => (
                <li key={d.id} className="flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-sm">
                  <span>
                    {side === 'given' ? d.delegate.full_name : d.delegator.full_name} — {formatDate(d.starts_at)} ←{' '}
                    {formatDate(d.ends_at)}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={cn('text-xs', live(d) ? 'text-emerald-700' : 'text-gray-400')}>
                      {d.revoked_at ? 'ملغى' : live(d) ? 'سارٍ' : 'غير سارٍ'}
                    </span>
                    {side === 'given' && !d.revoked_at && (
                      <Button variant="ghost" size="sm" onClick={() => revoke.mutate(d.id)}>
                        إلغاء
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  );
}

/** «مسار الاعتماد»: من سيعتمد الطلب بالاسم وبالترتيب، قبل رفعه — ومن ينفّذه ومن يصله للعلم. */
function ChainBox({ type }: { type: WorkflowTemplate }) {
  if (type.chain_error) {
    return (
      <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" data-testid="chain-error">
        {type.chain_error}
      </p>
    );
  }
  const chain = type.chain ?? [];
  return (
    <div className="space-y-2 rounded-lg border border-indigo-100 bg-indigo-50/50 p-3 text-sm" data-testid="chain-box">
      <p className="font-medium text-gray-800">مسار الاعتماد — يوقّع كلٌّ على الملف بهذا الترتيب</p>
      <ol className="space-y-1">
        {chain.map((step) => (
          <li key={step.step_order} className="flex flex-wrap items-baseline gap-x-2" data-testid="chain-step">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs text-white">
              {step.step_order}
            </span>
            <span className="text-gray-900">{step.people.map((p) => p.full_name).join(step.type === 'all' ? ' و' : ' أو ')}</span>
            {step.people.length > 1 && (
              <span className="text-xs text-gray-500">{step.type === 'all' ? '(يوقّعون جميعًا)' : '(يكفي أحدهم)'}</span>
            )}
          </li>
        ))}
      </ol>
      {type.executor && <p className="text-xs text-gray-600">ينفّذه بعد الاعتماد: {type.executor.full_name}</p>}
      {(type.observers ?? []).length > 0 && (
        <p className="text-xs text-gray-600" data-testid="chain-observers">
          للعلم تلقائيًا: {(type.observers ?? []).map((p) => p.full_name).join('، ')}
        </p>
      )}
    </div>
  );
}

interface NewFile {
  key: number;
  file: File;
  kind: FileKind;
  title: string;
}

let fileKey = 0;

/** في لوحة التوقيع: صفحة ومكان توقيعي على ملف «للتوقيع» إضافي. */
function FileSignPicker({
  file,
  index,
  box,
  value,
  onChange,
}: {
  file: RequestFile;
  index: number;
  box: { w: number; h: number } | null;
  value: { page: string; at: Placement | null };
  onChange: (v: { page: string; at: Placement | null }) => void;
}) {
  const id = `sign-page-${file.id}`;
  return (
    <div className="space-y-2 rounded-lg border border-indigo-100 bg-indigo-50/30 p-2" data-testid="sign-file">
      <p className="text-sm font-medium text-gray-800" dir="auto">
        الملف {index}: {file.source_file.name}
      </p>
      <div className="md:w-1/2">
        <Label htmlFor={id}>الصفحة التي توقّع عليها في هذا الملف</Label>
        <select
          id={id}
          value={value.page}
          onChange={(e) => onChange({ page: e.target.value, at: null })}
          className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
          data-testid="sign-file-page"
        >
          <option value="">اختر الصفحة…</option>
          {Array.from({ length: file.page_count || 1 }, (_, i) => String(i + 1)).map((n) => (
            <option key={n} value={n}>
              صفحة {n} من {file.page_count || 1}
              {file.page_signatures[n] ? ` — عليها ${file.page_signatures[n]} توقيع` : ''}
            </option>
          ))}
        </select>
      </div>
      {value.page && box && (
        <SignPlacer
          fileId={(file.signed_file ?? file.source_file).id}
          page={Number(value.page)}
          box={box}
          taken={file.signature_boxes}
          value={value.at}
          onChange={(at) => onChange({ ...value, at })}
        />
      )}
    </div>
  );
}

/** «طلب جديد»: نوع ثابت يحدده المسؤول (صرف، إجازة…) + ملف الطلب أو أكثر.
 * أكثر من ملف: «طلب واحد بمرفقاته» (كل ملف للتوقيع أو للاطلاع، وقرار واحد)
 * أو «كل ملف طلب منفصل» (طلب لكل ملف بنفس الضغطة). */
function NewRequest({ onDone, onCancel }: { onDone: (id: string | null) => void; onCancel: () => void }) {
  const { data: types } = useQuery({ queryKey: ['approvals', 'request-types'], queryFn: approvalsApi.requestTypes });
  const [typeId, setTypeId] = useState('');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [items, setItems] = useState<NewFile[]>([]);
  const [split, setSplit] = useState(false);
  const [deliverTo, setDeliverTo] = useState<string[]>([]);
  const [deliverCc, setDeliverCc] = useState<string[]>([]);
  const [watchers, setWatchers] = useState<string[]>([]);
  // «معتمد وموقّع مسبقًا»: من وقّعه (من معتمدي النوع) — يذهب للمنفّذ مباشرة.
  const [presigned, setPresigned] = useState(false);
  const [signer, setSigner] = useState('');
  const [error, setError] = useState<string | null>(null);
  const chosen = types?.find((t) => t.id === typeId);
  const signers = chosen?.presigned_signers ?? [];
  const isPresigned = presigned && signers.length > 0;
  const many = items.length > 1;
  const splitting = many && split;
  const noSignFile = many && !splitting && !isPresigned && !items.some((f) => f.kind === 'sign');
  const setItem = (key: number, patch: Partial<NewFile>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const submit = useMutation({
    mutationFn: () =>
      approvalsApi.fileRequest({
        workflow_id: typeId,
        title,
        note,
        files: items.map((f) => ({ file: f.file, kind: splitting ? 'sign' : f.kind, title: f.title.trim() })),
        split: splitting,
        watchers,
        ...(isPresigned ? { presigned_by: signer } : { deliver_to: deliverTo, deliver_cc: deliverCc }),
      }),
    onSuccess: (r) => onDone('requests' in r ? null : r.id),
    onError: (err) => setError(toUserMessage(err, 'تعذر تقديم الطلب')),
  });
  return (
    <Card className="space-y-3 p-5" data-testid="new-request">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
        <FilePlus2 className="h-4 w-4" />
        طلب جديد
      </h3>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <Label htmlFor="req-type">نوع الطلب</Label>
          <select id="req-type" value={typeId} onChange={(e) => setTypeId(e.target.value)} className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm">
            <option value="">اختر…</option>
            {(types ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="req-title">عنوان الطلب</Label>
          <Input id="req-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثال: صرف مستلزمات مكتبية" />
        </div>
      </div>
      {chosen && signers.length > 0 && (
        <fieldset className="space-y-2 rounded-lg border border-gray-200 p-3 text-sm" data-testid="presigned-field">
          <legend className="px-1 font-medium text-gray-800">حالة الطلب</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="req-presigned" checked={!presigned} onChange={() => setPresigned(false)} />
            يحتاج اعتماد — يمر على {chosen.steps.length} خطوة ويوقّع كل معتمد على الملف
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="req-presigned" checked={presigned} onChange={() => setPresigned(true)} data-testid="presigned-yes" />
            معتمد وموقّع مسبقًا — يذهب إلى {chosen.executor?.full_name ?? 'المنفّذ'} للتنفيذ مباشرة
          </label>
          {presigned && (
            <div className="space-y-1 ps-6">
              <Label htmlFor="req-signer">من وقّعه؟</Label>
              <select
                id="req-signer"
                value={signer}
                onChange={(e) => setSigner(e.target.value)}
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm md:w-80"
              >
                <option value="">اختر…</option>
                {signers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-amber-700">
                يصله إشعار بأن الطلب رُفع على أنه موقّع منه، ويستطيع أن يرد «لم أوقّعه» فيتوقف الطلب. ارفع الملف وعليه التوقيع
                ظاهرًا ليراجعه المنفّذ.
              </p>
            </div>
          )}
        </fieldset>
      )}
      {chosen && !isPresigned && <ChainBox type={chosen} />}
      <FileDrop accept="application/pdf,image/png,image/jpeg" onFiles={(picked) => setItems((xs) => [...xs, ...picked.map((file) => ({ key: ++fileKey, file, kind: 'sign' as FileKind, title: '' }))].slice(0, 10))} testId="req-drop">
        <Label htmlFor="req-file">ملفات الطلب (PDF أو صور — ملف أو أكثر، حتى 25 م.ب معًا)</Label>
        <input
          id="req-file"
          type="file"
          multiple
          accept="application/pdf,image/png,image/jpeg"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = '';
            setItems((xs) => [...xs, ...picked.map((file) => ({ key: ++fileKey, file, kind: 'sign' as FileKind, title: '' }))].slice(0, 10));
          }}
          className="block w-full text-sm text-gray-700 file:me-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-primary-700"
        />
      </FileDrop>
      {many && (
        <fieldset className="space-y-1.5 rounded-lg border border-gray-200 p-3 text-sm" data-testid="files-mode">
          <legend className="px-1 font-medium text-gray-800">{items.length} ملفات — كيف تُقدَّم؟</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="req-files-mode" checked={!split} onChange={() => setSplit(false)} />
            طلب واحد بمرفقاته — قرار واحد على الكل، وتحدد كل ملف للتوقيع أو للاطلاع
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="req-files-mode" checked={split} onChange={() => setSplit(true)} data-testid="files-split" />
            كل ملف طلب منفصل — طلب لكل ملف بنفس الضغطة، وكل طلب يأخذ قراره وحده
          </label>
        </fieldset>
      )}
      {items.length > 0 && (
        <ul className="space-y-1.5" data-testid="new-files">
          {items.map((f, i) => (
            <li key={f.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
              <Paperclip className="h-4 w-4 shrink-0 text-gray-500" />
              <span className="min-w-0 flex-1 truncate text-gray-800" dir="auto">
                {f.file.name}
              </span>
              {many && !splitting && !isPresigned && (
                <select
                  aria-label={`نوع الملف ${i + 1}`}
                  value={f.kind}
                  onChange={(e) => setItem(f.key, { kind: e.target.value as FileKind })}
                  className="h-8 rounded-md border border-gray-300 bg-white px-2 text-xs"
                  data-testid="file-kind"
                >
                  <option value="sign">للتوقيع</option>
                  <option value="view">للاطلاع فقط</option>
                </select>
              )}
              {splitting && (
                <Input
                  aria-label={`عنوان الطلب ${i + 1}`}
                  value={f.title}
                  onChange={(e) => setItem(f.key, { title: e.target.value })}
                  placeholder={title || 'عنوان هذا الطلب'}
                  className="h-8 w-full text-xs md:w-64"
                  data-testid="file-title"
                />
              )}
              <button
                type="button"
                aria-label={`إزالة ${f.file.name}`}
                onClick={() => setItems((xs) => xs.filter((x) => x.key !== f.key))}
                className="rounded p-1 text-gray-400 hover:bg-gray-200 hover:text-red-600"
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {noSignFile && <p className="text-xs text-red-600">حدّد ملفًا واحدًا على الأقل «للتوقيع».</p>}
      <div className="space-y-2 rounded-lg border border-dashed border-gray-300 p-3" data-testid="watchers-field">
        <p className="text-sm font-medium text-gray-800">نسخة للعلم (اختياري)</p>
        <p className="text-xs text-gray-500">
          يصلهم الطلب من الآن ويتابعون أين وصل، ويُبلَّغون بالنتيجة. لا يعتمدون ولا يرفضون.
        </p>
        <RecipientPicker id="req-watchers" label="نسخة" value={watchers} onChange={setWatchers} />
      </div>
      {!isPresigned && (
      <div className="space-y-2 rounded-lg border border-dashed border-gray-300 p-3" data-testid="deliver-after">
        <p className="text-sm font-medium text-gray-800">يُرسل بعد الاعتماد إلى (اختياري)</p>
        <p className="text-xs text-gray-500">
          لخطاب موجّه لأشخاص: بعد اعتماده يصلهم الملف الموقّع مباشرة باسم آخر معتمد (مثل المدير التنفيذي)، وأنت نسخة.
          لا يرونه قبل الاعتماد، ولا يُرسل إن رُفض.
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <RecipientPicker id="deliver-to" label="إلى" value={deliverTo} onChange={setDeliverTo} />
          <RecipientPicker id="deliver-cc" label="نسخة" value={deliverCc} onChange={setDeliverCc} />
        </div>
      </div>
      )}
      <div>
        <Label htmlFor="req-note">ملاحظة (اختياري)</Label>
        <textarea id="req-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="w-full rounded-lg border border-gray-300 p-2 text-sm" />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>
          إلغاء
        </Button>
        <Button
          size="sm"
          disabled={!typeId || !title.trim() || !items.length || noSignFile || (isPresigned && !signer) || Boolean(chosen?.chain_error)}
          loading={submit.isPending}
          onClick={() => submit.mutate()}
        >
          {splitting ? `تقديم ${items.length} طلبات` : isPresigned ? 'رفع للتنفيذ' : 'تقديم الطلب'}
        </Button>
      </div>
    </Card>
  );
}

/** «للتدقيق»: الطلبات المنفَّذة التي وصلتني لأدققها — بانتظار التدقيق، عليها ملاحظة (عند المنفّذ)، مدقَّقة. */
function AuditorList() {
  const [stage, setStage] = useState<AuditStage>('waiting');
  const { data, isLoading, error } = useQuery({
    queryKey: ['approvals', 'auditor', stage],
    queryFn: () => approvalsApi.auditList(stage),
    refetchInterval: 60_000,
  });
  const { data: summary } = useQuery({ queryKey: ['approvals', 'audit-summary'], queryFn: approvalsApi.auditSummary });
  const stages: Array<[AuditStage, string]> = [
    ['waiting', 'لم يدقق'],
    ['flagged', 'عليها ملاحظة'],
    ['passed', 'مدقَّقة'],
  ];
  return (
    <div className="space-y-3">
      <div role="group" aria-label="مرحلة التدقيق" className="flex flex-wrap gap-1.5" data-testid="audit-filter">
        {stages.map(([k, label]) => (
          <Chip key={k} active={stage === k} onClick={() => setStage(k)}>
            {label}
            {summary ? ` (${summary.counts[k]})` : ''}
          </Chip>
        ))}
      </div>
      {isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner size="lg" />
        </div>
      ) : error ? (
        <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>
      ) : !data?.length ? (
        <EmptyState icon={CheckCheck} title={stage === 'waiting' ? 'لا طلبات بانتظار تدقيقك' : 'لا طلبات هنا'} />
      ) : (
        <Card className="overflow-hidden" data-testid="audit-list">
          {data.map((r) => (
            <RequestRow key={r.id} r={r} showWaiting={false} />
          ))}
        </Card>
      )}
    </div>
  );
}

export function Approvals() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('pending_mine');
  // «طلب جديد» من الرئيسية: /approvals?new=1
  const [creating, setCreating] = useState(() => new URLSearchParams(window.location.search).get('new') === '1');
  const { data: types } = useQuery({ queryKey: ['approvals', 'request-types'], queryFn: approvalsApi.requestTypes });
  // تبويب المنفّذ (مثل المحاسب): كل طلبات النوع من تقديمها، والعدد = ما ينتظر تنفيذه.
  const { data: executorSummary } = useQuery({ queryKey: ['approvals', 'executor-summary'], queryFn: approvalsApi.executorSummary });
  const toExecute = executorSummary?.counts.waiting ?? 0;
  // «للتدقيق»: لمدقق نوع، أو لمن وصله طلب ليدققه.
  const { data: auditSummary } = useQuery({ queryKey: ['approvals', 'audit-summary'], queryFn: approvalsApi.auditSummary });
  const toAudit = auditSummary?.counts.waiting ?? 0;
  const { data: auditMeta } = useBranchAuditMeta();
  const { data: taskMeta } = useTaskOrderMeta();
  const tabs: Array<[Tab, string]> = [
    ['pending_mine', 'بانتظار قراري'],
    ...((executorSummary?.total ?? 0) > 0
      ? ([['executor', `طلبات للتنفيذ${toExecute ? ` (${toExecute})` : ''}`]] as Array<[Tab, string]>)
      : []),
    ...(auditSummary?.is_auditor || (auditSummary?.total ?? 0) > 0
      ? ([['auditor', `للتدقيق${toAudit ? ` (${toAudit})` : ''}`]] as Array<[Tab, string]>)
      : []),
    ['received', 'وصلتني'],
    ['watching', 'للعلم'],
    ['requested_by_me', 'طلباتي'],
    ['delegations', 'التفويضات'],
  ];
  return (
    <>
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900">الموافقات</h2>
          <Link to="/verify-signature" className="me-auto ms-3 text-sm text-primary-700 hover:underline">
            التحقق من توقيع
          </Link>
          {auditMeta && (auditMeta.can_file || auditMeta.is_executive || auditMeta.has_any || auditMeta.can_report) && (
            <Link to="/branch-audits" className="text-sm text-primary-700 hover:underline" data-testid="ba-link">
              طلبات التدقيق
            </Link>
          )}
          {taskMeta?.has_any && (
            <Link to="/task-orders" className="text-sm text-primary-700 hover:underline" data-testid="to-link">
              تكليفات المهام{taskMeta.waiting ? ` (${taskMeta.waiting})` : ''}
            </Link>
          )}
          {(types?.length ?? 0) > 0 && !creating && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <FilePlus2 className="h-4 w-4" />
              طلب جديد
            </Button>
          )}
        </div>
        {creating && (
          <NewRequest
            onCancel={() => setCreating(false)}
            onDone={(id) => {
              // «كل ملف طلب منفصل»: الطلبات كلها في «طلباتي».
              if (id) navigate(`/approvals/${id}`);
              else {
                setCreating(false);
                setTab('requested_by_me');
              }
            }}
          />
        )}
        <div className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-gray-200 [scrollbar-width:none]">
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                'shrink-0 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium',
                tab === key ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-800',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'delegations' ? (
          <Delegations />
        ) : tab === 'executor' ? (
          <ExecutorList />
        ) : tab === 'auditor' ? (
          <AuditorList />
        ) : (
          <RequestList key={tab} box={tab} />
        )}
      </div>
    </>
  );
}

function ApprovalDetail({ id }: { id: string }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: request, isLoading, error } = useQuery({
    queryKey: ['approvals', 'detail', id],
    queryFn: () => approvalsApi.get(id),
  });
  const { data: detail } = useQuery({
    queryKey: ['correspondence', request?.correspondence.id],
    queryFn: () => correspondenceApi.get(request!.correspondence.id),
    enabled: Boolean(request),
  });
  const [ordering, setOrdering] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Decision | 'deferred' | null>(null);
  const [note, setNote] = useState('');
  const [password, setPassword] = useState('');
  const [signPage, setSignPage] = useState('');
  const [placement, setPlacement] = useState<Placement | null>(null);
  // باقي ملفات «للتوقيع»: صفحة ومكان لكل ملف.
  const [filePlaces, setFilePlaces] = useState<Record<string, { page: string; at: Placement | null }>>({});
  const signFiles = (request?.files ?? []).filter((f) => f.kind === 'sign');
  const filesReady = signFiles.every((f) => filePlaces[f.id]?.page);
  const { data: mySignature } = useQuery({
    queryKey: ['my-signature'],
    queryFn: approvalsApi.signature,
    enabled: Boolean(request?.signable && (request.my_slot || request.my_early_step != null)),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['approvals'] });
  const decide = useMutation({
    mutationFn: (decision: Decision | 'deferred') =>
      decision === 'deferred'
        ? approvalsApi.defer(id, note)
        : approvalsApi.decide(
            id,
            decision,
            note,
            decision === 'approved' && request?.signable
              ? {
                  password,
                  page: Number(signPage),
                  ...(placement ? { x: placement.x, y: placement.y } : {}),
                  ...(signFiles.length
                    ? {
                        files: signFiles.map((f): FilePlacement => {
                          const p = filePlaces[f.id];
                          return { id: f.id, page: Number(p?.page), ...(p?.at ? { x: p.at.x, y: p.at.y } : {}) };
                        }),
                      }
                    : {}),
                }
              : undefined,
          ),
    onSuccess: () => {
      setConfirming(null);
      setNote('');
      setPassword('');
      setSignPage('');
      setPlacement(null);
      setFilePlaces({});
      setActionError(null);
      void refresh();
    },
    onError: (err) => {
      setConfirming(null);
      setActionError(toUserMessage(err));
    },
  });
  const cancel = useMutation({ mutationFn: () => approvalsApi.cancel(id), onSuccess: refresh });
  const [removingUser, setRemovingUser] = useState<{ id: string; name: string } | null>(null);
  const removeApprover = useMutation({
    mutationFn: (approverId: string) => approvalsApi.removeApprover(id, approverId),
    onSuccess: () => {
      setRemovingUser(null);
      setActionError(null);
      void refresh();
    },
    onError: (err) => {
      setRemovingUser(null);
      setActionError(toUserMessage(err, 'تعذرت الإزالة'));
    },
  });
  const complete = useMutation({ mutationFn: () => approvalsApi.complete(id), onSuccess: refresh });
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const withdraw = useMutation({
    mutationFn: () => approvalsApi.withdraw(id),
    onSuccess: () => {
      setConfirmWithdraw(false);
      void refresh();
    },
    onError: (err) => setActionError(toUserMessage(err, 'تعذر سحب الاعتماد')),
  });
  const [remindNote, setRemindNote] = useState<string | null>(null);
  const remind = useMutation({
    mutationFn: () => approvalsApi.remind(id),
    onSuccess: (r) => {
      setRemindNote(`أُرسل التذكير إلى ${r.reminded} من المعتمدين.`);
      void refresh();
    },
    onError: (err) => setRemindNote(toUserMessage(err, 'تعذر إرسال التذكير')),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (error || !request) {
    return (
      <Card className="mx-auto mt-10 max-w-md p-8 text-center text-sm text-gray-600">
        {toUserMessage(error, 'لا تملك صلاحية الاطلاع على هذا الطلب')}
      </Card>
    );
  }
  // طلب ملغى: لا يُفتح لأحد (من رابط أو إشعار قديم) — رسالة فقط، ومعها من ألغاه وسببه (الإلغاء بعد الاعتماد).
  if (request.status === 'cancelled') {
    const why = [...request.events].reverse().find((e) => e.kind === 'cancelled');
    return (
      <Card className="mx-auto mt-10 max-w-md space-y-3 p-8 text-center" data-testid="cancelled-request">
        <p className="text-base font-semibold text-gray-900">هذا الطلب ملغى</p>
        <p className="text-sm text-gray-500">أُلغي في {formatDate(request.decided_at)} ولم يعد متاحًا.</p>
        {why && (
          <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-700" data-testid="cancel-reason">
            ألغاه <bdi>{why.actor.full_name}</bdi>
            {why.note && <> — السبب: <bdi>{why.note}</bdi></>}
          </p>
        )}
        <Link to="/approvals" className="inline-block text-sm text-primary-700 hover:underline">
          العودة إلى الموافقات
        </Link>
      </Card>
    );
  }

  const isRequester = request.requested_by.id === String(user?.id);
  const contentReady = Boolean(detail?.content);
  // المدير التنفيذي قبل وصول دوره: اعتماد أو إعادة للمراجعة أو رفض مباشر (بلا تأجيل).
  const early = !request.my_slot && request.my_early_step != null;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Card className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
              <FileSignature className="h-5 w-5 text-gray-500" />
              طلب اعتماد
            </h2>
            <p className="text-sm text-gray-600">
              المراسلة{' '}
              <Link to={`/correspondence/${request.correspondence.id}`} className="font-mono text-primary-700 hover:underline" dir="ltr">
                {request.correspondence.reference_number}
              </Link>{' '}
              — مقدّم الطلب {request.requested_by.full_name} — {formatDate(request.created_at)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TaskOrderButton
              onClick={() => setOrdering(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-2.5 py-1 text-sm text-gray-700 hover:bg-gray-50"
            />
            <StatusBadge status={request.status} request={request} />
          </div>
        </div>

        <ConversationTasks
          sourceId={request.correspondence.id}
          approvalId={request.id}
          ordering={ordering}
          onClose={() => setOrdering(false)}
        />

        <NoteBanner request={request} meId={user ? String(user.id) : undefined} />

        <div className="rounded-lg bg-gray-50 p-4">
          {!detail ? (
            <span className="flex items-center gap-2 text-sm text-gray-500">
              <Spinner size="sm" />
              جارٍ تحميل المحتوى…
            </span>
          ) : detail.content ? (
            <div className="space-y-1">
              <p className="font-medium text-gray-900">{detail.content.subject}</p>
              <p className="line-clamp-6 whitespace-pre-wrap break-words text-sm text-gray-700">{detail.content.body}</p>
            </div>
          ) : (
            <span className="flex items-center gap-2 text-sm text-gray-600">
              <Lock className="h-4 w-4" />
              تعذر عرض محتوى المراسلة.
            </span>
          )}
        </div>

        {request.signable && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3 text-sm" data-testid="request-files">
            <PenLine className="h-4 w-4 text-indigo-700" />
            <span className="font-medium text-indigo-900">{request.workflow_name}</span>
            <span className="text-gray-500">—</span>
            {request.source_file && <FileButton file={request.source_file} label="الملف الأصلي" />}
            {request.signed_file && (
              <FileButton file={request.signed_file} label={`النسخة الموقّعة (${request.signature_count} توقيع)`} primary />
            )}
            {(request.files ?? []).map((f) => (
              <span key={f.id} className="flex flex-wrap items-center gap-1.5 border-s border-indigo-200 ps-2" data-testid="request-extra-file">
                <span className="text-xs text-gray-500">{f.kind === 'sign' ? 'للتوقيع:' : 'للاطلاع:'}</span>
                <FileButton file={f.source_file} label={f.source_file.name} />
                {f.signed_file && <FileButton file={f.signed_file} label={`موقّع (${f.signature_count})`} primary />}
              </span>
            ))}
          </div>
        )}

        {request.presigned_by && <PresignedBox request={request} onDone={() => void refresh()} />}
        <StepsView
          request={request}
          onRemove={isRequester ? (uid, name) => setRemovingUser({ id: uid, name }) : undefined}
          removing={removeApprover.isPending ? removeApprover.variables : null}
        />
        {(request.watchers?.length ?? 0) > 0 && (
          <p className="text-sm text-gray-600" data-testid="watchers-info">
            نسخة للعلم: {request.watchers!.map((u) => u.full_name).join('، ')}
          </p>
        )}
        {(request.deliver_to?.length ?? 0) > 0 && (
          <div className="rounded-lg border border-sky-100 bg-sky-50/60 p-3 text-sm" data-testid="deliver-info">
            {request.delivered_correspondence ? (
              <p className="text-sky-900">
                أُرسل الخطاب المعتمد إلى {request.deliver_to!.map((u) => u.full_name).join('، ')}
                {request.deliver_cc?.length ? ` (نسخة: ${request.deliver_cc.map((u) => u.full_name).join('، ')})` : ''} —{' '}
                <Link to={`/correspondence/${request.delivered_correspondence.id}`} className="font-mono text-primary-700 hover:underline" dir="ltr">
                  {request.delivered_correspondence.reference_number}
                </Link>
              </p>
            ) : (
              <p className="text-sky-900">
                بعد الاعتماد يُرسل إلى: {request.deliver_to!.map((u) => u.full_name).join('، ')}
                {request.deliver_cc?.length ? ` — نسخة: ${request.deliver_cc.map((u) => u.full_name).join('، ')}` : ''}
              </p>
            )}
          </div>
        )}
        {request.executor && (request.status === 'approved' || request.status === 'completed') && (
          <div
            className={cn(
              'flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm',
              request.status === 'completed' ? 'border-teal-200 bg-teal-50/60 text-teal-900' : 'border-violet-200 bg-violet-50/50 text-violet-900',
            )}
            data-testid="execution-info"
          >
            <span>
              {request.status === 'completed'
                ? `نفّذه ${request.executor.full_name} — ${formatDate(request.completed_at)}`
                : request.execution_blocked_at
                  ? `تعذّر على ${request.executor.full_name} تنفيذه — السبب في سجل الطلب. ما زال بانتظار التنفيذ.`
                  : `معتمد — بانتظار التنفيذ من ${request.executor.full_name}`}
            </span>
            {request.execution_file && <FileButton file={request.execution_file} label="إيصال التنفيذ" />}
          </div>
        )}
        {request.can_edit_receipt && <ReceiptEditBox request={request} onDone={() => void refresh()} />}
        {(request.can_request_receipt_correction || request.pending_receipt_correction) && (
          <ReceiptCorrectionRequestBox request={request} onDone={() => void refresh()} />
        )}
        {request.pending_receipt_correction?.can_decide && (
          <ReceiptCorrectionReviewPanel request={request} onDone={() => void refresh()} />
        )}
        {(request.execution_receipts?.length ?? 0) > 0 && <ReceiptHistorySection request={request} />}
        {request.can_execute && <ExecutePanel request={request} onDone={() => void refresh()} />}
        {request.can_audit && <AuditPanel request={request} onDone={() => void refresh()} />}
        {request.can_resend_audit && <ResendAuditPanel request={request} onDone={() => void refresh()} />}
        {request.status === 'completed' && request.audit_state === 'flagged' && !request.can_resend_audit && <AuditNoteCard request={request} />}
        {request.can_reopen_audit && <ReopenAuditBox request={request} onDone={() => void refresh()} />}
        {request.status === 'rejected' && request.reopen_state !== undefined && (
          <ReopenBox request={request} isRequester={isRequester} onDone={() => void refresh()} />
        )}
        {request.can_resubmit && <ResubmitPanel request={request} onDone={() => void refresh()} />}
        {request.can_withdraw && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm" data-testid="withdraw-box">
            <span className="text-gray-700">
              {confirmWithdraw
                ? `سحب اعتمادك${request.signable ? ' وتوقيعك' : ''}؟ يعود الطلب لأوله${request.signable ? ' على الملف الأصلي' : ''} لتعتمده من جديد.`
                : `اعتمدت هذا الطلب ولم يعتمده أحد بعدك — يمكنك سحب اعتمادك${request.signable ? ' (مثلًا لتغيير توقيعك ثم التوقيع من جديد)' : ''}.`}
            </span>
            {confirmWithdraw ? (
              <>
                <Button size="sm" variant="danger" loading={withdraw.isPending} onClick={() => withdraw.mutate()} data-testid="withdraw-confirm">
                  نعم، اسحب اعتمادي
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmWithdraw(false)}>
                  إلغاء
                </Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setConfirmWithdraw(true)} data-testid="withdraw-approval">
                سحب اعتمادي
              </Button>
            )}
          </div>
        )}
        {removingUser && (
          <div className="space-y-2 rounded-lg border border-red-200 bg-red-50/60 p-3 text-sm" data-testid="remove-approver-box">
            <p className="text-gray-800">
              إزالة <strong>{removingUser.name}</strong> من معتمدي الطلب؟ لن يستطيع اعتماده
              {request.signable ? '، ويختفي الطلب من عنده (الوارد والإشعارات) — إلا إن كان قد فتحه من قبل فقد اطّلع عليه.' : '.'}
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="danger" loading={removeApprover.isPending} onClick={() => removeApprover.mutate(removingUser.id)}>
                تأكيد الإزالة
              </Button>
              <Button size="sm" variant="outline" onClick={() => setRemovingUser(null)}>
                تراجع
              </Button>
            </div>
          </div>
        )}

        {(request.my_slot || early) && (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/50 p-4" data-testid={early ? 'early-decision' : undefined}>
            {early && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-amber-900">
                  الطلب بانتظار موافقة المدير المباشر. يمكنك الانتظار حتى يصلك دورك، أو اعتماده أو إعادته لمقدّمه أو رفضه
                  مباشرة الآن — تُتخطى الخطوات السابقة ويُبلَّغ أصحابها، والطلب المُعاد يرجع إليك أنت بعد تعديله.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" loading={remind.isPending} onClick={() => remind.mutate()} data-testid="remind-approvers">
                    <BellRing className="h-4 w-4" />
                    تذكير بالتوقيع
                  </Button>
                  <span className="text-xs text-gray-600" data-testid="remind-note">
                    {remindNote ?? (request.reminded_at ? `آخر تذكير ${formatDate(request.reminded_at)} — مرة كل ساعة` : 'يُرسل إشعارًا لمن لم يوقّع بعد في الخطوة الحالية.')}
                  </span>
                </div>
              </div>
            )}
            <p className="text-sm text-gray-800">
              {early ? '' : request.my_slot?.delegated ? 'تتخذ القرار بالتفويض نيابة عن معتمد آخر.' : 'دورك في اتخاذ القرار.'} يُسجَّل القرار
              باسمك ووقته ونسخة المراسلة التي اطلعت عليها. هذا سجل داخل النظام وليس توقيعًا إلكترونيًا نظاميًا معتمدًا قانونيًا.
            </p>
            {confirming === 'approved' && request.signable ? (
              <div className="space-y-3 rounded-lg border border-indigo-200 bg-white p-3" data-testid="sign-panel">
                <p className="text-sm font-medium text-gray-900">التوقيع على الطلب</p>
                <SignatureManager compact />
                {mySignature?.has_signature && (
                  <>
                    <div className="md:w-1/2">
                      <Label htmlFor="sign-password">كلمة المرور للتأكيد</Label>
                      <Input
                        id="sign-password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </div>
                    <div className="md:w-1/2">
                      <Label htmlFor="sign-page">الصفحة التي توقّع عليها</Label>
                      <select
                        id="sign-page"
                        value={signPage}
                        onChange={(e) => {
                          setSignPage(e.target.value);
                          setPlacement(null);
                        }}
                        className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
                      >
                        <option value="">اختر الصفحة…</option>
                        {Array.from({ length: request.page_count ?? 1 }, (_, i) => String(i + 1)).map((n) => (
                          <option key={n} value={n}>
                            صفحة {n} من {request.page_count}
                            {request.page_signatures[n] ? ` — عليها ${request.page_signatures[n]} توقيع` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {signPage && request.signature_box && (request.signed_file ?? request.source_file) && (
                      <SignPlacer
                        fileId={(request.signed_file ?? request.source_file)!.id}
                        page={Number(signPage)}
                        box={request.signature_box}
                        taken={request.signature_boxes}
                        value={placement}
                        onChange={setPlacement}
                      />
                    )}
                    {signFiles.map((f, i) => (
                      <FileSignPicker
                        key={f.id}
                        file={f}
                        index={i + 2}
                        box={request.signature_box}
                        value={filePlaces[f.id] ?? { page: '', at: null }}
                        onChange={(v) => setFilePlaces((m) => ({ ...m, [f.id]: v }))}
                      />
                    ))}
                    <NoteField value={note} onChange={setNote} />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={!password || !signPage || !filesReady}
                        loading={decide.isPending}
                        onClick={() => decide.mutate('approved')}
                      >
                        <PenLine className="h-4 w-4" />
                        توقيع واعتماد
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                        تراجع
                      </Button>
                    </div>
                  </>
                )}
              </div>
            ) : confirming ? (
              <div className="space-y-2" data-testid="decision-confirm">
                <NoteField
                  value={note}
                  onChange={setNote}
                  label={
                    confirming === 'returned'
                      ? 'ما المطلوب تعديله؟ (يظهر لمقدّم الطلب)'
                      : confirming === 'rejected'
                        ? 'سبب الرفض (اختياري، يظهر لمقدّم الطلب)'
                        : confirming === 'deferred'
                          ? 'سبب التأجيل أو موعد البتّ (اختياري)'
                          : undefined
                  }
                />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">
                    {confirming === 'deferred'
                      ? 'تأجيل: يبقى الطلب عندك لتقرر لاحقًا، ويُبلَّغ مقدّمه.'
                      : `تأكيد «${DECISION_LABELS[confirming]}»${early ? ' مباشرة دون انتظار المدير المباشر' : ''}؟ لا يمكن التراجع عن القرار.`}
                  </span>
                  <Button size="sm" loading={decide.isPending} onClick={() => decide.mutate(confirming)}>
                    تأكيد
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                    تراجع
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={!contentReady} onClick={() => setConfirming('approved')}>
                  {early ? 'اعتماد مباشر' : 'اعتماد'}
                </Button>
                <Button size="sm" variant="outline" disabled={!contentReady} onClick={() => setConfirming('returned')} data-testid="decide-returned">
                  إعادة للمراجعة
                </Button>
                {!early && (
                  <Button size="sm" variant="outline" disabled={!contentReady} onClick={() => setConfirming('deferred')}>
                    <Clock className="h-4 w-4" />
                    تأجيل
                  </Button>
                )}
                <Button size="sm" variant="danger" disabled={!contentReady} onClick={() => setConfirming('rejected')}>
                  رفض
                </Button>
              </div>
            )}
          </div>
        )}
        {actionError && <p className="text-sm text-red-600">{actionError}</p>}

        <Timeline request={request} />

        {request.status === 'approved' && request.can_cancel && <CancelApprovedPanel request={request} onDone={() => void refresh()} />}

        {isRequester && (
          <div className="flex justify-end gap-2">
            {request.status === 'pending' && request.can_cancel && (
              <Button variant="outline" size="sm" loading={cancel.isPending} onClick={() => cancel.mutate()}>
                إلغاء الطلب
              </Button>
            )}
            {request.status === 'approved' && !request.executor && (
              <Button size="sm" loading={complete.isPending} onClick={() => complete.mutate()}>
                تعليم المعاملة كمكتملة
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

function NoteField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <div>
      <Label htmlFor="decision-note">{label ?? 'ملاحظة لمقدّم الطلب (اختياري)'}</Label>
      <textarea
        id="decision-note"
        value={value}
        maxLength={1000}
        onChange={(e) => onChange(e.target.value)}
        rows={2}
        className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
      />
    </div>
  );
}

/** المنفّذ (مثل المحاسب): «تم التنفيذ» بملاحظة وإيصال اختياريين، أو «تعذّر التنفيذ» بالسبب. */
/** رُفع «معتمدًا وموقّعًا مسبقًا»: من ذُكر أنه وقّعه، و«لم أوقّعه» له وحده. */
function PresignedBox({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const dispute = useMutation({
    mutationFn: () => approvalsApi.dispute(request.id, note.trim()),
    onSuccess: () => {
      setOpen(false);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت العملية')),
  });
  const signer = request.presigned_by!.full_name;
  if (request.presigned_disputed_at) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="presigned-box">
        رُفع على أنه موقّع من {signer}، وأفاد {signer} أنه لم يوقّعه ({formatDate(request.presigned_disputed_at)})
        {request.status === 'completed' ? ' — وكان قد نُفّذ قبل ذلك.' : ' — أُوقف الطلب ولا يُنفَّذ.'}
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-violet-200 bg-violet-50/60 p-3 text-sm text-violet-900" data-testid="presigned-box">
      <p>
        <strong>معتمد خارج النظام</strong> — موقّع من {signer} بحسب مقدّم الطلب. لم يمر بخطوات اعتماد هنا؛ راجع التوقيع في الملف
        قبل التنفيذ.
      </p>
      {request.can_dispute &&
        (open ? (
          <div className="space-y-2">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختياري)" />
            <div className="flex gap-2">
              <Button size="sm" variant="danger" loading={dispute.isPending} onClick={() => dispute.mutate()} data-testid="dispute-confirm">
                تأكيد: لم أوقّعه — أوقف الطلب
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                تراجع
              </Button>
            </div>
            {error && <p className="text-red-600">{error}</p>}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span>ذُكر أنك وقّعت هذا الطلب. إن لم توقّعه:</span>
            <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="dispute-open">
              لم أوقّعه
            </Button>
          </div>
        ))}
    </div>
  );
}

/** إيصال التنفيذ: ملف أو أكتر (فواتير، تحويل…) — يتجمعوا على الخادم في PDF واحد بالترتيب ده. */
function ReceiptFilesInput({ id, label, files, onChange }: { id: string; label: string; files: File[]; onChange: (f: File[]) => void }) {
  return (
    <FileDrop accept="application/pdf,image/png,image/jpeg" onFiles={(picked) => onChange([...files, ...picked].slice(0, 10))} testId={`${id}-drop`}>
      <Label htmlFor={id}>{label}</Label>
      <input
        id={id}
        type="file"
        multiple
        accept="application/pdf,image/png,image/jpeg"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length) onChange([...files, ...picked].slice(0, 10));
        }}
        className="block w-full text-sm text-gray-700 file:me-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-primary-700"
        data-testid={`${id}-input`}
      />
      {files.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" data-testid={`${id}-list`}>
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-800">
              {f.name}
              <button type="button" aria-label={`إزالة ${f.name}`} className="text-gray-500 hover:text-red-600" onClick={() => onChange(files.filter((_, j) => j !== i))}>
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-xs text-gray-500">
        {files.length > 1 ? `${files.length} ملفات — هيتجمعوا في ملف PDF واحد بالترتيب ده.` : 'تقدر تختار أكتر من ملف (حتى 10، مجموعهم 25 م.ب).'}
      </p>
    </FileDrop>
  );
}

function ExecutePanel({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<'done' | 'blocked'>('done');
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: () => (mode === 'done' ? approvalsApi.execute(request.id, { note, files }) : approvalsApi.notExecuted(request.id, note)),
    onSuccess: () => {
      setNote('');
      setFiles([]);
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  return (
    <div className="space-y-3 rounded-lg border border-violet-200 bg-white p-4" data-testid="execute-panel">
      <p className="flex items-center gap-2 text-sm font-medium text-gray-900">
        <CheckCheck className="h-4 w-4 text-violet-700" />
        الطلب معتمد وبانتظار تنفيذك
      </p>
      <div role="group" className="flex gap-1.5">
        {([['done', 'تم التنفيذ'], ['blocked', 'تعذّر التنفيذ']] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={mode === k}
            onClick={() => setMode(k)}
            className={cn(
              'rounded-full px-3 py-1 text-xs font-medium',
              mode === k ? (k === 'done' ? 'bg-teal-700 text-white' : 'bg-rose-600 text-white') : 'bg-gray-100 text-gray-700',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div>
        <Label htmlFor="execute-note">{mode === 'done' ? 'ملاحظة (اختياري) — مثل: حُوّل بتاريخ…' : 'سبب تعذّر التنفيذ (يظهر لمقدّم الطلب والمعتمدين)'}</Label>
        <textarea
          id="execute-note"
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      {mode === 'done' && <ReceiptFilesInput id="execute-file" label="إيصال التنفيذ (اختياري — PDF أو صور)" files={files} onChange={setFiles} />}
      <p className="text-xs text-gray-600">
        {mode === 'done'
          ? 'يصير الطلب «منفَّذ» ويُبلَّغ مقدّمه والمعتمدون.'
          : 'يبقى الطلب معتمدًا وبانتظار تنفيذك، ويُبلَّغ مقدّمه والمعتمدون بالسبب.'}
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button
          size="sm"
          variant={mode === 'done' ? 'primary' : 'danger'}
          disabled={mode === 'blocked' && !note.trim()}
          loading={act.isPending}
          onClick={() => act.mutate()}
          data-testid="execute-submit"
        >
          {mode === 'done' ? 'تم التنفيذ' : 'تعذّر التنفيذ'}
        </Button>
      </div>
    </div>
  );
}

const CANCEL_REASONS = ['تم السداد من حوالة أخرى', 'الاحتياج اتلغى'];

/** طلب معتمد لم يُنفَّذ بعد (مثل: اتدفع من حوالة تانية): يلغيه مقدّمه أو منفّذه أو المدير التنفيذي بالسبب — نهائي. */
function CancelApprovedPanel({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: () => approvalsApi.cancel(request.id, note.trim()),
    onSuccess: () => {
      setOpen(false);
      setNote('');
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الإلغاء')),
  });
  if (!open) {
    return (
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="cancel-approved-open">
          إلغاء الطلب
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-gray-300 bg-white p-4" data-testid="cancel-approved-panel">
      <p className="text-sm font-medium text-gray-900">إلغاء الطلب المعتمد قبل تنفيذه</p>
      <div role="group" aria-label="أسباب جاهزة" className="flex flex-wrap gap-1.5">
        {CANCEL_REASONS.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={note === r}
            onClick={() => setNote(r)}
            className={cn('rounded-full px-3 py-1 text-xs font-medium', note === r ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-700')}
          >
            {r}
          </button>
        ))}
      </div>
      <div>
        <Label htmlFor="cancel-note">سبب الإلغاء (يظهر لمقدّم الطلب والمعتمدين والمنفّذ)</Label>
        <textarea
          id="cancel-note"
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      <p className="text-xs text-gray-600">الإلغاء نهائي: يخرج الطلب من قائمة التنفيذ ولا يحتاج إيصالًا ولا تدقيقًا، ويبقى في السجل باعتماده وسبب إلغائه.</p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
          رجوع
        </Button>
        <Button variant="danger" size="sm" disabled={!note.trim()} loading={act.isPending} onClick={() => act.mutate()} data-testid="cancel-approved-submit">
          تأكيد الإلغاء
        </Button>
      </div>
    </div>
  );
}

/** المدقق بعد التنفيذ: «سليم» يقفل الطلب، و«ملاحظة تدقيق» (بملاحظة) تعيده للمنفّذ. */
function AuditPanel({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'passed' | 'flagged'>('passed');
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: () => approvalsApi.audit(request.id, mode, note),
    onSuccess: () => {
      setNote('');
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  return (
    <div className="space-y-3 rounded-lg border border-sky-200 bg-white p-4" data-testid="audit-panel">
      <p className="flex items-center gap-2 text-sm font-medium text-gray-900">
        <ShieldCheck className="h-4 w-4 text-sky-700" />
        نُفّذ الطلب وبانتظار تدقيقك — راجع الملف والإيصال والسجل
      </p>
      {request.audit_due_at && (
        <p className="text-xs text-amber-800" data-testid="audit-due">
          مهلة التدقيق حتى {formatDate(request.audit_due_at)} — بعدها يُغلق الطلب «تدقيق تلقائي» ولا يمكن تدقيقه.
        </p>
      )}
      <div role="group" className="flex gap-1.5">
        {([['passed', 'سليم'], ['flagged', 'ملاحظة تدقيق']] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={mode === k}
            onClick={() => setMode(k)}
            data-testid={`audit-mode-${k}`}
            className={cn(
              'rounded-full px-3 py-1 text-xs font-medium',
              mode === k ? (k === 'passed' ? 'bg-emerald-700 text-white' : 'bg-amber-600 text-white') : 'bg-gray-100 text-gray-700',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div>
        <Label htmlFor="audit-note">{mode === 'passed' ? 'ملاحظة (اختياري)' : 'ملاحظة التدقيق — ما الذي يلزم تصحيحه (تصل للمنفّذ)'}</Label>
        <textarea
          id="audit-note"
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      <p className="text-xs text-gray-600">
        {mode === 'passed'
          ? 'يصير الطلب «مدقَّق» ويُبلَّغ مقدّمه والمنفّذ.'
          : `يعود الطلب إلى ${request.executor?.full_name ?? 'المنفّذ'} ليصحّح ويرد، ثم يعود إليك.`}
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button
          size="sm"
          variant={mode === 'passed' ? 'primary' : 'danger'}
          disabled={mode === 'flagged' && !note.trim()}
          loading={act.isPending}
          onClick={() => act.mutate()}
          data-testid="audit-submit"
        >
          {mode === 'passed' ? 'تم التدقيق — سليم' : 'إرسال الملاحظة للمنفّذ'}
        </Button>
      </div>
    </div>
  );
}

/** «إعادة فتح التدقيق» (مدير مركزي): «تدقيق تلقائي» يعود «لم يدقق» بمهلة جديدة كاملة. */
function ReopenAuditBox({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reopen = useMutation({
    mutationFn: () => approvalsApi.reopenAudit(request.id),
    onSuccess: () => {
      setConfirm(false);
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت إعادة فتح التدقيق')),
  });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm" data-testid="audit-reopen-box">
      <span className="text-gray-700">
        {confirm
          ? `يُعاد فتح التدقيق: يعود الطلب «لم يدقق» لدى ${request.auditor?.full_name ?? 'المدقق'} بمهلة جديدة كاملة، ويُبلَّغ. متأكد؟`
          : 'أُغلق هذا الطلب «تدقيق تلقائي» لانتهاء مهلة المدقق — يمكن إعادة فتح التدقيق ليحصل على فرصة حقيقية للمراجعة.'}
      </span>
      {confirm ? (
        <>
          <Button size="sm" loading={reopen.isPending} onClick={() => reopen.mutate()} data-testid="audit-reopen-confirm">
            نعم، أعد فتح التدقيق
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
            إلغاء
          </Button>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setConfirm(true)} data-testid="audit-reopen">
          إعادة فتح التدقيق
        </Button>
      )}
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  );
}

/** صاحب الطلب (وأي حد بيتابعه غير المنفّذ) يشوف ملاحظة التدقيق قدامه، من غير رد —
 *  المدقق كتير بيكتبها له، والمنفّذ هو اللي يصحح (قرار 2026-12-26). */
function AuditNoteCard({ request }: { request: ApprovalRequest }) {
  const flag = [...request.events].reverse().find((e) => e.kind === 'audit_flagged');
  return (
    <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50/40 p-4" data-testid="audit-note-card">
      <p className="text-sm font-medium text-gray-900">ملاحظة تدقيق من {request.auditor?.full_name ?? 'المدقق'}</p>
      {flag?.note && <p className="whitespace-pre-wrap text-sm text-amber-900">«{flag.note}»</p>}
      <p className="text-xs text-gray-600">
        {request.executor ? `المنفّذ ${request.executor.full_name} بيصحّحها ويرجّع الطلب للمدقق.` : 'الطلب رجع للمنفّذ يصحّحها.'}
      </p>
    </div>
  );
}

/** المنفّذ بعد ملاحظة التدقيق: يرد و/أو يرفق إيصالًا جديدًا، فيعود الطلب للمدقق. */
function ResendAuditPanel({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const flag = [...request.events].reverse().find((e) => e.kind === 'audit_flagged');
  const send = useMutation({
    mutationFn: () => approvalsApi.resendAudit(request.id, { note, files }),
    onSuccess: () => {
      setNote('');
      setFiles([]);
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الإرسال')),
  });
  return (
    <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50/40 p-4" data-testid="resend-audit-panel">
      <p className="text-sm font-medium text-gray-900">
        ملاحظة تدقيق من {request.auditor?.full_name ?? 'المدقق'}
        {flag?.note && <span className="mt-1 block whitespace-pre-wrap font-normal text-amber-900">«{flag.note}»</span>}
      </p>
      <div>
        <Label htmlFor="resend-audit-note">ردك (ما الذي صحّحته)</Label>
        <textarea
          id="resend-audit-note"
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      <ReceiptFilesInput id="resend-audit-file" label="إيصال جديد (اختياري — يحل محل السابق)" files={files} onChange={setFiles} />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button size="sm" disabled={!note.trim() && !files.length} loading={send.isPending} onClick={() => send.mutate()} data-testid="resend-audit-submit">
          أُعيد للتدقيق
        </Button>
      </div>
    </div>
  );
}

/** رافع الإيصال قبل الاطلاع عليه أو على رسالة من المدقق: استبداله أو حذفه مباشرة. */
function ReceiptEditBox({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [mode, setMode] = useState<'replace' | 'delete' | ''>('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reset = () => {
    setMode('');
    setFiles([]);
    setError(null);
  };
  const act = useMutation({
    mutationFn: () =>
      mode === 'replace' ? approvalsApi.replaceReceipt(request.id, files) : approvalsApi.deleteReceipt(request.id),
    onSuccess: () => {
      reset();
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر التعديل')),
  });
  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 text-sm" data-testid="receipt-edit-box">
      <p className="flex items-center gap-2 font-medium text-gray-900">
        <Paperclip className="h-4 w-4 text-gray-500" />
        الإيصال لم يطّلع عليه أحد بعد ولم يكتب المدقق بعده — يمكنك تعديله
      </p>
      {mode === '' ? (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setMode('replace')} data-testid="receipt-replace-open">
            استبدال الإيصال
          </Button>
          <Button size="sm" variant="outline" onClick={() => setMode('delete')} data-testid="receipt-delete-open">
            حذف الإيصال
          </Button>
        </div>
      ) : mode === 'replace' ? (
        <div className="space-y-2">
          <ReceiptFilesInput id="receipt-replace-file" label="الإيصال الجديد (PDF أو صور)" files={files} onChange={setFiles} />
          <p className="text-xs text-gray-600">يُحفظ الإيصال القديم في سجل الإيصالات ولا يُفقد.</p>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <Button size="sm" disabled={!files.length} loading={act.isPending} onClick={() => act.mutate()} data-testid="receipt-replace-submit">
              تأكيد الاستبدال
            </Button>
            <Button size="sm" variant="ghost" onClick={reset}>
              إلغاء
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-gray-700">
            حذف الإيصال الحالي؟ يُحفظ في سجل الإيصالات ولا يُفقد من النظام، ويبقى الطلب «منفَّذًا» بدون إيصال مرفق.
          </p>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <Button size="sm" variant="danger" loading={act.isPending} onClick={() => act.mutate()} data-testid="receipt-delete-submit">
              نعم، احذف الإيصال
            </Button>
            <Button size="sm" variant="ghost" onClick={reset}>
              إلغاء
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** رافع الإيصال بعد قفله (اطّلاع أو رسالة المدقق): طلب التصحيح، أو متابعة طلبه المعلّق. */
function ReceiptCorrectionRequestBox({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const pending = request.pending_receipt_correction;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => approvalsApi.requestReceiptCorrection(request.id, { reason, files }),
    onSuccess: () => {
      setReason('');
      setFiles([]);
      setOpen(false);
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر إرسال الطلب')),
  });
  const lockLabel =
    request.receipt_lock_reason === 'auditor_message'
      ? 'أرسل المدقق رسالة أو ملاحظة بعد رفع الإيصال'
      : 'اطّلع مشارك آخر على الإيصال';
  if (pending) {
    return (
      <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/50 p-3 text-sm" data-testid="receipt-correction-status">
        <p className="font-medium text-amber-900">
          طلب تصحيح الإيصال قيد المراجعة — بانتظار {request.auditor?.full_name ?? 'المدقق'} أو المدير التنفيذي
        </p>
        <p className="text-gray-700">السبب: {pending.reason}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">الإيصال الجديد المقترح:</span>
          <FileButton file={pending.new_file} label={pending.new_file.name} />
        </div>
      </div>
    );
  }
  if (!request.can_request_receipt_correction) return null;
  return (
    <div className="space-y-3 rounded-lg border border-amber-200 bg-white p-4 text-sm" data-testid="receipt-correction-box">
      <p className="flex items-center gap-2 font-medium text-gray-900">
        <Lock className="h-4 w-4 text-amber-700" />
        {lockLabel} — التعديل المباشر غير متاح
      </p>
      {open ? (
        <>
          <div>
            <Label htmlFor="receipt-correction-reason">سبب طلب التصحيح</Label>
            <textarea
              id="receipt-correction-reason"
              value={reason}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
            />
          </div>
          <ReceiptFilesInput id="receipt-correction-file" label="الإيصال الجديد (PDF أو صور)" files={files} onChange={setFiles} />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <Button size="sm" disabled={!reason.trim() || !files.length} loading={send.isPending} onClick={() => send.mutate()} data-testid="receipt-correction-submit">
              إرسال طلب التصحيح
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              إلغاء
            </Button>
          </div>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="receipt-correction-open">
          طلب تصحيح الإيصال
        </Button>
      )}
    </div>
  );
}

/** المدقق أو المدير التنفيذي: مراجعة طلب التصحيح واعتماده أو رفضه — أول قرار يحسم. */
function ReceiptCorrectionReviewPanel({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const pending = request.pending_receipt_correction!;
  const [mode, setMode] = useState<'approve' | 'reject' | ''>('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: () => approvalsApi.decideReceiptCorrection(request.id, pending.id, mode as 'approve' | 'reject', note),
    onSuccess: () => {
      setMode('');
      setNote('');
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر البتّ في الطلب')),
  });
  return (
    <div className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-4 text-sm" data-testid="receipt-correction-review">
      <p className="flex items-center gap-2 font-medium text-gray-900">
        <FilePlus2 className="h-4 w-4 text-indigo-700" />
        طلب تصحيح إيصال التنفيذ من {pending.requested_by.full_name}
      </p>
      <p className="text-gray-700">
        <span className="font-medium">السبب:</span> {pending.reason}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-500">الإيصال المقترح:</span>
        <FileButton file={pending.new_file} label={pending.new_file.name} />
      </div>
      {mode === '' ? (
        <div className="flex gap-2">
          <Button size="sm" variant="primary" onClick={() => setMode('approve')} data-testid="correction-approve-open">
            اعتماد التصحيح
          </Button>
          <Button size="sm" variant="danger" onClick={() => setMode('reject')} data-testid="correction-reject-open">
            رفض التصحيح
          </Button>
        </div>
      ) : (
        <div className="space-y-2 rounded-md border border-gray-200 bg-white p-3">
          <Label htmlFor="correction-note">{mode === 'reject' ? 'سبب الرفض (إلزامي)' : 'ملاحظة (اختيارية)'}</Label>
          <textarea
            id="correction-note"
            value={note}
            maxLength={1000}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={mode === 'reject' ? 'danger' : 'primary'}
              disabled={mode === 'reject' && !note.trim()}
              loading={act.isPending}
              onClick={() => act.mutate()}
              data-testid={mode === 'reject' ? 'correction-reject-submit' : 'correction-approve-submit'}
            >
              {mode === 'reject' ? 'تأكيد الرفض' : 'تأكيد الاعتماد'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setMode(''); setNote(''); setError(null); }}>
              إلغاء
            </Button>
          </div>
          <p className="text-xs text-gray-600">
            قرارك مستقل — موافقتك أو رفضك تحسم الطلب، ولا يعيد فتح دورة الطلب ولا التوقيعات ولا التدقيق.
          </p>
        </div>
      )}
    </div>
  );
}

/** سجل الإيصالات: النسخ السابقة ومن شاهد كل نسخة ومتى، وطلبات التصحيح وقراراتها. */
function ReceiptHistorySection({ request }: { request: ApprovalRequest }) {
  const receipts = request.execution_receipts ?? [];
  const corrections = request.receipt_corrections ?? [];
  if (!receipts.length) return null;
  return (
    <details className="rounded-lg border border-gray-200 bg-white p-3 text-sm" data-testid="receipt-history">
      <summary className="cursor-pointer select-none font-medium text-gray-900">سجل الإيصالات ({receipts.length})</summary>
      <ul className="mt-3 space-y-3">
        {receipts.map((r) => (
          <li key={r.id} className="space-y-1 rounded-md border border-gray-100 bg-gray-50/60 p-2.5" data-testid="receipt-version">
            <div className="flex flex-wrap items-center gap-2">
              <FileButton file={r.file} label={r.file.name} />
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-xs',
                  r.is_current ? 'bg-emerald-100 text-emerald-900' : 'bg-gray-200 text-gray-700',
                )}
              >
                {r.is_current ? 'الحالي' : r.end_reason_label}
              </span>
            </div>
            <p className="text-xs text-gray-600">
              رفعه {r.uploaded_by.full_name} — {formatDate(r.created_at)}
              {!r.is_current && r.ended_by && r.superseded_at
                ? ` · ${r.end_reason_label} بواسطة ${r.ended_by.full_name} — ${formatDate(r.superseded_at)}`
                : ''}
            </p>
            {r.views.length > 0 && (
              <p className="text-xs text-gray-600" data-testid="receipt-viewers">
                شاهده:{' '}
                {r.views
                  .map((v) => `${v.viewer.full_name} (${formatDate(v.first_viewed_at)}${v.views_count > 1 ? ` — ${v.views_count} مرات` : ''})`)
                  .join('، ')}
              </p>
            )}
          </li>
        ))}
      </ul>
      {corrections.length > 0 && (
        <div className="mt-3 space-y-1.5 border-t border-gray-100 pt-3" data-testid="receipt-corrections-history">
          <p className="text-xs font-medium text-gray-700">طلبات التصحيح:</p>
          <ul className="space-y-1.5">
            {corrections.map((c) => (
              <li key={c.id} className="text-xs text-gray-600">
                {c.requested_by.full_name} — {formatDate(c.created_at)} — «{c.reason}» —{' '}
                {c.status === 'pending'
                  ? 'بانتظار المراجعة'
                  : c.status === 'approved'
                    ? `اعتُمد التصحيح بواسطة ${c.decided_by?.full_name ?? ''} — ${formatDate(c.decided_at)}${c.decision_note ? ` — «${c.decision_note}»` : ''}`
                    : `رُفض التصحيح بواسطة ${c.decided_by?.full_name ?? ''} — ${formatDate(c.decided_at)}${c.decision_note ? ` — «${c.decision_note}»` : ''}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

/** «طلب إعادة فتح» للطلب المرفوض (قرار 2026-12-29): مقدّمه يطلب بالسبب خلال 30 يومًا،
 *  والمدير التنفيذي يوافق (يرجع لمقدّمه يعدّله ويبدأ من أول خطوة) أو يرفض (نهائي). */
function ReopenBox({ request, isRequester, onDone }: { request: ApprovalRequest; isRequester: boolean; onDone: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = () => {
    setText('');
    setError(null);
    onDone();
  };
  const ask = useMutation({
    mutationFn: () => approvalsApi.requestReopen(request.id, text.trim()),
    onSuccess: done,
    onError: (err) => setError(toUserMessage(err, 'تعذر إرسال طلب إعادة الفتح')),
  });
  const decide = useMutation({
    mutationFn: (approve: boolean) => approvalsApi.decideReopen(request.id, approve, text.trim()),
    onSuccess: done,
    onError: (err) => setError(toUserMessage(err, 'تعذر حفظ القرار')),
  });
  const asked = [...request.events].reverse().find((e) => e.kind === 'reopen_requested');
  const refused = [...request.events].reverse().find((e) => e.kind === 'reopen_refused');

  if (request.can_decide_reopen) {
    return (
      <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50/60 p-4" data-testid="reopen-decide-box">
        <p className="text-sm font-medium text-amber-900">
          طلب {request.requested_by.full_name} إعادة فتح هذا الطلب المرفوض{asked ? ` — ${formatDate(asked.created_at)}` : ''}
        </p>
        {asked?.note && <p className="whitespace-pre-wrap rounded-md bg-white p-2 text-sm text-gray-800" data-testid="reopen-reason">{asked.note}</p>}
        <p className="text-xs text-gray-600">
          الموافقة ترجع الطلب لمقدّمه يعدّله ويرفع ملفًا جديدًا إن لزم، ثم يبدأ من أول خطوة ويقرره كل المعتمدين من جديد. الرفض نهائي.
        </p>
        <div>
          <Label htmlFor="reopen-note">ملاحظة لمقدّم الطلب (اختياري)</Label>
          <textarea id="reopen-note" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} rows={2}
            className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm" />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" loading={decide.isPending && decide.variables === true} disabled={decide.isPending}
            onClick={() => decide.mutate(true)} data-testid="reopen-approve">
            <RotateCcw className="h-4 w-4" />
            موافقة على إعادة الفتح
          </Button>
          <Button size="sm" variant="danger" loading={decide.isPending && decide.variables === false} disabled={decide.isPending}
            onClick={() => decide.mutate(false)} data-testid="reopen-refuse">
            رفض
          </Button>
        </div>
      </div>
    );
  }
  if (request.reopen_state === 'pending') {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 text-sm text-amber-900" data-testid="reopen-pending">
        {isRequester ? 'طلبت إعادة فتح هذا الطلب' : `طلب ${request.requested_by.full_name} إعادة فتح هذا الطلب`} — بانتظار قرار المدير التنفيذي.
      </div>
    );
  }
  if (request.reopen_state === 'refused' && isRequester) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50/60 p-3 text-sm text-red-800" data-testid="reopen-refused">
        رفض {refused?.actor.full_name ?? 'المدير التنفيذي'} إعادة فتح الطلب{refused?.note ? ` — «${refused.note}»` : ''}. لتكمل، قدّم طلبًا جديدًا.
      </div>
    );
  }
  if (!request.can_request_reopen) return null;
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-4" data-testid="reopen-request-box">
      <p className="text-sm text-gray-800">
        الطلب مرفوض، والتعليقات تحت للاستفسار بس ولا ترجّعه للاعتماد. لو عندك سبب لإعادة النظر فيه، اطلب من المدير التنفيذي إعادة
        فتحه{request.reopen_deadline ? ` (متاح حتى ${formatDate(request.reopen_deadline)})` : ''}. لو وافق، تعدّله وترفع ملفًا جديدًا
        ويبدأ من أول خطوة.
      </p>
      <div>
        <Label htmlFor="reopen-reason">سبب طلب إعادة الفتح</Label>
        <textarea id="reopen-reason" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} rows={2}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm" />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button size="sm" variant="outline" disabled={!text.trim()} loading={ask.isPending} onClick={() => ask.mutate()} data-testid="reopen-send">
          <RotateCcw className="h-4 w-4" />
          طلب إعادة فتح
        </Button>
      </div>
    </div>
  );
}

/** مقدّم طلب أُعيد إليه: يكتب ما عدّله، ويرفق ملفًا جديدًا إن لزم (طلب بتوقيع). */
const RESUBMIT_MAX_FILES = 5;

function ResubmitPanel({ request, onDone }: { request: ApprovalRequest; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // المرفقات: إضافة (للتوقيع/للاطلاع) وحذف.
  const [added, setAdded] = useState<Array<{ key: number; file: File; kind: FileKind }>>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  // طلب من غير ملف: ملفات مع الملاحظة (تظهر في سجل الطلب تحت «إعادة إرسال»).
  const [noteFiles, setNoteFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const returnedAt = request.steps.find((s) => s.status === 'returned')?.step_order;
  // أُعيد فتحه بعد الرفض: يبدأ من أول خطوة ويقرره الكل من جديد، بملف جديد أو بدونه.
  const reopened = request.reopen_state === 'approved';
  const newRound = reopened || Boolean(file) || added.some((a) => a.kind === 'sign');
  const send = useMutation({
    mutationFn: () =>
      approvalsApi.resubmit(request.id, {
        note, file, add: added.map(({ file: f, kind }) => ({ file: f, kind })), remove: removed, noteFiles,
      }),
    onSuccess: () => {
      setNote('');
      setFile(null);
      setAdded([]);
      setRemoved([]);
      setNoteFiles([]);
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت إعادة الإرسال')),
  });
  return (
    <div className="space-y-3 rounded-lg border border-orange-200 bg-orange-50/50 p-4" data-testid="resubmit-panel">
      <p className="flex items-center gap-2 text-sm font-medium text-gray-900">
        <RotateCcw className="h-4 w-4 text-orange-700" />
        {reopened ? 'وافق المدير التنفيذي على إعادة فتح الطلب — عدّله وأعد إرساله' : 'أُعيد إليك الطلب للمراجعة — عدّله وأعد إرساله'}
      </p>
      <div>
        <Label htmlFor="resubmit-note">ما الذي عدّلته؟ (يظهر للمعتمدين)</Label>
        <textarea
          id="resubmit-note"
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      {!request.signable && (
        <FileDrop onFiles={(picked) => setNoteFiles((xs) => [...xs, ...picked].slice(0, RESUBMIT_MAX_FILES))} disabled={noteFiles.length >= RESUBMIT_MAX_FILES}>
        <div className="space-y-2" data-testid="resubmit-note-files">
          <label
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 focus-within:ring-2 focus-within:ring-primary-500',
              noteFiles.length >= RESUBMIT_MAX_FILES && 'pointer-events-none opacity-50',
            )}
          >
            <Paperclip className="h-4 w-4" />
            إرفاق ملفات (اختياري — حتى {RESUBMIT_MAX_FILES})
            <input
              type="file"
              multiple
              className="sr-only"
              disabled={noteFiles.length >= RESUBMIT_MAX_FILES}
              onChange={(e) => {
                setNoteFiles([...noteFiles, ...Array.from(e.target.files ?? [])].slice(0, RESUBMIT_MAX_FILES));
                e.target.value = '';
              }}
              data-testid="resubmit-note-file-input"
            />
          </label>
          {noteFiles.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {noteFiles.map((f, i) => (
                <li key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-white py-1 pe-1 ps-2.5 text-xs text-gray-800 ring-1 ring-gray-200">
                  <span className="truncate" dir="auto">{f.name}</span>
                  <button type="button" className="rounded p-0.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800" aria-label={`شيل ${f.name}`} onClick={() => setNoteFiles(noteFiles.filter((_, j) => j !== i))}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        </FileDrop>
      )}
      {request.signable && (
        <FileDrop accept="application/pdf,image/png,image/jpeg" onFiles={(picked) => setFile(picked[0])}>
          <Label htmlFor="resubmit-file">ملف جديد بدل الحالي (اختياري — PDF أو صورة)</Label>
          <input
            id="resubmit-file"
            type="file"
            accept="application/pdf,image/png,image/jpeg"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-gray-700 file:me-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-primary-700"
          />
          {file && <p className="mt-1 text-xs text-gray-600" dir="auto">{file.name}</p>}
        </FileDrop>
      )}
      {request.signable && (
        <div className="space-y-2" data-testid="resubmit-files">
          {(request.files ?? []).length > 0 && (
            <ul className="space-y-1 text-sm">
              {(request.files ?? []).map((f) => {
                const gone = removed.includes(f.id);
                return (
                  <li key={f.id} className="flex flex-wrap items-center gap-2">
                    <Paperclip className="h-4 w-4 text-gray-500" />
                    <span className={cn('text-gray-800', gone && 'text-gray-400 line-through')} dir="auto">
                      {f.source_file.name}
                    </span>
                    <span className="text-xs text-gray-500">{f.kind === 'sign' ? 'للتوقيع' : 'للاطلاع'}</span>
                    <button
                      type="button"
                      className="text-xs text-primary-700 hover:underline"
                      onClick={() => setRemoved((r) => (gone ? r.filter((x) => x !== f.id) : [...r, f.id]))}
                    >
                      {gone ? 'تراجع' : 'حذف المرفق'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <FileDrop accept="application/pdf,image/png,image/jpeg" onFiles={(picked) => setAdded((xs) => [...xs, ...picked.map((f) => ({ key: ++fileKey, file: f, kind: 'view' as FileKind }))])}>
          <Label htmlFor="resubmit-add">إضافة مرفقات (اختياري)</Label>
          <input
            id="resubmit-add"
            type="file"
            multiple
            accept="application/pdf,image/png,image/jpeg"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = '';
              setAdded((xs) => [...xs, ...picked.map((f) => ({ key: ++fileKey, file: f, kind: 'view' as FileKind }))]);
            }}
            className="block w-full text-sm text-gray-700 file:me-3 file:rounded-md file:border-0 file:bg-primary-50 file:px-3 file:py-1.5 file:text-primary-700"
          />
          </FileDrop>
          {added.map((a) => (
            <div key={a.key} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-gray-800" dir="auto">
                {a.file.name}
              </span>
              <select
                aria-label={`نوع ${a.file.name}`}
                value={a.kind}
                onChange={(e) => setAdded((xs) => xs.map((x) => (x.key === a.key ? { ...x, kind: e.target.value as FileKind } : x)))}
                className="h-8 rounded-md border border-gray-300 bg-white px-2 text-xs"
                data-testid="resubmit-add-kind"
              >
                <option value="view">للاطلاع فقط</option>
                <option value="sign">للتوقيع</option>
              </select>
              <button type="button" aria-label={`إزالة ${a.file.name}`} onClick={() => setAdded((xs) => xs.filter((x) => x.key !== a.key))}>
                <X className="h-4 w-4 text-gray-400 hover:text-red-600" />
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-gray-600" data-testid="resubmit-hint">
        {reopened
          ? 'يبدأ الطلب من الخطوة الأولى ويقرره كل المعتمدين من جديد، والدورة السابقة تبقى في سجل الطلب.'
          : newRound
          ? 'ملف جديد للتوقيع: يبدأ الطلب من الخطوة الأولى ويوقّع كل المعتمدين من جديد، لأن أحدًا لم يوقّع عليه بعد.'
          : `يعود الطلب إلى الخطوة ${returnedAt ?? ''} التي أعادته، وتبقى الاعتمادات والتوقيعات السابقة${added.length || removed.length ? ' (تغيير المرفقات للاطلاع لا يلغيها)' : ''}.`}
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button size="sm" loading={send.isPending} onClick={() => send.mutate()}>
          إعادة الإرسال
        </Button>
      </div>
    </div>
  );
}

function FileButton({ file, label, primary = false }: { file: FileRef; label: string; primary?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant={primary ? 'primary' : 'outline'}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          saveBlob(await correspondenceApi.download(file.id), file.name);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download className="h-4 w-4" />
      {label}
    </Button>
  );
}

export function ApprovalDetailPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <ApprovalDetail key={id} id={id} /> : null;
}

export const ApprovalsPages = { Approvals, Detail: ApprovalDetailPage };
