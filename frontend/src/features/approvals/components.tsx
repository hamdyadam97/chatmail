import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, Download, MessageSquareReply, Paperclip, Plus, Send, Trash2, X, XCircle } from 'lucide-react';
import { Button, Card, Label, Spinner } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { FileDrop } from '../../shared/ui/FileDrop';
import { toUserMessage } from '../../shared/api';
import type { AttachmentMeta, CorrespondenceDetail } from '../correspondence/api';
import { downloadAttachment } from '../correspondence/content';
import {
  approvalsApi,
  DECISION_LABELS,
  EVENT_LABELS,
  STATUS_LABELS,
  type ApprovalRequest,
  type EventKind,
  type RequestEvent,
  type RequestStatus,
  type StepSpec,
} from './api';

const STATUS_STYLES: Record<RequestStatus, string> = {
  pending: 'bg-amber-50 text-amber-700',
  approved: 'bg-emerald-50 text-emerald-700',
  completed: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-red-50 text-red-700',
  returned: 'bg-orange-50 text-orange-700',
  cancelled: 'bg-gray-100 text-gray-600',
};

/** الحالة، ولطلب له منفّذ: «بانتظار التنفيذ» / «تعذّر التنفيذ» / «منفَّذ». */
export function StatusBadge({
  status,
  request,
}: {
  status: RequestStatus;
  request?: Pick<ApprovalRequest, 'executor' | 'execution_blocked_at' | 'audit_state' | 'audit_auto'>;
}) {
  // بعد التنفيذ، لنوع له مدقق: «لم يدقق» (وصلت مرحلة التدقيق ولم تُدقَّق بعد) / «ملاحظة تدقيق» / «مدقَّق».
  if (status === 'completed' && request?.audit_state) {
    const label = {
      pending: 'منفَّذ — لم يدقق',
      flagged: 'ملاحظة تدقيق — عند المنفّذ',
      passed: request.audit_auto ? 'تدقيق تلقائي' : 'مدقَّق ✓',
    }[request.audit_state];
    // «تدقيق تلقائي» (انتهت المهلة ولم يدققه أحد): رمادي، ليتميّز عن «مدقَّق ✓» الأخضر.
    const style = {
      pending: 'bg-sky-50 text-sky-700',
      flagged: 'bg-amber-50 text-amber-800',
      passed: request.audit_auto ? 'bg-gray-200 text-gray-700' : 'bg-emerald-100 text-emerald-800',
    }[request.audit_state];
    return (
      <span
        data-testid="audit-badge"
        data-auto={request.audit_auto ? '1' : undefined}
        className={cn('rounded-full px-2 py-0.5 text-xs font-medium', style)}
      >
        {label}
      </span>
    );
  }
  if (request?.executor && (status === 'approved' || status === 'completed')) {
    const done = status === 'completed';
    const blocked = !done && Boolean(request.execution_blocked_at);
    return (
      <span
        data-testid="execution-badge"
        className={cn(
          'rounded-full px-2 py-0.5 text-xs font-medium',
          done ? 'bg-teal-100 text-teal-800' : blocked ? 'bg-rose-50 text-rose-700' : 'bg-violet-50 text-violet-700',
        )}
      >
        {done ? 'منفَّذ ✓' : blocked ? 'معتمد — تعذّر التنفيذ' : 'معتمد — بانتظار التنفيذ'}
      </span>
    );
  }
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[status])}>
      {STATUS_LABELS[status]}
    </span>
  );
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** الخطوات والقرارات. */
export function StepsView({ request, onRemove, removing }: {
  request: ApprovalRequest;
  /** مقدّم الطلب: إزالة معتمد لم يقرر (ويبقى في الخطوة معتمد واحد على الأقل). */
  onRemove?: (userId: string, name: string) => void;
  removing?: string | null;
}) {
  return (
    <ol className="space-y-3">
      {request.steps.map((step) => (
        <li
          key={step.step_order}
          className={cn(
            'rounded-lg border p-3',
            step.status === 'active' ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200',
          )}
        >
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="font-medium text-gray-900">
              الخطوة {step.step_order} — {step.step_type === 'all' ? 'يلزم اعتماد الجميع' : 'يكفي معتمد واحد'}
            </span>
            <span className="text-xs text-gray-500">
              {{ waiting: 'بالانتظار', active: 'جارية', approved: 'معتمدة', rejected: 'مرفوضة', returned: 'معادة', cancelled: 'ملغاة', skipped: 'تم تخطيها' }[step.status]}
            </span>
          </div>
          <ul className="space-y-1.5">
            {step.approvers.map(({ user, decision, deferred_at }) => (
              <li key={user.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="flex items-center gap-1.5">
                  {decision?.decision === 'approved' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : decision ? (
                    <XCircle className="h-4 w-4 text-red-600" />
                  ) : (
                    <CircleDashed className="h-4 w-4 text-gray-400" />
                  )}
                  {user.full_name}
                  {!decision && deferred_at && request.status === 'pending' && (
                    <span className="rounded-full bg-sky-50 px-2 py-0.5 text-xs text-sky-700" data-testid="deferred-chip">
                      مؤجَّل · {formatDate(deferred_at)}
                    </span>
                  )}
                </span>
                {decision ? (
                  <span className="flex flex-wrap items-center gap-3">
                    <span className="text-xs text-gray-600">
                      {DECISION_LABELS[decision.decision]}
                      {decision.delegated && ` — بالتفويض عبر ${decision.approver.full_name}`} · {formatDate(decision.decided_at)}
                    </span>
                    {decision.verify_code && (
                      <span className="text-xs text-gray-500" data-testid="verify-code">
                        صفحة {decision.signed_page} · رمز التحقق{' '}
                        <span dir="ltr" className="font-mono text-gray-800">{decision.verify_code}</span>
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <span className="text-xs text-gray-400">لم يُتخذ قرار</span>
                    {onRemove && request.status === 'pending' && step.approvers.length > 1 &&
                      (step.status === 'active' || step.status === 'waiting') && (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={removing === user.id}
                          onClick={() => onRemove(user.id, user.full_name)}
                          aria-label={`إزالة ${user.full_name} من المعتمدين`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          إزالة
                        </Button>
                      )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

const EVENT_STYLES: Record<EventKind, string> = {
  approved: 'bg-emerald-500',
  rejected: 'bg-red-500',
  returned: 'bg-orange-500',
  deferred: 'bg-sky-500',
  resubmitted: 'bg-primary-500',
  resubmitted_file: 'bg-primary-500',
  skipped: 'bg-gray-400',
  carried: 'bg-emerald-300',
  reminded: 'bg-amber-400',
  withdrawn: 'bg-gray-400',
  comment: 'bg-primary-300',
  executed: 'bg-teal-600',
  not_executed: 'bg-rose-500',
  cancelled: 'bg-gray-500',
  presigned: 'bg-violet-500',
  disputed: 'bg-red-600',
  audit_passed: 'bg-emerald-600',
  audit_flagged: 'bg-amber-500',
  audit_resent: 'bg-primary-500',
  audit_auto_passed: 'bg-gray-500',
  audit_reopened: 'bg-sky-600',
  receipt_replaced: 'bg-teal-500',
  receipt_removed: 'bg-rose-400',
  receipt_correction_requested: 'bg-amber-400',
  receipt_correction_approved: 'bg-emerald-500',
  receipt_correction_rejected: 'bg-red-500',
  reopen_requested: 'bg-amber-500',
  reopen_approved: 'bg-primary-500',
  reopen_refused: 'bg-red-500',
};

/** سجل الطلب: من قرر ماذا ومتى، مع الملاحظات — وتحت كل ملاحظة «رد»، وفي
 * آخره خانة تعليق. الردود تظهر تحت الملاحظة كمحادثة صغيرة. */
export function Timeline({ request }: { request: ApprovalRequest }) {
  const queryClient = useQueryClient();
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canComment = request.status !== 'cancelled';

  // «رد» من شريط الملاحظة أعلى الصفحة: #reply-<id>
  useEffect(() => {
    const open = () => {
      const m = window.location.hash.match(/^#reply-([0-9a-f-]{36})$/);
      if (m) {
        setReplyTo(m[1]);
        document.getElementById(`event-${m[1]}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);

  const send = useMutation({
    mutationFn: (v: { text: string; replyTo: string | null; files: File[] }) =>
      approvalsApi.comment(request.id, v.text, v.replyTo, v.files),
    onSuccess: (updated) => {
      setError(null);
      setReplyTo(null);
      if (window.location.hash.startsWith('#reply-')) history.replaceState(null, '', window.location.pathname);
      queryClient.setQueryData(['approvals', 'detail', request.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر إرسال التعليق')),
  });

  const top = request.events.filter((e) => !e.reply_to);
  const repliesOf = (id: string) => request.events.filter((e) => e.reply_to === id);
  if (!top.length && !canComment) return null;
  return (
    <div className="space-y-2" data-testid="request-timeline">
      <h3 className="text-sm font-semibold text-gray-900">سجل الطلب</h3>
      {top.length > 0 && (
        <ol className="space-y-2 border-s border-gray-200 ps-4">
          {top.map((e) => {
            const replies = repliesOf(e.id);
            return (
              <li key={e.id} id={`event-${e.id}`} className="relative text-sm">
                <span className={cn('absolute -start-[21px] top-1.5 h-2.5 w-2.5 rounded-full', EVENT_STYLES[e.kind])} />
                <p className="text-gray-800">
                  <span className="font-medium">{e.actor.full_name}</span> {EVENT_LABELS[e.kind]}
                  {e.on_behalf_of && e.kind === 'presigned' && <span className="text-gray-500"> — موقّع من {e.on_behalf_of.full_name}</span>}
                  {e.on_behalf_of && e.kind !== 'presigned' && <span className="text-gray-500"> (بالتفويض عن {e.on_behalf_of.full_name})</span>}
                  {!['comment', 'executed', 'not_executed', 'cancelled', 'presigned', 'disputed', 'audit_passed', 'audit_flagged', 'audit_resent', 'audit_auto_passed'].includes(e.kind) && <span className="text-gray-500"> — <bdi>الخطوة {e.step_order}</bdi></span>}
                  <bdi className="ms-3 text-xs text-gray-400">{formatDate(e.created_at)}</bdi>
                </p>
                {e.note && (
                  <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-gray-50 px-3 py-2 text-gray-700" data-testid="event-note">
                    {e.note}
                  </p>
                )}
                <EventFiles files={e.files} />
                {replies.length > 0 && (
                  <ul className="mt-2 space-y-2 border-s-2 border-primary-100 ps-3" data-testid="event-replies">
                    {replies.map((r) => (
                      <li key={r.id}>
                        <p className="text-xs text-gray-500">
                          <span className="font-medium text-gray-800">{r.actor.full_name}</span> ردّ
                          <bdi className="ms-2 text-gray-400">{formatDate(r.created_at)}</bdi>
                        </p>
                        {r.note && <p className="mt-0.5 whitespace-pre-wrap break-words rounded-md bg-primary-50/60 px-3 py-1.5 text-gray-800">{r.note}</p>}
                        <EventFiles files={r.files} />
                      </li>
                    ))}
                  </ul>
                )}
                {canComment && (e.note || (e.files ?? []).length > 0) && replyTo !== e.id && (
                  <button
                    type="button"
                    onClick={() => setReplyTo(e.id)}
                    className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary-700 hover:underline"
                    data-testid="reply-button"
                  >
                    <MessageSquareReply className="h-3.5 w-3.5" />
                    رد
                  </button>
                )}
                {replyTo === e.id && (
                  <CommentBox
                    autoFocus
                    placeholder={`ردك على ${e.actor.full_name}…`}
                    sending={send.isPending}
                    onCancel={() => setReplyTo(null)}
                    onSend={(text, files) => send.mutate({ text, replyTo: e.id, files })}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
      {canComment && replyTo === null && (
        <CommentBox
          placeholder="اكتب تعليقًا أو استفسارًا على الطلب…"
          sending={send.isPending}
          onSend={(text, files) => send.mutate({ text, replyTo: null, files })}
        />
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

/** ملفات تعليق أو رد: تنزل بالضغط (لكل من يقرأ الطلب). */
function EventFiles({ files }: { files?: AttachmentMeta[] }) {
  if (!files?.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="event-files">
      {files.map((f) => <FileChip key={f.id} meta={f} />)}
    </div>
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
      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
      data-testid="event-file"
    >
      {busy ? <Spinner size="sm" /> : <Download className="h-3.5 w-3.5 shrink-0" />}
      <span className="truncate">{meta.name}</span>
    </button>
  );
}

const COMMENT_MAX_FILES = 5;

function CommentBox({ placeholder, sending, onSend, onCancel, autoFocus }: {
  placeholder: string;
  sending: boolean;
  onSend: (text: string, files: File[]) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const full = files.length >= COMMENT_MAX_FILES;
  const add = (picked: File[]) => setFiles((prev) => [...prev, ...picked].slice(0, COMMENT_MAX_FILES));
  return (
    <FileDrop onFiles={add} disabled={full} className="mt-2" testId="comment-drop">
    <div className="space-y-1.5" data-testid="comment-box">
      {/* على الشاشة الضيقة الأزرار تنزل تحت الخانة، فكلمة «إرفاق ملف» تفضل ظاهرة. */}
      <div className="flex flex-wrap items-end justify-end gap-2">
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={1000}
          rows={2}
          placeholder={placeholder}
          aria-label={placeholder}
          className="min-h-[44px] min-w-0 flex-1 basis-full resize-y rounded-lg sm:basis-0 border border-gray-200 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none"
        />
        <label
          title="إرفاق ملف"
          className={cn(
            'inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2.5 text-sm text-gray-700 hover:bg-gray-50 focus-within:ring-2 focus-within:ring-primary-500',
            full && 'pointer-events-none opacity-50',
          )}
        >
          <Paperclip className="h-4 w-4" />
          <span>إرفاق ملف</span>
          <input
            type="file"
            multiple
            className="sr-only"
            disabled={full}
            onChange={(e) => {
              add(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
            data-testid="comment-file-input"
          />
        </label>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            إلغاء
          </Button>
        )}
        <Button
          size="sm"
          disabled={!text.trim() && !files.length}
          loading={sending}
          onClick={() => onSend(text.trim(), files)}
          data-testid="comment-send"
        >
          <Send className="h-4 w-4" />
          إرسال
        </Button>
      </div>
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" data-testid="comment-files">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-gray-100 py-1 pe-1 ps-2.5 text-xs text-gray-800">
              <span className="truncate">{f.name}</span>
              <button
                type="button"
                className="rounded p-0.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800"
                aria-label={`شيل ${f.name}`}
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
    </FileDrop>
  );
}

/** ملاحظات القرار والتعليقات (لا ملاحظة التأجيل — تخص وقتها). */
const BANNER_KINDS: EventKind[] = ['approved', 'rejected', 'returned', 'comment'];

/** لمقدّم الطلب: آخر ملاحظة كتبها معتمد ولم يرد عليها بعد — بارزة أعلى الصفحة. */
export function NoteBanner({ request, meId }: { request: ApprovalRequest; meId?: string }) {
  if (!meId || request.requested_by.id !== meId || request.status === 'cancelled') return null;
  const answered = new Set(request.events.filter((e) => e.reply_to && e.actor.id === meId).map((e) => e.reply_to));
  const note = [...request.events]
    .reverse()
    .find((e: RequestEvent) => !e.reply_to && e.note && e.actor.id !== meId && !answered.has(e.id) && BANNER_KINDS.includes(e.kind));
  if (!note) return null;
  return (
    <div className="flex flex-wrap items-start gap-3 rounded-lg border border-gold-100 bg-gold-50 p-3 text-sm" data-testid="note-banner">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-gold-700">ملاحظة من {note.actor.full_name}</p>
        <p className="mt-0.5 whitespace-pre-wrap break-words text-gray-800">{note.note}</p>
      </div>
      <a href={`#reply-${note.id}`} className="inline-flex items-center gap-1 rounded-lg bg-primary-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-800">
        <MessageSquareReply className="h-4 w-4" />
        رد
      </a>
    </div>
  );
}

/** طلبات الاعتماد على المحادثة كلها — الرد لا يخفي طلبًا على رسالة أسبق (الخادم يعيد ما أقرؤه فقط). */
export function useThreadApprovals(detail: CorrespondenceDetail) {
  return useQuery({
    queryKey: ['approvals', 'correspondence', detail.id],
    queryFn: () => approvalsApi.forCorrespondence(detail.id),
    enabled: detail.status !== 'draft',
    refetchInterval: 60_000,
  });
}

const awaitsMe = (r: ApprovalRequest) => Boolean(r.my_slot) || r.my_early_step != null || Boolean(r.can_decide_reopen);

/** أعلى المحادثة: أين وصل كل طلب اعتماد عليها، من قرر ومن يُنتظر، وآخر ملاحظة. */
export function ThreadApprovals({ detail }: { detail: CorrespondenceDetail }) {
  const { data: requests } = useThreadApprovals(detail);
  if (detail.status === 'draft' || !requests?.length) return null;
  return (
    <div className="space-y-2" data-testid="thread-approvals">
      {requests.map((r) => {
        // الطلب الملغى يُعرض ولا يُفتح.
        if (r.status === 'cancelled') {
          return (
            <div key={r.id} className="flex items-center justify-between rounded-lg border border-gray-200 bg-gray-50 px-4 py-2 text-sm text-gray-400">
              <span>طلب اعتماد — {formatDate(r.created_at)}</span>
              <StatusBadge status={r.status} request={r} />
            </div>
          );
        }
        const decided = r.steps.flatMap((s) => s.approvers).filter((a) => a.decision);
        const waiting = r.steps.filter((s) => s.status === 'active').flatMap((s) => s.approvers).filter((a) => !a.decision);
        const notes = r.events.filter((e) => e.note);
        const last = notes[notes.length - 1];
        const mine = awaitsMe(r);
        return (
          <div
            key={r.id}
            className={cn('space-y-2 rounded-lg border bg-white p-4 text-sm shadow-sm', mine ? 'border-amber-300' : 'border-gray-200')}
            data-testid="thread-approval"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-gray-900">{r.workflow_name || 'طلب اعتماد'}</span>
              <StatusBadge status={r.status} request={r} />
              <span className="text-xs text-gray-500">
                قدّمه {r.requested_by.full_name} — {formatDate(r.created_at)}
              </span>
              <Link
                to={`/approvals/${r.id}`}
                className={cn(
                  'ms-auto rounded-lg px-3 py-1.5 text-xs font-semibold',
                  mine ? 'bg-primary-700 text-white hover:bg-primary-800' : 'border border-gray-300 text-primary-700 hover:bg-gray-50',
                )}
                data-testid="thread-approval-open"
              >
                {mine ? 'بانتظار قرارك — افتح الطلب' : 'فتح الطلب'}
              </Link>
            </div>
            {(decided.length > 0 || waiting.length > 0) && (
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-gray-700">
                {decided.map((a) => (
                  <li key={`d-${a.user.id}`} className="inline-flex items-center gap-1">
                    {a.decision!.decision === 'approved' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <XCircle className="h-4 w-4 text-red-600" />
                    )}
                    {a.user.full_name} — {DECISION_LABELS[a.decision!.decision]}
                  </li>
                ))}
                {waiting.map((a) => (
                  <li key={`w-${a.user.id}`} className="inline-flex items-center gap-1" data-testid="thread-approval-waiting">
                    <CircleDashed className="h-4 w-4 text-amber-600" />
                    {a.user.full_name} — {a.deferred_at ? 'أجّل القرار' : 'لم يقرر بعد'}
                  </li>
                ))}
              </ul>
            )}
            {last && (
              <div className="rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-xs text-gray-500">
                  آخر ملاحظة من {last.actor.full_name} — {formatDate(last.created_at)}
                </p>
                <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-gray-800" data-testid="thread-approval-note">
                  {last.note}
                </p>
                {notes.length > 1 && (
                  <Link to={`/approvals/${r.id}`} className="mt-1 inline-block text-xs font-medium text-primary-700 hover:underline">
                    كل الملاحظات ({notes.length})
                  </Link>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** داخل الرد بالبريد لمن قراره مطلوب: الرد رسالة، والقرار يُسجَّل في الطلب. */
export function ReplyIsNotDecision({ detail }: { detail: CorrespondenceDetail }) {
  const { data: requests } = useThreadApprovals(detail);
  const mine = (requests ?? []).find(awaitsMe);
  if (!mine) return null;
  return (
    <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="reply-not-decision">
      قرارك مطلوب في طلب الاعتماد على هذه المحادثة، والرد هنا لا يُحسب اعتمادًا.{' '}
      <Link to={`/approvals/${mine.id}`} className="font-semibold text-primary-700 underline">
        سجّل قرارك من هنا
      </Link>
    </p>
  );
}

/** أسفل صفحة المراسلة: إنشاء طلب اعتماد عليها (للمرسل). الطلبات القائمة تظهر في أعلاها. */
export function ApprovalPanel({ detail, isSender }: { detail: CorrespondenceDetail; isSender: boolean }) {
  const queryClient = useQueryClient();
  const { data: requests } = useThreadApprovals(detail);
  const [building, setBuilding] = useState(false);
  const hasPending = (requests ?? []).some((r) => r.status === 'pending' && r.correspondence.id === detail.id);
  if (!isSender || hasPending || detail.status !== 'sent') return null;

  return (
    <Card className="space-y-3 p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-900">الاعتماد</h3>
        {!building && (
          <Button variant="outline" size="sm" onClick={() => setBuilding(true)} data-testid="approval-build">
            <Plus className="h-4 w-4" />
            طلب اعتماد
          </Button>
        )}
      </div>
      {building && (
        <RequestBuilder
          detail={detail}
          onCancel={() => setBuilding(false)}
          onCreated={() => {
            setBuilding(false);
            void queryClient.invalidateQueries({ queryKey: ['approvals'] });
          }}
        />
      )}
    </Card>
  );
}

function RequestBuilder({
  detail,
  onCancel,
  onCreated,
}: {
  detail: CorrespondenceDetail;
  onCancel: () => void;
  onCreated: () => void;
}) {
  const participants = detail.participants.filter((p) => p.kind === 'to' || p.kind === 'cc');
  const [mode, setMode] = useState<'steps' | 'workflow'>('steps');
  const [steps, setSteps] = useState<StepSpec[]>([{ type: 'all', approver_ids: [] }]);
  const [workflowId, setWorkflowId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { data: workflows } = useQuery({ queryKey: ['approval-workflows'], queryFn: approvalsApi.workflows });
  const nameOf = (id: string) => participants.find((p) => p.user.id === id)?.user.full_name ?? id;

  const create = useMutation({
    mutationFn: () =>
      approvalsApi.create(
        mode === 'workflow'
          ? { correspondence_id: detail.id, workflow_id: workflowId }
          : { correspondence_id: detail.id, steps: steps.filter((s) => s.approver_ids.length > 0) },
      ),
    onSuccess: onCreated,
    onError: (err) => {
      const data = (err as { data?: { not_participants?: string[] } }).data;
      setError(
        data?.not_participants?.length
          ? `هؤلاء ليسوا مستلمين للمراسلة فلا يستطيعون الاطلاع عليها: ${data.not_participants.map(nameOf).join('، ')}. أرسل لهم المراسلة (أو أحِلها) أولًا.`
          : toUserMessage(err, 'تعذر إنشاء طلب الاعتماد'),
      );
    },
  });

  const toggle = (index: number, userId: string) =>
    setSteps((prev) =>
      prev.map((s, i) =>
        i !== index
          ? s
          : {
              ...s,
              approver_ids: s.approver_ids.includes(userId)
                ? s.approver_ids.filter((x) => x !== userId)
                : [...s.approver_ids, userId],
            },
      ),
    );

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 p-4">
      <p className="text-xs text-gray-500">
        المعتمدون يجب أن يكونوا من مستلمي المراسلة (إلى/نسخة): يطّلعون على المحتوى المشفّر عبر خيطها، ولا يمنح طلب
        الاعتماد أي أحد صلاحية قراءة إضافية.
      </p>
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={mode === 'steps'} onChange={() => setMode('steps')} className="accent-primary-600" />
          خطوات يدوية
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="radio"
            checked={mode === 'workflow'}
            onChange={() => setMode('workflow')}
            className="accent-primary-600"
            disabled={!workflows?.length}
          />
          مسار معرّف {workflows && workflows.length === 0 && '(لا توجد مسارات)'}
        </label>
      </div>

      {mode === 'workflow' ? (
        <div>
          <Label htmlFor="wf">المسار</Label>
          <select
            id="wf"
            value={workflowId}
            onChange={(e) => setWorkflowId(e.target.value)}
            className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
          >
            <option value="">اختر مسارًا</option>
            {(workflows ?? []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.steps.length} خطوات)
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="space-y-3">
          {steps.map((step, i) => (
            <div key={i} className="rounded-lg bg-gray-50 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium">الخطوة {i + 1}</span>
                <span className="flex items-center gap-2">
                  <select
                    value={step.type}
                    onChange={(e) =>
                      setSteps((prev) => prev.map((s, j) => (j === i ? { ...s, type: e.target.value as 'all' | 'any' } : s)))
                    }
                    className="h-8 rounded-lg border border-gray-300 bg-white px-2 text-xs"
                    aria-label="نوع الخطوة"
                  >
                    <option value="all">يلزم اعتماد الجميع</option>
                    <option value="any">يكفي معتمد واحد</option>
                  </select>
                  {steps.length > 1 && (
                    <button
                      type="button"
                      aria-label="حذف الخطوة"
                      onClick={() => setSteps((prev) => prev.filter((_, j) => j !== i))}
                      className="text-gray-400 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap gap-3">
                {participants.map((p) => (
                  <label key={p.user.id} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={step.approver_ids.includes(p.user.id)}
                      onChange={() => toggle(i, p.user.id)}
                      className="accent-primary-600"
                    />
                    {p.user.full_name}
                  </label>
                ))}
              </div>
            </div>
          ))}
          {steps.length < 10 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSteps((prev) => [...prev, { type: 'all', approver_ids: [] }])}
            >
              <Plus className="h-4 w-4" />
              إضافة خطوة لاحقة
            </Button>
          )}
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onCancel}>
          إلغاء
        </Button>
        <Button
          size="sm"
          loading={create.isPending}
          disabled={mode === 'workflow' ? !workflowId : !steps.some((s) => s.approver_ids.length > 0)}
          onClick={() => {
            setError(null);
            create.mutate();
          }}
        >
          إرسال طلب الاعتماد
        </Button>
      </div>
    </div>
  );
}
