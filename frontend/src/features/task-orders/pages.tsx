/** «تكليفات المهام»: ما كلّفتُ به أو كُلّفتُ به، وصفحة التكليف (تأكيد، قرار بعد انتهاء الوقت، نقل لموظف آخر)، وإعداداته. */
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, ListPlus } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker, formatDate } from '../correspondence/components';
import { ConfirmButton, TaskStatusPill, useTaskOrderMeta } from './components';
import { decisionText, DECISION_LABEL, EVENT_LABEL, taskOrdersApi, type TaskDecision, type TaskOrder, type TaskOrderSettings } from './api';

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
                <TaskStatusPill o={o} />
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

      <Card className="p-4">
        <h3 className="mb-3 text-sm font-semibold text-gray-900">السجل</h3>
        <ol className="space-y-3">
          {o.events?.map((e) => (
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
