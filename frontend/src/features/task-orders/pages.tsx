/** «تكليفات المهام»: ما كلّفتُ به أو كُلّفتُ به، وصفحة التكليف (تأكيد، قرار بعد انتهاء الوقت، نقل لموظف آخر)، وإعداداته. */
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Download, HelpCircle, ListPlus, MessageSquare, Paperclip, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { FileDrop } from '../../shared/ui/FileDrop';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker, formatDate } from '../correspondence/components';
import { downloadAttachment } from '../correspondence/content';
import type { AttachmentMeta } from '../correspondence/api';
import { useAuth } from '../auth/AuthContext';
import { ConfirmButton, TaskStatusPill, useTaskOrderMeta } from './components';
import {
  decisionText,
  DECISION_LABEL,
  DISCUSSION_KINDS,
  EVENT_LABEL,
  taskOrdersApi,
  type TaskDecision,
  type TaskOrder,
  type TaskOrderSettings,
} from './api';

const FILTERS: Array<[string, string]> = [
  ['', 'الكل'],
  ['open', 'بانتظار الإنشاء'],
  ['late', 'لم يتفاعل'],
  ['created', 'أُنشئت'],
];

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

export function TaskOrdersPage() {
  const [filter, setFilter] = useState('');
  const { data, isLoading, error } = useQuery({ queryKey: ['task-orders', 'list', filter], queryFn: () => taskOrdersApi.list(filter) });
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center gap-2">
        <Link to="/approvals" className="text-gray-500 hover:text-gray-800" aria-label="الموافقات">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="text-lg font-semibold text-gray-900">تكليفات المهام</h2>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map(([k, label]) => (
          <Chip key={k} active={filter === k} onClick={() => setFilter(k)}>
            {label}
          </Chip>
        ))}
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر التحميل')}</p>
      ) : !data?.length ? (
        <EmptyState icon={ListPlus} title="لا تكليفات" />
      ) : (
        <Card className="divide-y divide-gray-100 overflow-hidden">
          {data.map((o) => (
            <Link key={o.id} to={`/task-orders/${o.id}`} className="block px-4 py-3 hover:bg-gray-50" data-testid="to-row">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-gray-900">{o.title || '(بلا عنوان)'}</span>
                <span className="flex flex-wrap items-center gap-1.5">
                  {o.question_waiting === 'me' && (
                    <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800" data-testid="to-question-badge">
                      استفسار بانتظار ردك
                    </span>
                  )}
                  <TaskStatusPill o={o} />
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                <span>من {o.ordered_by.full_name}</span>
                <span>ينشئها {o.assignee.full_name}</span>
                {o.performer && <span>ينجزها {o.performer.full_name}</span>}
                <span>{formatDate(o.created_at)}</span>
              </div>
            </Link>
          ))}
        </Card>
      )}
    </div>
  );
}

