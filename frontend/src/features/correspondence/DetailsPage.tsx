import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlarmClock,
  AlertTriangle,
  Archive,
  ArrowRight,
  ArchiveRestore,
  CheckCheck,
  Download,
  Flag,
  Forward,
  History,
  Lock,
  Paperclip,
  Pencil,
  Reply,
  Star,
  Trash2,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import { Avatar, Button, Card, Label, Skeleton, SkeletonRegion } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { EMPTY_RICH, RichEditor, RichText } from '../../shared/ui/RichText';
import { FileDrop } from '../../shared/ui/FileDrop';
import type { Rich } from '../../shared/lib/richtext';
import { ApiError, toUserMessage } from '../../shared/api';
import { useAuth } from '../auth/AuthContext';
import { ApprovalPanel, ReplyIsNotDecision, ThreadApprovals } from '../approvals/components';
import {
  correspondenceApi,
  PRIORITY_LABELS,
  type AttachmentMeta,
  type CorrespondenceContent,
  type CorrespondenceDetail,
  type ReplyDraft,
  type Participant,
  type Priority,
} from './api';
import {
  ArchiveNotice,
  ClassificationBadge,
  PrivacyNote,
  PriorityBadge,
  RecipientPicker,
  formatDate,
  formatDay,
  useDirectory,
} from './components';
import { downloadAttachment, formatBytes } from './content';
import { replyToCorrespondence, uploadAll } from './service';
import { FocusToggle } from '../mail/panes';
import { ConversationTasks, TaskOrderButton } from '../task-orders/components';

const EVENT_LABELS: Record<string, string> = {
  created: 'أُنشئت',
  sent: 'أُرسلت',
  read: 'قُرئت',
  replied: 'رُدّ عليها',
  forwarded: 'أُحيلت',
  closed: 'أُغلقت',
};

function ParticipantsLine({ label, people, showReceipts }: { label: string; people: Participant[]; showReceipts: boolean }) {
  if (people.length === 0) return null;
  return (
    <p className="text-sm text-gray-600">
      <span className="text-gray-500">{label}: </span>
      {people.map((p, i) => (
        <span key={p.user.id}>
          {i > 0 && '، '}
          {p.user.full_name}
          {showReceipts &&
            (p.read_at ? (
              <CheckCheck className="ms-1 inline h-3.5 w-3.5 text-emerald-600" aria-label={`قُرئت ${formatDate(p.read_at)}`} />
            ) : null)}
        </span>
      ))}
    </p>
  );
}

export function AttachmentRow({ meta }: { meta: AttachmentMeta }) {
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const download = async () => {
    setState('busy');
    setError(null);
    try {
      await downloadAttachment(meta);
      setState('idle');
    } catch (err) {
      setState('error');
      setError(toUserMessage(err, 'تعذر تنزيل المرفق'));
    }
  };
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        <Paperclip className="h-4 w-4 shrink-0 text-gray-400" />
        <span className="truncate">{meta.name}</span>
        <span className="shrink-0 text-xs text-gray-400">{formatBytes(meta.size)}</span>
      </span>
      <span className="flex items-center gap-2">
        {error && <span className="text-xs text-red-600">{error}</span>}
        <Button type="button" size="sm" variant="outline" loading={state === 'busy'} onClick={() => void download()}>
          <Download className="h-4 w-4" />
          تنزيل
        </Button>
      </span>
    </li>
  );
}