function DecidePanel({ o, onDone }: { o: TaskOrder; onDone: (x: TaskOrder) => void }) {
  const [decision, setDecision] = useState<TaskDecision>('guidance');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const needsAmount = decision === 'deduction' || decision === 'extension';
  const act = useMutation({
    mutationFn: () => taskOrdersApi.decide(o.id, { decision, amount: needsAmount ? Number(amount) : null, note }),
    onSuccess: (x) => {
      setNote('');
      setAmount('');
      onDone(x);
    },
  });
  return (
    <Card className="space-y-3 border-red-200 p-4" data-testid="to-decide-panel">
      <p className="flex items-center gap-2 text-sm font-medium text-gray-900">
        <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
        {o.assignee.full_name} كلّفته بإنشاء المهمة ولم يتفاعل حتى الآن — قرارك
      </p>
      <div role="group" className="flex flex-wrap gap-1.5">
        {(Object.keys(DECISION_LABEL) as TaskDecision[]).map((k) => (
          <Chip
            key={k}
            active={decision === k}
            onClick={() => {
              setDecision(k);
              setAmount('');
            }}
          >
            {DECISION_LABEL[k]}
          </Chip>
        ))}
      </div>
      {needsAmount && (
        <div className="max-w-xs">
          <Label htmlFor="to-amount">{decision === 'deduction' ? 'عدد أيام الخصم' : 'المهلة الإضافية بساعات العمل'}</Label>
          <Input id="to-amount" type="number" min={1} max={decision === 'deduction' ? 30 : 200} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      )}
      <div>
        <Label htmlFor="to-decide-note">ملاحظة (اختياري)</Label>
        <textarea
          id="to-decide-note"
          rows={2}
          maxLength={4000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
        />
      </div>
      <p className="text-xs text-gray-500">يصل القرار للمكلَّف وحده ويُسجَّل هنا. الخصم يُسجَّل كقرار ولا يُنفَّذ على الراتب تلقائيًا.</p>
      {act.isError && <p className="text-sm text-red-600">{toUserMessage(act.error, 'تعذر الحفظ')}</p>}
      <div className="flex justify-end">
        <Button size="sm" variant="danger" disabled={needsAmount && !Number(amount)} loading={act.isPending} onClick={() => act.mutate()} data-testid="to-decide">
          تسجيل القرار
        </Button>
      </div>
    </Card>
  );
}

function ReassignPanel({ o }: { o: TaskOrder }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<string[]>([]);
  const act = useMutation({
    mutationFn: () => taskOrdersApi.reassign(o.id, to[0]),
    onSuccess: (x) => {
      void queryClient.invalidateQueries({ queryKey: ['task-orders'] });
      navigate(`/task-orders/${x.id}`, { replace: true });
    },
  });
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="to-reassign-open">
        تكليف شخص آخر بدلًا منه
      </Button>
    );
  }
  return (
    <Card className="space-y-3 p-4">
      <RecipientPicker id="to-reassign" label="من ينشئ المهمة بدلًا منه؟" value={to} exclude={[o.assignee.id]} onChange={(v) => setTo(v.slice(-1))} />
      <p className="text-xs text-gray-500">سيرى المحادثة كلها بمرفقاتها، ويبدأ له الوقت من جديد. لا يرى ما قررته على من قبله.</p>
      {act.isError && <p className="text-sm text-red-600">{toUserMessage(act.error, 'تعذر النقل')}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => setOpen(false)} disabled={act.isPending}>
          إلغاء
        </Button>
        <Button size="sm" disabled={!to.length} loading={act.isPending} onClick={() => act.mutate()} data-testid="to-reassign-send">
          نقل التكليف
        </Button>
      </div>
    </Card>
  );
}

/** «النقاش»: بين صاحب التكليف والمكلَّف فقط، قبل إنشاء المهمة وبعده. لا يوقف المهلة. */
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
      data-testid="to-message-file"
    >
      {busy ? <Spinner size="sm" /> : <Download className="h-3.5 w-3.5 shrink-0" />}
      <span className="truncate">{meta.name}</span>
    </button>
  );
}

const MAX_FILES = 5;