function ContentView({ content }: { content: CorrespondenceContent | null }) {
  if (!content) {
    return (
      <div className="flex items-start gap-2 rounded-lg bg-gray-50 p-4 text-sm text-gray-600">
        <Lock className="mt-0.5 h-4 w-4 shrink-0" />
        تعذر عرض محتوى هذه الرسالة.
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {/* نص صريح فقط — لا HTML ولا dangerouslySetInnerHTML (حماية XSS، §21) */}
      <RichText className="text-sm leading-7 text-gray-800" text={content.body || '—'} marks={content.body ? content.marks : []} />
      {content.forwarded && (
        <div className="rounded-lg border-s-4 border-gray-300 bg-gray-50 p-4 text-sm">
          <p className="mb-2 text-xs text-gray-500">
            مراسلة محالة <span dir="ltr">{content.forwarded.reference_number}</span> — من {content.forwarded.sender_name} —{' '}
            {formatDate(content.forwarded.sent_at)}
          </p>
          <p className="font-medium text-gray-800">{content.forwarded.subject}</p>
          <RichText className="mt-1 text-gray-700" text={content.forwarded.body} marks={content.forwarded.marks} />
        </div>
      )}
      {content.attachments.length > 0 && (
        <div>
          <h4 className="mb-2 text-sm font-medium text-gray-700">المرفقات ({content.attachments.length})</h4>
          <ul className="space-y-2">
            {content.attachments.map((a) => (
              <AttachmentRow key={a.id} meta={a} />
            ))}
          </ul>
          <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            لا تفتح ملفات تنفيذية أو غير متوقعة، وافحص الملفات بمضاد الفيروسات قبل فتحها.
          </p>
        </div>
      )}
    </div>
  );
}

function messagesCount(n: number): string {
  return n === 1 ? 'رسالة واحدة' : n === 2 ? 'رسالتان' : n <= 10 ? `${n} رسائل` : `${n} رسالة`;
}

const REPLY_AUTOSAVE_MS = 2000;

function ReplyBox({
  detail,
  draft,
  onSent,
  onCancel,
}: {
  detail: CorrespondenceDetail;
  /** مسودة الرد المحفوظة (لو فيه): الصندوق يفتح عليها. */
  draft: ReplyDraft | null;
  onSent: (id: string) => void;
  onCancel: () => void;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: directory } = useDirectory();
  const [rich, setRich] = useState<Rich>(draft ? { text: draft.body, marks: draft.marks } : EMPTY_RICH);
  const body = rich.text;
  const [priority, setPriority] = useState<Priority>(draft?.priority ?? 'normal');
  const [files, setFiles] = useState<File[]>([]);
  // مرفقات اترفعت مع حفظ المسودة.
  const [saved, setSaved] = useState<AttachmentMeta[]>(draft?.attachments ?? []);
  const addFiles = (list: File[]) => setFiles((prev) => [...prev, ...list].slice(0, 20));
  const subjectBase = detail.content?.subject || `المراسلة ${detail.reference_number}`;
  const [error, setError] = useState<string | null>(null);

  // نفس اختيار الخادم الافتراضي (رد على الجميع): المرسل في «إلى» والباقون نسخة؛
  // ومتابعة مراسلتي = نفس «إلى» و«نسخة». ثم يعدّلها المستخدم: يضيف أو يحذف.
  const initial = useMemo(() => {
    const me = String(user?.id ?? '');
    const people = detail.participants.filter((p) => (p.kind === 'to' || p.kind === 'cc') && p.user.id !== me);
    if (detail.sender.id !== me) {
      return {
        to: [detail.sender.id],
        cc: people.filter((p) => p.user.id !== detail.sender.id).map((p) => p.user.id),
      };
    }
    return {
      to: people.filter((p) => p.kind === 'to').map((p) => p.user.id),
      cc: people.filter((p) => p.kind === 'cc').map((p) => p.user.id),
    };
  }, [detail, user]);
  const [to, setTo] = useState<string[]>(draft ? draft.to_user_ids : initial.to);
  const [cc, setCc] = useState<string[]>(draft ? draft.cc_user_ids : initial.cc);
  // من المستلمين من لم تصله رسائل أسبق في المحادثة: يختار المرسل لكل واحد هل يراها.
  const [history, setHistory] = useState<string[]>(draft?.history_user_ids ?? []);
  const newcomers = [...to, ...cc]
    .map((id) => ({ id, missing: detail.thread_items.filter((it) => !it.reader_ids.includes(id)).length }))
    .filter((n) => n.missing > 0);
  const nameOf = (id: string) => directory?.find((u) => String(u.id) === id)?.full_name ?? 'المستلم';
  // من أُرشف حسابه لا يُقترح (الخادم يرفض المعطّل).
  useEffect(() => {
    if (!directory) return;
    const active = new Set(directory.map((u) => String(u.id)));
    setTo((v) => v.filter((id) => active.has(id)));
    setCc((v) => v.filter((id) => active.has(id)));
  }, [directory]);

  const replySubject = subjectBase.startsWith('رد:') ? subjectBase : `رد: ${subjectBase}`;
  const chosenHistory = newcomers.map((n) => n.id).filter((id) => history.includes(id));

  // الحفظ التلقائي (2027-01-02): بعد ثانيتين من آخر تعديل، وفورًا لو الصندوق اتقفل أو الصفحة اتغيرت.
  const detailId = detail.id;
  const [autosave, setAutosave] = useState<{ state: 'saving' | 'saved' | 'failed'; at?: Date } | null>(
    draft ? { state: 'saved', at: new Date(draft.updated_at) } : null,
  );
  const hasDraft = useRef(Boolean(draft));
  const chain = useRef<Promise<void>>(Promise.resolve());
  const busy = useRef(false);
  const closed = useRef(false);
  const sig = JSON.stringify([
    to, cc, chosenHistory, priority, rich.text, rich.marks,
    [...saved.map((a) => `${a.name}:${a.size}`), ...files.map((f) => `${f.name}:${f.size}`)],
  ]);
  const lastSig = useRef(sig);
  const hasContent = Boolean(body.trim() || files.length || saved.length);
  const latest = useRef({ sig, hasContent, to, cc, chosenHistory, priority, rich, saved, files, replySubject });
  latest.current = { sig, hasContent, to, cc, chosenHistory, priority, rich, saved, files, replySubject };

  const remember = (d: ReplyDraft | null) => {
    queryClient.setQueryData(['reply-draft', detailId], d);
    queryClient.setQueryData<CorrespondenceDetail>(['correspondence', detailId], (old) => (old ? { ...old, reply_draft: Boolean(d) } : old));
  };

  const persist = (): Promise<void> => {
    const run = async () => {
      const inp = latest.current;
      if (closed.current || busy.current || inp.sig === lastSig.current) return;
      if (!inp.hasContent) {
        // اتمسح كل اللي اتكتب: المسودة تتمسح.
        if (hasDraft.current) {
          await correspondenceApi.discardReplyDraft(detailId).catch(() => undefined);
          hasDraft.current = false;
          remember(null);
        }
        lastSig.current = inp.sig;
        setAutosave(null);
        return;
      }
      setAutosave({ state: 'saving' });
      try {
        const uploaded = inp.files.length ? await uploadAll(inp.files) : [];
        const d = await correspondenceApi.saveReplyDraft(detailId, {
          subject: inp.replySubject,
          body: inp.rich.text,
          marks: inp.rich.marks,
          to_user_ids: inp.to,
          cc_user_ids: inp.cc,
          history_user_ids: inp.chosenHistory,
          priority: inp.priority,
          attachment_ids: [...inp.saved, ...uploaded].map((a) => a.id),
        });
        if (inp.files.length) {
          setFiles((prev) => prev.filter((f) => !inp.files.includes(f)));
          setSaved((prev) => [...prev, ...uploaded]);
        }
        hasDraft.current = true;
        lastSig.current = inp.sig;
        remember(d);
        setAutosave({ state: 'saved', at: new Date() });
      } catch {
        setAutosave({ state: 'failed' });
      }
    };
    chain.current = chain.current.then(run);
    return chain.current;
  };

  useEffect(() => {
    if (closed.current || sig === lastSig.current) return;
    const timer = window.setTimeout(() => void persist(), REPLY_AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  useEffect(() => {
    const pending = () => !closed.current && latest.current.sig !== lastSig.current && (hasDraft.current || latest.current.hasContent);
    const warn = (e: BeforeUnloadEvent) => {
      if (!pending()) return;
      void persist();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      if (pending()) void persist();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // «تجاهل»: المسودة تتمسح والصندوق يتقفل.
  const discardReply = async () => {
    closed.current = true;
    await chain.current;
    if (hasDraft.current) {
      await correspondenceApi.discardReplyDraft(detailId).catch(() => undefined);
      hasDraft.current = false;
      remember(null);
    }
    onCancel();
  };

  const mutation = useMutation({
    mutationFn: async () => {
      busy.current = true;
      await chain.current; // حفظ جارٍ يخلص الأول
      return replyToCorrespondence(detail, {
        subject: replySubject,
        body,
        marks: rich.marks,
        priority,
        dueDate: null,
        files,
        attachments: saved,
        to,
        cc,
        history: chosenHistory,
      });
    },
    onSuccess: (sent) => {
      closed.current = true; // الخادم مسح المسودة مع الإرسال
      hasDraft.current = false;
      remember(null);
      onSent(sent.id);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر إرسال الرد')),
    onSettled: () => {
      busy.current = false;
    },
  });
  return (
    <FileDrop onFiles={addFiles} testId="reply-drop">
    <Card id="reply-box" className="space-y-3 p-5">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
          <Reply className="h-4 w-4" />
          رد
        </h3>
        <button type="button" onClick={onCancel} className="rounded p-1 text-gray-500 hover:bg-gray-100" aria-label="إغلاق الرد (يفضل محفوظ في المسودة)" title="إغلاق — الرد يفضل محفوظ">
          <X className="h-4 w-4" />
        </button>
      </div>
      <ReplyIsNotDecision detail={detail} />
      <div className="space-y-2" data-testid="reply-recipients">
        <RecipientPicker id="reply-to" label="إلى" value={to} onChange={setTo} exclude={cc} inline />
        <RecipientPicker id="reply-cc" label="نسخة" value={cc} onChange={setCc} exclude={to} inline />
        {newcomers.length === 0 ? (
          <p className="text-xs text-gray-500">من تضيفه هنا يرى هذا الرد وما بعده فقط، إلا إذا اخترت أن يرى الرسائل السابقة.</p>
        ) : (
          <fieldset className="space-y-1.5 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm" data-testid="reply-history">
            <legend className="px-1 text-xs text-gray-600">يرى هذا الرد وما بعده فقط، إلا إذا اخترت له:</legend>
            {newcomers.map((n) => (
              <label key={n.id} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1 accent-primary-600"
                  checked={history.includes(n.id)}
                  onChange={(e) => setHistory((v) => (e.target.checked ? [...v, n.id] : v.filter((x) => x !== n.id)))}
                />
                <span>
                  <span className="font-medium text-gray-900">{nameOf(n.id)}</span> يرى الرسائل السابقة أيضًا (
                  {messagesCount(n.missing)})
                </span>
              </label>
            ))}
            {newcomers.some((n) => history.includes(n.id)) && (
              <p className="text-xs text-amber-800">
                سيقرأ ما سبق مما تقرؤه أنت، بمرفقاته وأي طلب اعتماد عليه وملاحظاته، ولا يمكن التراجع بعد الإرسال.
              </p>
            )}
          </fieldset>
        )}
      </div>
      <RichEditor
        value={rich}
        onChange={setRich}
        autoFocus
        ariaLabel="نص الرد"
        className="min-h-[9rem] rounded-lg border border-gray-300 text-sm leading-7 focus-within:border-primary-500 focus-within:ring-2 focus-within:ring-primary-100"
      />
      {saved.length + files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" data-testid="reply-files">
          {saved.map((a) => (
            <li key={a.id} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-700">
              <Paperclip className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{a.name}</span>
              <span className="shrink-0 text-gray-400">{formatBytes(a.size)}</span>
              <button type="button" onClick={() => setSaved((v) => v.filter((x) => x.id !== a.id))} className="rounded p-0.5 text-gray-500 hover:bg-gray-200" aria-label={`إزالة ${a.name}`}>
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-700">
              <Paperclip className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 text-gray-400">{formatBytes(f.size)}</span>
              <button type="button" onClick={() => setFiles((v) => v.filter((_, j) => j !== i))} className="rounded p-0.5 text-gray-500 hover:bg-gray-200" aria-label={`إزالة ${f.name}`}>
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Label htmlFor="reply-priority" className="mb-0">
            الأولوية
          </Label>
          <select
            id="reply-priority"
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            className="h-9 rounded-lg border border-gray-300 bg-white px-2 text-sm"
          >
            {(Object.keys(PRIORITY_LABELS) as Priority[]).map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-primary-700">
            <Paperclip className="h-4 w-4" />
            {saved.length + files.length > 0 ? `${saved.length + files.length} مرفق` : 'إرفاق'}
            <input type="file" multiple className="hidden" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {autosave && (
            <span
              className={cn('text-xs', autosave.state === 'failed' ? 'text-amber-700' : 'text-gray-500')}
              aria-live="polite"
              data-testid="reply-autosave"
              data-state={autosave.state}
            >
              {autosave.state === 'saving'
                ? 'جارٍ الحفظ…'
                : autosave.state === 'saved'
                  ? `محفوظ في المسودة ${autosave.at?.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) ?? ''}`
                  : 'تعذر الحفظ التلقائي — هيتعاد مع أي تعديل'}
            </span>
          )}
          {(hasContent || autosave) && (
            <Button variant="ghost" size="sm" onClick={() => void discardReply()} disabled={mutation.isPending} data-testid="reply-discard">
              <Trash2 className="h-4 w-4" />
              تجاهل
            </Button>
          )}
          <Button onClick={() => mutation.mutate()} loading={mutation.isPending} loadingText="جارٍ إرسال الرد…" disabled={!body.trim() || to.length === 0} data-testid="reply-send">
            إرسال الرد
          </Button>
        </div>
      </div>
      {detail.classification === 'institutional_archive_eligible' && <ArchiveNotice />}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Card>
    </FileDrop>
  );
}

/** «رد: رد: الموضوع» ← «الموضوع» — عنوان المحادثة كما في Outlook. */
function conversationSubject(subject: string): string {
  return subject.replace(/^(\s*(رد|RE|Re|إحالة|FW|Fw)\s*:\s*)+/, '').trim() || subject;
}

/**
 * عرض المحادثة بأسلوب Outlook: كل رسائل الخيط تحت بعضها (الأحدث أولًا)، المفتوحة
 * تلقائيًا: الأحدث والمختارة وغير المقروءة؛ والباقي سطر مختصر يتوسع بنقرة.
 */
function Conversation({
  detail,
  names,
  isSender,
  onSubject,
}: {
  detail: CorrespondenceDetail;
  names: Map<string, string>;
  isSender: boolean;
  onSubject: (subject: string) => void;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const items = useMemo(() => [...detail.thread_items].reverse(), [detail.thread_items]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // إعادة الضبط عند تغيّر المحادثة أو وصول رد جديد فقط (لا عند كل إعادة جلب).
  const itemsKey = items.map((it) => it.id).join(',');
  useEffect(() => {
    const open = new Set<string>([detail.id]);
    if (items[0]) open.add(items[0].id);
    for (const it of items) if (it.unread) open.add(it.id);
    setExpanded(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.id, itemsKey]);

  // عنوان المحادثة من أقدم رسالة.
  useEffect(() => {
    const oldest = detail.thread_items[0];
    if (oldest) onSubject(conversationSubject(oldest.subject));
  }, [detail.thread_items, onSubject]);

  // المعروض مفتوحًا يُعلَّم مقروءًا (الخادم يتجاهل المقروء ورسائلي أنا).
  useEffect(() => {
    const toMark = items.filter((it) => it.unread && expanded.has(it.id) && it.id !== detail.id && it.sender_id !== String(user?.id));
    if (toMark.length === 0) return;
    void Promise.all(toMark.map((it) => correspondenceApi.markRead(it.id).catch(() => undefined))).then(() => {
      void queryClient.invalidateQueries({ queryKey: ['correspondences'] });
      void queryClient.invalidateQueries({ queryKey: ['correspondence-counts'] });
    });
  }, [items, expanded, detail.id, user?.id, queryClient]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const to = detail.participants.filter((p) => p.kind === 'to');
  const cc = detail.participants.filter((p) => p.kind === 'cc');

  return (
    <div className="space-y-3" aria-label="رسائل المحادثة">
      {items.length > 2 && (
        <div className="flex justify-end gap-3 text-xs">
          <button type="button" className="text-primary-700 hover:underline" onClick={() => setExpanded(new Set(items.map((i) => i.id)))}>
            توسيع الكل
          </button>
          <button type="button" className="text-primary-700 hover:underline" onClick={() => setExpanded(new Set([items[0].id]))}>
            طيّ الكل
          </button>
        </div>
      )}
      {items.map((item) => {
        const isOpen = expanded.has(item.id);
        const sender = names.get(item.sender_id) ?? 'مشارك';
        const current = item.id === detail.id;
        return (
          <article
            key={item.id}
            className={cn(
              'rounded-lg border bg-white shadow-sm',
              current ? 'border-primary-200' : 'border-gray-200',
              item.unread && 'border-s-4 border-s-primary-600',
            )}
          >
            <button
              type="button"
              onClick={() => toggle(item.id)}
              aria-expanded={isOpen}
              className="flex w-full items-start gap-3 px-5 py-3 text-start"
            >
              <Avatar name={sender} size={isOpen ? 'lg' : 'md'} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="min-w-0">
                    <span className={cn('text-gray-900', item.unread ? 'font-bold' : 'font-semibold')}>{sender}</span>
                    {isOpen && detail.people_roles?.[item.sender_id] && (
                      <span className="block text-xs text-gray-500" data-testid="sender-role">
                        {detail.people_roles[item.sender_id]}
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-2 text-xs text-gray-500">
                    <span dir="ltr" className="font-mono">
                      {item.reference_number}
                    </span>
                    {formatDate(item.sent_at)}
                  </span>
                </div>
                {!isOpen && (
                  <p className="truncate text-sm text-gray-500">
                    {item.body.replace(/\s+/g, ' ').slice(0, 160) || item.subject}
                  </p>
                )}
                {isOpen && current && (
                  <>
                    <ParticipantsLine label="إلى" people={to} showReceipts={isSender} />
                    <ParticipantsLine label="نسخة" people={cc} showReceipts={isSender} />
                    {detail.due_date && <p className="text-xs text-gray-500">الاستحقاق {formatDay(detail.due_date)}</p>}
                  </>
                )}
              </div>
            </button>
            {isOpen && (
              <div className="border-t border-gray-100 px-5 pb-5 pt-4">
                <ContentView
                  content={{ subject: item.subject, body: item.body, marks: item.marks, attachments: item.attachments, forwarded: item.forwarded }}
                />
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function Details({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  // المجلد الحالي في البريد (/mail/:folder/:id) — الإحالة تُكتب في لوحة القراءة نفسها.
  const { folder: folderSlug } = useParams<{ folder?: string }>();
  const queryClient = useQueryClient();
  const [showEvents, setShowEvents] = useState(false);
  const [replying, setReplying] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [threadSubject, setThreadSubject] = useState<string | null>(null);

  const { data: detail, isLoading, error, refetch } = useQuery({
    queryKey: ['correspondence', id],
    queryFn: () => correspondenceApi.get(id),
  });
  // «مسودة الرد»: لو فيه رد محفوظ، الصندوق يفتح عليه.
  const { data: replyDraft } = useQuery({
    queryKey: ['reply-draft', id],
    queryFn: () => correspondenceApi.replyDraft(id),
    enabled: Boolean(detail?.reply_draft),
    staleTime: Infinity,
  });
  const reopened = useRef(false);
  // أول فتح للمراسلة بس: بعد كده الإغلاق يفضل إغلاق.
  useEffect(() => {
    if (reopened.current || !detail) return;
    if (!detail.reply_draft || detail.status !== 'sent') {
      reopened.current = true;
      return;
    }
    if (replyDraft) {
      reopened.current = true;
      setReplying(true);
    }
  }, [detail, replyDraft]);
  const { data: events } = useQuery({
    queryKey: ['correspondence-events', id],
    queryFn: () => correspondenceApi.events(id),
    enabled: showEvents,
  });

  const isSender = detail?.sender.id === String(user?.id);
  useEffect(() => {
    if (detail && !isSender && !detail.read_at && detail.status !== 'draft') {
      correspondenceApi
        .markRead(detail.id)
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['correspondences'] });
          void queryClient.invalidateQueries({ queryKey: ['correspondence-counts'] });
        })
        .catch(() => undefined);
    }
  }, [detail, isSender, queryClient]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['correspondence', id] });
    void queryClient.invalidateQueries({ queryKey: ['correspondences'] });
    void queryClient.invalidateQueries({ queryKey: ['correspondence-counts'] });
    void queryClient.invalidateQueries({ queryKey: ['home'] });
  };
  const flags = useMutation({
    mutationFn: (f: { archived?: boolean; important?: boolean; no_reply?: boolean; follow_up?: boolean }) => correspondenceApi.setFlags(id, f),
    onSuccess: refresh,
  });
  const close = useMutation({ mutationFn: () => correspondenceApi.close(id), onSuccess: refresh });
  const discard = useMutation({
    mutationFn: () => correspondenceApi.discard(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['correspondences'] });
      navigate('/mail/drafts', { replace: true });
    },
  });

  const names = useMemo(() => {
    const map = new Map<string, string>();
    if (detail) {
      map.set(detail.sender.id, detail.sender.full_name);
      for (const p of detail.participants) map.set(p.user.id, p.user.full_name);
    }
    return map;
  }, [detail]);

  if (isLoading) {
    // نفس شكل المراسلة: شريط الأوامر، العنوان، المرسل، ثم النص.
    return (
      <SkeletonRegion label="المراسلة" className={cn(embedded ? 'space-y-4 px-3 pb-8 md:px-6' : 'mx-auto max-w-4xl space-y-4')}>
        <div className="flex gap-2 border-b border-gray-200 py-2.5">
          {['w-14', 'w-16', 'w-12'].map((w) => <Skeleton key={w} className={cn('h-6', w)} />)}
        </div>
        <Skeleton className="h-6 w-2/3" />
        <div className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
        <Card className="space-y-2.5 p-5">
          {['w-full', 'w-11/12', 'w-full', 'w-4/5', 'w-2/3'].map((w, i) => <Skeleton key={i} className={cn('h-3.5', w)} />)}
        </Card>
      </SkeletonRegion>
    );
  }
  if (error || !detail) {
    const missing = error instanceof ApiError && (error.status === 403 || error.status === 404);
    return (
      <Card className="mx-auto mt-10 max-w-md space-y-3 p-8 text-center text-sm text-gray-600" role="alert">
        <p>{toUserMessage(error, 'لا تملك صلاحية الاطلاع على هذه المراسلة أو أنها غير موجودة')}</p>
        {error && !missing && (
          <Button size="sm" variant="outline" onClick={() => void refetch()} data-testid="load-retry">
            إعادة المحاولة
          </Button>
        )}
      </Card>
    );
  }

  const subject = detail.content?.subject ?? null;
  const to = detail.participants.filter((p) => p.kind === 'to');
  const cc = detail.participants.filter((p) => p.kind === 'cc');
  const canReply = detail.status === 'sent';
  const canForward = detail.status !== 'draft';

  const toolbarButton =
    'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-40';

  return (
    <div className={cn('ui-fade', embedded ? 'space-y-4 px-3 pb-8 md:px-6' : 'mx-auto max-w-4xl space-y-4')}>
      {/* شريط الأوامر — أسلوب Outlook */}
      <div className={cn('flex flex-wrap items-center gap-1 border-b border-gray-200 bg-white py-1.5', embedded ? 'sticky top-0 z-10 -mx-3 px-2 md:-mx-6 md:px-4' : 'rounded-t-xl px-2')}>
        {embedded && (
          <button
            type="button"
            className={cn(toolbarButton, 'md:hidden')}
            onClick={() => navigate(`/mail/${folderSlug ?? 'inbox'}`)}
            aria-label="رجوع للقائمة"
          >
            <ArrowRight className="h-5 w-5" />
          </button>
        )}
        {embedded && <FocusToggle className="order-last ms-auto items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-gray-700 hover:bg-gray-100" />}
        {canReply && (
          <button
            type="button"
            className={toolbarButton}
            onClick={() => {
              setReplying(true);
              requestAnimationFrame(() => document.getElementById('reply-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
            }}
          >
            <Reply className="h-4 w-4 text-primary-600" />
            رد
          </button>
        )}
        {canForward && (
          <button type="button" className={toolbarButton} onClick={() => navigate(`/mail/${folderSlug ?? 'inbox'}/compose?forward=${detail.id}`)}>
            <Forward className="h-4 w-4 text-primary-600" />
            إحالة
          </button>
        )}
        {detail.status !== 'draft' && (
          <>
            <button type="button" className={toolbarButton} onClick={() => flags.mutate({ archived: !detail.archived })}>
              {detail.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              {detail.archived ? 'إلغاء الأرشفة' : 'أرشفة'}
            </button>
            <button
              type="button"
              className={toolbarButton}
              onClick={() => flags.mutate({ important: !detail.is_important })}
              aria-label={detail.is_important ? 'إزالة من المهمة' : 'تعليم كمهمة'}
            >
              <Star className={cn('h-4 w-4', detail.is_important && 'fill-amber-400 text-amber-400')} />
              {detail.is_important ? 'مهمة' : 'تعليم كمهمة'}
            </button>
            <button
              type="button"
              className={toolbarButton}
              onClick={() => flags.mutate({ follow_up: !detail.follow_up })}
              disabled={flags.isPending}
              data-testid="follow-up-toggle"
              title={detail.follow_up ? 'إزالة تظليل «للمراجعة»' : 'تظليل شخصي لإعادة القراءة — لا يغيّر «مقروء/غير مقروء»'}
            >
              <Flag className={cn('h-4 w-4', detail.follow_up ? 'fill-amber-400 text-amber-500' : 'text-gray-500')} />
              {detail.follow_up ? 'للمراجعة ✓' : 'للمراجعة'}
            </button>
            {detail.my_kind === 'to' && detail.status === 'sent' && (
              <button
                type="button"
                className={toolbarButton}
                onClick={() => flags.mutate({ no_reply: !detail.no_reply })}
                disabled={flags.isPending}
                data-testid="no-reply-toggle"
                title={detail.no_reply ? 'ترجع إلى «بانتظار ردي»' : 'تخرج من «بانتظار ردي» والمتأخر وتتوقف تذكيراتها، وتبقى في الوارد'}
              >
                {detail.no_reply ? <Undo2 className="h-4 w-4" /> : <CheckCheck className="h-4 w-4 text-emerald-600" />}
                {detail.no_reply ? 'تحتاج رد' : 'لا تحتاج رد'}
              </button>
            )}
          </>
        )}
        {detail.status !== 'draft' && (
          <button
            type="button"
            className={toolbarButton}
            onClick={() => navigate(`/reminders?new=1&from=correspondence&id=${detail.id}`)}
            title={isSender ? 'تنبيه قبل الموعد يصل لكل مستلمي الرسالة' : 'تنبيه لك قبل الموعد'}
            data-testid="reminder-from-mail"
          >
            <AlarmClock className="h-4 w-4 text-violet-600" />
            تذكير بموعد
          </button>
        )}
        {detail.status !== 'draft' && <TaskOrderButton onClick={() => setOrdering(true)} className={toolbarButton} />}
        {isSender && detail.status === 'sent' && (
          <button type="button" className={toolbarButton} onClick={() => close.mutate()} disabled={close.isPending}>
            <XCircle className="h-4 w-4" />
            إغلاق المعاملة
          </button>
        )}
        {isSender && detail.status === 'draft' && (
          <button type="button" className={toolbarButton} onClick={() => navigate(`/mail/drafts/compose?draft=${detail.id}`)}>
            <Pencil className="h-4 w-4 text-primary-600" />
            تحرير وإرسال
          </button>
        )}
        {isSender && detail.status === 'draft' && (
          <button type="button" className={cn(toolbarButton, 'text-red-600')} onClick={() => discard.mutate()} disabled={discard.isPending}>
            <Trash2 className="h-4 w-4" />
            حذف
          </button>
        )}
      </div>

      <div className="space-y-2">
        <h2 className="break-words text-xl font-semibold text-gray-900">
          {threadSubject ?? (subject ? conversationSubject(subject) : null) ?? '(بلا عنوان)'}
        </h2>
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
          {detail.thread_items.length > 1 && (
            <span className="rounded-full bg-gray-100 px-2 py-0.5">{detail.thread_items.length} رسائل</span>
          )}
          <PriorityBadge priority={detail.priority} />
          <ClassificationBadge classification={detail.classification} />
          {detail.status === 'closed' && <span className="rounded-full bg-gray-100 px-2 py-0.5">مغلقة</span>}
          {detail.is_forward && detail.forwarded_from_reference && (
            <span>
              إحالة من <span dir="ltr">{detail.forwarded_from_reference}</span>
            </span>
          )}
        </div>
      </div>

      <ThreadApprovals detail={detail} />
      {detail.status !== 'draft' && <ConversationTasks sourceId={detail.id} ordering={ordering} onClose={() => setOrdering(false)} />}

      {canReply && replying && (!detail.reply_draft || replyDraft !== undefined) && (
        <ReplyBox
          key={detail.thread_items.length}
          detail={detail}
          draft={detail.reply_draft ? replyDraft ?? null : null}
          onCancel={() => setReplying(false)}
          onSent={() => {
            // الرد يظهر أعلى المحادثة نفسها — لا ننتقل لمجلد آخر.
            setReplying(false);
            refresh();
          }}
        />
      )}

      {detail.thread_items.length > 0 ? (
        <Conversation detail={detail} names={names} isSender={isSender} onSubject={setThreadSubject} />
      ) : (
        <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
          <div className="flex items-start gap-3 border-b border-gray-100 pb-4">
            <Avatar name={detail.sender.full_name || detail.sender.username} size="lg" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="min-w-0">
                  <span className="font-semibold text-gray-900">{detail.sender.full_name}</span>
                  {detail.people_roles?.[detail.sender.id] && (
                    <span className="block text-xs text-gray-500">{detail.people_roles[detail.sender.id]}</span>
                  )}
                </span>
                <span className="text-xs text-gray-500">
                  {detail.sent_at ? formatDate(detail.sent_at) : `أُنشئت ${formatDate(detail.created_at)}`}
                </span>
              </div>
              <ParticipantsLine label="إلى" people={to} showReceipts={isSender} />
              <ParticipantsLine label="نسخة" people={cc} showReceipts={isSender} />
              <p className="text-xs text-gray-500">مسودة — بلا رقم (لم تُرسل)</p>
            </div>
          </div>
          <ContentView content={detail.content} />
        </div>
      )}
      <PrivacyNote />

      <ApprovalPanel detail={detail} isSender={isSender} />

      <Card className="p-5">
        <button
          type="button"
          onClick={() => setShowEvents((v) => !v)}
          className="flex items-center gap-2 text-sm font-semibold text-gray-900"
        >
          <History className="h-4 w-4" />
          السجل الزمني
        </button>
        {showEvents && (
          <ol className="mt-3 space-y-1 text-sm text-gray-600">
            {(events ?? []).map((e, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span>
                  {EVENT_LABELS[e.event_type] ?? e.event_type}
                  {e.actor && ` — ${e.actor.full_name}`}
                </span>
                <span className="text-xs text-gray-400">{formatDate(e.created_at)}</span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

export function DetailsPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <Details key={id} id={id} /> : null;
}