function Discussion({ o, onDone }: { o: TaskOrder; onDone: (x: TaskOrder) => void }) {
  const { user } = useAuth();
  const [text, setText] = useState('');
  const [question, setQuestion] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const iGave = String(user?.id ?? '') === o.ordered_by.id;
  const other = iGave ? o.assignee : o.ordered_by;
  const messages = (o.events ?? []).filter((e) => DISCUSSION_KINDS.includes(e.kind));
  const send = useMutation({
    mutationFn: () => taskOrdersApi.comment(o.id, text, question, files),
    onSuccess: (x) => {
      setText('');
      setQuestion(false);
      setFiles([]);
      onDone(x);
    },
  });
  if (!messages.length && !o.can_comment) return null;
  return (
    <Card className="space-y-3 p-4" data-testid="to-discussion">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
          <MessageSquare className="h-4 w-4 text-primary-700" />
          النقاش
        </h3>
        <p className="mt-0.5 text-xs text-gray-500">بينك وبين {other.full_name} فقط. لا يوقف المهلة.</p>
      </div>
      {o.question_waiting && (
        <p
          className="flex items-center gap-2 rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-900"
          data-testid="to-question-waiting"
          data-who={o.question_waiting}
        >
          <HelpCircle className="h-4 w-4 shrink-0" />
          {o.question_waiting === 'me' ? 'استفسار بانتظار ردك' : `بانتظار رد ${other.full_name} على استفسارك`}
        </p>
      )}
      {messages.length > 0 && (
        <ol className="space-y-2">
          {messages.map((e) => {
            const mine = e.actor?.id === String(user?.id ?? '');
            return (
              <li
                key={e.id}
                className={cn('max-w-[85%] rounded-xl px-3 py-2 text-sm', mine ? 'ms-auto bg-primary-50' : 'me-auto bg-gray-100')}
                data-testid="to-message"
                data-kind={e.kind}
              >
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-gray-500">
                  <span className="font-medium text-gray-800">{e.actor?.full_name}</span>
                  {e.kind === 'question' && <span className="rounded bg-violet-100 px-1.5 text-violet-800">استفسار</span>}
                  <span>{formatDate(e.created_at)}</span>
                </div>
                {e.note && <p className="mt-1 whitespace-pre-wrap text-gray-900">{e.note}</p>}
                {(e.files ?? []).length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(e.files ?? []).map((f) => <FileChip key={f.id} meta={f} />)}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {o.can_comment && (
        <FileDrop onFiles={(picked) => setFiles((xs) => [...xs, ...picked].slice(0, MAX_FILES))} disabled={files.length >= MAX_FILES}>
        <div className="space-y-2">
          <Label htmlFor="to-comment">رسالة إلى {other.full_name}</Label>
          <textarea
            id="to-comment"
            rows={2}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
          />
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" data-testid="to-files">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-gray-100 py-1 pe-1 ps-2.5 text-xs text-gray-800">
                  <span className="truncate">{f.name}</span>
                  <button type="button" className="rounded p-0.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800" aria-label={`شيل ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-sm text-gray-800">
              <input type="checkbox" className="accent-primary-600" checked={question} onChange={(e) => setQuestion(e.target.checked)} data-testid="to-question" />
              استفسار (ينتظر رد {other.full_name})
            </label>
            <span className="flex items-center gap-2">
              <label className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 focus-within:ring-2 focus-within:ring-primary-500', files.length >= MAX_FILES && 'pointer-events-none opacity-50')}>
                <Paperclip className="h-4 w-4" />
                إرفاق ملف
                <input
                  type="file"
                  multiple
                  className="sr-only"
                  disabled={files.length >= MAX_FILES}
                  onChange={(e) => {
                    setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, MAX_FILES));
                    e.target.value = '';
                  }}
                  data-testid="to-file-input"
                />
              </label>
              <Button size="sm" disabled={!text.trim() && !files.length} loading={send.isPending} onClick={() => send.mutate()} data-testid="to-comment-send">
                إرسال
              </Button>
            </span>
          </div>
          {send.isError && <p className="text-sm text-red-600">{toUserMessage(send.error, 'تعذر الإرسال')}</p>}
        </div>
        </FileDrop>
      )}
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline text-gray-500">{label}: </dt>
      <dd className="inline text-gray-900">{children}</dd>
    </div>
  );
}

function TaskOrderDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: o, isLoading, error } = useQuery({ queryKey: ['task-orders', 'detail', id], queryFn: () => taskOrdersApi.get(id) });
  const done = (x: TaskOrder) => {
    queryClient.setQueryData(['task-orders', 'detail', id], x);
    void queryClient.invalidateQueries({ queryKey: ['task-orders'] });
  };
  if (isLoading) return <Spinner />;
  if (error || !o) return <EmptyState icon={ListPlus} title="لا يمكن عرض هذا التكليف" />;
  const source = o.approval_id
    ? `/approvals/${o.approval_id}`
    : o.source_id
      ? `/correspondence/${o.source_id}`
      : o.meeting_id
        ? `/branch-meetings/${o.meeting_id}`
        : null;
  return (
    <div className="mx-auto max-w-3xl space-y-4" data-testid="to-detail">
      <Link to="/task-orders" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800">
        <ArrowRight className="h-4 w-4" />
        تكليفات المهام
      </Link>
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900">إنشاء مهمة: {o.title || '(بلا عنوان)'}</h2>
          <TaskStatusPill o={o} />
        </div>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <Row label="صاحب التكليف">{o.ordered_by.full_name}</Row>
          <Row label="ينشئ المهمة">{o.assignee.full_name}</Row>
          <Row label="المهمة لـ">{o.performer?.full_name ?? 'يحدده من ينشئ المهمة'}</Row>
          <Row label="كُلّف">{formatDate(o.created_at)}</Row>
          {o.status === 'open' && <Row label="المطلوب قبل">{formatDate(o.due_at ?? null)}</Row>}
        </dl>
        {o.note && <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm text-gray-800">{o.note}</p>}
        <div className="flex flex-wrap items-center gap-3">
          {source && (
            <Link to={source} className="text-sm text-primary-700 hover:underline" data-testid="to-source">
              {o.approval_id ? 'فتح الطلب' : o.meeting_id ? 'فتح محضر الاجتماع' : 'فتح المحادثة'}
            </Link>
          )}
          {o.can_confirm && <ConfirmButton order={o} onDone={done} />}
        </div>
      </Card>

      {o.can_decide && <DecidePanel o={o} onDone={done} />}
      {o.can_reassign && <ReassignPanel o={o} />}
      <Discussion o={o} onDone={done} />

      <Card className="p-4">
        <h3 className="mb-3 text-sm font-semibold text-gray-900">السجل</h3>
        <ol className="space-y-3">
          {o.events?.filter((e) => !DISCUSSION_KINDS.includes(e.kind)).map((e) => (
            <li key={e.id} className="border-s-2 border-gray-200 ps-3" data-testid="to-event" data-kind={e.kind}>
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className={cn('font-medium', e.kind === 'late' ? 'text-red-700' : 'text-gray-900')}>
                  {e.kind === 'decision' ? `${EVENT_LABEL.decision}: ${decisionText(e)}` : EVENT_LABEL[e.kind]}
                </span>
                <span className="text-xs text-gray-500">
                  {e.actor ? e.actor.full_name : 'النظام'} · {formatDate(e.created_at)}
                </span>
              </div>
              {e.note && <p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">{e.note}</p>}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

export function TaskOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <TaskOrderDetail key={id} id={id} /> : null;
}

/** في «أنواع الطلبات»: وقت التذكير والتنبيه، ومواعيد العمل. */
export function TaskOrderSettingsCard() {
  const { data: meta } = useTaskOrderMeta();
  const { data } = useQuery({ queryKey: ['task-orders', 'settings'], queryFn: taskOrdersApi.settings, enabled: Boolean(meta?.can_manage) });
  return data ? <SettingsForm initial={data} /> : null;
}

const DAYS: Array<[number, string]> = [[5, 'السبت'], [6, 'الأحد'], [0, 'الاثنين'], [1, 'الثلاثاء'], [2, 'الأربعاء'], [3, 'الخميس'], [4, 'الجمعة']];
const NUMBERS: Array<[Exclude<keyof TaskOrderSettings, 'off_days'>, string, number, number]> = [
  ['remind_hours', 'تذكير المكلَّف بعد (ساعة عمل)', 1, 200],
  ['escalate_hours', 'تنبيه صاحب التكليف بعد (ساعة عمل)', 1, 200],
  ['work_start', 'بداية العمل (0–23)', 0, 23],
  ['work_end', 'نهاية العمل (1–24)', 1, 24],
];

function SettingsForm({ initial }: { initial: TaskOrderSettings }) {
  const queryClient = useQueryClient();
  const [v, setV] = useState(initial);
  const save = useMutation({
    mutationFn: () => taskOrdersApi.saveSettings(v),
    onSuccess: (out) => {
      queryClient.setQueryData(['task-orders', 'settings'], out);
      setV(out);
    },
  });
  const change = (patch: Partial<TaskOrderSettings>) => {
    setV({ ...v, ...patch });
    save.reset();
  };
  return (
    <Card className="space-y-4 p-4" data-testid="to-settings">
      <div>
        <h3 className="flex items-center gap-2 font-semibold text-gray-900">
          <ListPlus className="h-4 w-4 text-primary-700" />
          التكليف بإنشاء مهمة
        </h3>
        <p className="mt-1 text-xs text-gray-500">
          الوقت يُحسب من ساعات العمل فقط. يسري التغيير على التكليفات الجديدة.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {NUMBERS.map(([key, label, min, max]) => (
          <div key={key}>
            <Label htmlFor={`to-${key}`}>{label}</Label>
            <Input id={`to-${key}`} type="number" min={min} max={max} value={String(v[key])} onChange={(e) => change({ [key]: Number(e.target.value) })} />
          </div>
        ))}
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-gray-700">أيام الإجازة</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {DAYS.map(([d, label]) => (
            <label key={d} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-primary-600"
                checked={v.off_days.includes(d)}
                onChange={(e) => change({ off_days: e.target.checked ? [...v.off_days, d] : v.off_days.filter((x) => x !== d) })}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {save.isError && <p className="text-sm text-red-600">{toUserMessage(save.error, 'تعذر الحفظ')}</p>}
      <div className="flex items-center justify-end gap-2">
        {save.isSuccess && <span className="text-xs text-emerald-700" data-testid="to-settings-msg">تم الحفظ</span>}
        <Button size="sm" loading={save.isPending} onClick={() => save.mutate()} data-testid="to-settings-save">
          حفظ
        </Button>
      </div>
    </Card>
  );
}

export const TaskOrdersPages = { List: TaskOrdersPage, Detail: TaskOrderDetailPage };
