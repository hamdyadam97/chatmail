import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarCheck, CalendarClock, CalendarX, Check, Clock, Plus, Trash2, X } from 'lucide-react';
import { Avatar, Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { toUserMessage } from '../../shared/api';
import { useDirectory } from '../correspondence/components';
import { useAuth } from '../auth/AuthContext';
import {
  KINDS,
  KIND_LABELS,
  STATUS_LABELS,
  WEEK,
  appointmentsApi,
  dayLabel,
  timeLabel,
  whenLabel,
  type Appointment,
  type AppointmentKind,
  type AppointmentStatus,
  type Box,
  type Host,
  type Hours,
  type ListState,
} from './api';

const STATUS_STYLES: Record<AppointmentStatus, string> = {
  pending: 'bg-amber-50 text-amber-800',
  proposed: 'bg-sky-50 text-sky-800',
  confirmed: 'bg-emerald-50 text-emerald-700',
  declined: 'bg-rose-50 text-rose-700',
  cancelled: 'bg-gray-100 text-gray-600',
  expired: 'bg-gray-100 text-gray-600',
};

function StatusChip({ status }: { status: AppointmentStatus }) {
  return <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[status])}>{STATUS_LABELS[status]}</span>;
}

function Pill({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        'rounded-lg border px-3 py-2 text-sm font-medium',
        on ? 'border-primary-600 bg-primary-50 text-primary-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50',
      )}
    >
      {children}
    </button>
  );
}

type Tab = 'book' | 'mine' | 'incoming' | 'settings';

export function AppointmentsPage() {
  const [params, setParams] = useSearchParams();
  const settings = useQuery({ queryKey: ['appointments', 'settings'], queryFn: appointmentsApi.settings });
  const answers = !!settings.data && (settings.data.enabled || settings.data.delegate_for.length > 0);
  const tab = (params.get('tab') as Tab | null) ?? (answers ? 'incoming' : 'book');
  const tabs: Array<[Tab, string]> = [
    ['book', 'طلب موعد'],
    ['mine', 'طلباتي'],
    ...(answers ? ([['incoming', 'طلبات لي']] as Array<[Tab, string]>) : []),
    ['settings', 'أوقات الاستقبال'],
  ];
  return (
    <div className="mx-auto max-w-5xl space-y-4" data-testid="appointments-page">
      <h2 className="text-lg font-semibold text-gray-900">المواعيد</h2>
      <div className="flex gap-1 overflow-x-auto border-b border-gray-200">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setParams({ tab: k })}
            className={cn(
              'shrink-0 border-b-2 px-4 py-2 text-sm font-medium',
              tab === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-800',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'book' && <BookTab onSent={() => setParams({ tab: 'mine' })} />}
      {tab === 'mine' && <ListTab box="mine" />}
      {tab === 'incoming' && <ListTab box="incoming" />}
      {tab === 'settings' && <SettingsTab />}
    </div>
  );
}

/** يختار الموظف من الأوقات المتاحة فقط — لا يرى جدول المدير ولا ما يشغله. */
function SlotPicker({
  hostId,
  exclude,
  value,
  onChange,
}: {
  hostId: string;
  exclude?: string;
  value: string | null;
  onChange: (iso: string | null) => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['appointments', 'slots', hostId, exclude ?? ''],
    queryFn: () => appointmentsApi.slots(hostId, { days: 30, exclude }),
  });
  const [day, setDay] = useState<string | null>(null);
  const days = data?.days ?? [];
  const current = days.find((d) => d.date === day) ?? days[0];
  if (isLoading) return <Spinner />;
  if (error) return <p className="text-sm text-red-600">{toUserMessage(error)}</p>;
  if (!days.length) return <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">لا توجد أوقات متاحة خلال الثلاثين يومًا القادمة.</p>;
  return (
    <div className="space-y-3">
      <div>
        <p className="mb-1.5 text-sm font-medium text-gray-800">اليوم</p>
        <div className="flex gap-2 overflow-x-auto pb-1" data-testid="appt-days">
          {days.map((d) => (
            <button
              key={d.date}
              type="button"
              aria-pressed={current?.date === d.date}
              onClick={() => {
                setDay(d.date);
                onChange(null);
              }}
              className={cn(
                'shrink-0 rounded-lg border px-3 py-2 text-sm',
                current?.date === d.date ? 'border-primary-600 bg-primary-50 font-semibold text-primary-800' : 'border-gray-200 text-gray-700 hover:bg-gray-50',
              )}
            >
              {dayLabel(d.date)}
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-sm font-medium text-gray-800">الأوقات المتاحة ({data?.slot_minutes} دقيقة)</p>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5" data-testid="appt-slots">
          {current?.slots.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={value === s}
              onClick={() => onChange(s)}
              className={cn(
                'rounded-lg border px-2 py-2.5 text-sm font-semibold',
                value === s ? 'border-gold-500 bg-gold-400 text-primary-900' : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100',
              )}
            >
              {timeLabel(s)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function BookTab({ onSent }: { onSent: () => void }) {
  const queryClient = useQueryClient();
  const hosts = useQuery({ queryKey: ['appointments', 'hosts'], queryFn: appointmentsApi.hosts });
  const [host, setHost] = useState<Host | null>(null);
  const [kind, setKind] = useState<AppointmentKind | null>(null);
  const [subject, setSubject] = useState('');
  const [slot, setSlot] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Appointment | null>(null);
  const send = useMutation({
    mutationFn: () => appointmentsApi.request({ host_id: host!.user.id, kind: kind!, subject, start_at: slot! }),
    onSuccess: (a) => {
      setSent(a);
      void queryClient.invalidateQueries({ queryKey: ['appointments'] });
    },
    onError: (err) => {
      setError(toUserMessage(err, 'تعذر الإرسال'));
      setSlot(null);
      void queryClient.invalidateQueries({ queryKey: ['appointments', 'slots'] });
    },
  });

  if (sent) {
    return (
      <Card className="mx-auto max-w-lg space-y-3 p-8 text-center" data-testid="appt-sent">
        <Clock className="mx-auto h-10 w-10 text-amber-600" />
        <p className="text-xl font-bold text-gray-900">تم الحجز، في انتظار التأكيد</p>
        <p className="text-gray-800">
          {KIND_LABELS[sent.kind]} مع {sent.host.full_name} — {whenLabel(sent.start_at)}
        </p>
        <p className="text-sm leading-7 text-gray-600">
          الوقت محجوز لك مبدئيًا. سيصلك إشعار عند التأكيد أو الاعتذار أو اقتراح وقت آخر. إن لم يُرد عليه حتى موعده يُلغى تلقائيًا.
        </p>
        <div className="flex justify-center gap-2">
          <Button variant="outline" onClick={onSent}>
            طلباتي
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setSent(null);
              setSlot(null);
              setSubject('');
            }}
          >
            طلب آخر
          </Button>
        </div>
      </Card>
    );
  }

  if (hosts.isLoading) return <Spinner />;
  if (!hosts.data?.length) {
    return <EmptyState icon={CalendarClock} title="لا أحد يستقبل طلبات مواعيد حاليًا" description="يظهر هنا من يفعّل «أوقات الاستقبال»." />;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Card className="space-y-4 p-5">
        <div>
          <p className="mb-1.5 text-sm font-medium text-gray-800">مع من؟</p>
          <div className="space-y-2" data-testid="appt-hosts">
            {hosts.data.map((h) => (
              <button
                key={h.user.id}
                type="button"
                aria-pressed={host?.user.id === h.user.id}
                onClick={() => {
                  setHost(h);
                  setKind(h.kinds.length === 1 ? h.kinds[0] : null);
                  setSlot(null);
                  setError(null);
                }}
                className={cn(
                  'flex w-full items-center gap-3 rounded-lg border p-3 text-start',
                  host?.user.id === h.user.id ? 'border-primary-600 bg-primary-50' : 'border-gray-200 hover:bg-gray-50',
                )}
              >
                <Avatar name={h.user.full_name} size="sm" />
                <span className="min-w-0">
                  <span className="block font-semibold text-gray-900">{h.user.full_name}</span>
                  {h.job && <span className="block text-xs text-gray-500">{h.job}</span>}
                </span>
              </button>
            ))}
          </div>
        </div>
        {host && (
          <>
            <div>
              <p className="mb-1.5 text-sm font-medium text-gray-800">نوع الموعد</p>
              <div className="flex flex-wrap gap-2">
                {host.kinds.map((k) => (
                  <Pill key={k} on={kind === k} onClick={() => setKind(k)} testId={`appt-kind-${k}`}>
                    {KIND_LABELS[k]}
                  </Pill>
                ))}
              </div>
            </div>
            <div>
              <Label htmlFor="appt-subject">الموضوع</Label>
              <Input id="appt-subject" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} />
            </div>
            <p className="rounded-lg bg-amber-50 p-3 text-xs leading-6 text-amber-900">
              تظهر لك الأوقات المتاحة فقط. لا يظهر جدول {host.user.full_name} ولا مواعيده الأخرى.
            </p>
          </>
        )}
      </Card>
      {host && (
        <Card className="space-y-4 p-5">
          <SlotPicker hostId={host.user.id} value={slot} onChange={setSlot} />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-4">
            <span className="text-sm text-gray-600">{slot ? whenLabel(slot) : 'اختر وقتًا من المتاح'}</span>
            <Button
              data-testid="appt-send"
              disabled={!kind || !subject.trim() || !slot}
              loading={send.isPending}
              onClick={() => {
                setError(null);
                send.mutate();
              }}
            >
              إرسال الطلب
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

function ListTab({ box }: { box: Box }) {
  const [state, setState] = useState<ListState>(box === 'incoming' ? 'open' : 'upcoming');
  const { data, isLoading, error } = useQuery({ queryKey: ['appointments', 'list', box, state], queryFn: () => appointmentsApi.list(box, state) });
  const filters: Array<[ListState, string]> =
    box === 'incoming'
      ? [
          ['open', 'بانتظار الرد'],
          ['upcoming', 'القادمة'],
          ['past', 'السابقة'],
        ]
      : [
          ['upcoming', 'القادمة'],
          ['past', 'السابقة'],
        ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {filters.map(([k, label]) => (
          <Pill key={k} on={state === k} onClick={() => setState(k)}>
            {label}
          </Pill>
        ))}
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>
      ) : !data?.length ? (
        <EmptyState icon={CalendarClock} title={state === 'open' ? 'لا طلبات بانتظار ردك' : 'لا مواعيد هنا'} />
      ) : (
        <Card className="overflow-hidden">
          {data.map((a) => (
            <Link
              key={a.id}
              to={`/appointments/${a.id}`}
              data-testid="appt-row"
              className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3 text-sm last:border-0 hover:bg-gray-50"
            >
              <span className="rounded-full bg-primary-50 px-2 py-0.5 text-xs font-medium text-primary-800">{KIND_LABELS[a.kind]}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-gray-900">{a.subject}</span>
                <span className="block text-xs text-gray-500">
                  {box === 'incoming' ? `${a.requester.full_name}${a.host.id !== a.requester.id && a.role === 'delegate' ? ` ← ${a.host.full_name}` : ''}` : `مع ${a.host.full_name}`}
                </span>
              </span>
              <StatusChip status={a.status} />
              <span className="w-52 text-end text-xs text-gray-600">{whenLabel(a.start_at)}</span>
            </Link>
          ))}
        </Card>
      )}
    </div>
  );
}

export function AppointmentDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: a, isLoading, error } = useQuery({ queryKey: ['appointments', 'one', id], queryFn: () => appointmentsApi.get(id) });
  const [proposing, setProposing] = useState(false);
  const [other, setOther] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ['appointments'] });
    setProposing(false);
    setOther(null);
  };
  const act = useMutation({
    mutationFn: (action: 'confirm' | 'decline' | 'accept' | 'reject' | 'cancel') => appointmentsApi.act(id, action),
    onSuccess: done,
    onError: (err) => setMsg(toUserMessage(err, 'تعذرت العملية')),
  });
  const propose = useMutation({
    mutationFn: () => appointmentsApi.propose(id, other!),
    onSuccess: done,
    onError: (err) => setMsg(toUserMessage(err, 'تعذرت العملية')),
  });

  if (isLoading) return <Spinner />;
  if (error || !a) return <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>;
  const answering = a.role !== 'requester';
  return (
    <div className="mx-auto max-w-3xl space-y-4" data-testid="appt-detail">
      <button type="button" onClick={() => navigate(-1)} className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800">
        <ArrowRight className="h-4 w-4" />
        المواعيد
      </button>
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-primary-50 px-2 py-0.5 text-xs font-medium text-primary-800">{KIND_LABELS[a.kind]}</span>
          <StatusChip status={a.status} />
        </div>
        <h2 className="text-lg font-semibold text-gray-900">{a.subject}</h2>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-gray-500">مقدم الطلب</dt>
            <dd className="font-medium text-gray-900">
              {a.requester.full_name}
              {a.requester_job && <span className="block text-xs font-normal text-gray-500">{a.requester_job}</span>}
            </dd>
          </div>
          <div>
            <dt className="text-gray-500">مع</dt>
            <dd className="font-medium text-gray-900">{a.host.full_name}</dd>
          </div>
          <div>
            <dt className="text-gray-500">{a.status === 'proposed' ? 'الوقت المطلوب' : 'الموعد'}</dt>
            <dd className={cn('font-semibold text-primary-800', a.status === 'proposed' && 'text-gray-500 line-through')}>{whenLabel(a.start_at)}</dd>
          </div>
          {a.proposed_start_at && (
            <div>
              <dt className="text-gray-500">الوقت المقترح</dt>
              <dd className="font-semibold text-sky-800" data-testid="appt-proposed">{whenLabel(a.proposed_start_at)}</dd>
            </div>
          )}
          {a.decided_by && (
            <div>
              <dt className="text-gray-500">ردّ عليه</dt>
              <dd className="text-gray-900">{a.decided_by.full_name}</dd>
            </div>
          )}
        </dl>
        {a.status === 'confirmed' && (
          <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">تم التأكيد — ستصلكما تذكرة قبل الموعد بيوم وبساعة (في «التذكيرات»).</p>
        )}
        {a.status === 'proposed' && a.role === 'requester' && (
          <p className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">اقتُرح عليك وقت آخر. اقبله ليتأكد الموعد، أو ارفضه فيُلغى الطلب.</p>
        )}

        <div className="flex flex-wrap gap-2 border-t border-gray-100 pt-4">
          {a.can_confirm && (
            <Button data-testid="appt-confirm" loading={act.isPending && act.variables === 'confirm'} onClick={() => act.mutate('confirm')}>
              <Check className="h-4 w-4" />
              تأكيد
            </Button>
          )}
          {a.can_answer && (
            <Button variant="outline" onClick={() => setProposing((p) => !p)} data-testid="appt-propose-open">
              <CalendarClock className="h-4 w-4" />
              اقتراح وقت آخر
            </Button>
          )}
          {a.can_answer && (
            <Button variant="danger" loading={act.isPending && act.variables === 'decline'} onClick={() => act.mutate('decline')}>
              <CalendarX className="h-4 w-4" />
              اعتذار
            </Button>
          )}
          {a.can_respond_proposal && (
            <>
              <Button data-testid="appt-accept" loading={act.isPending && act.variables === 'accept'} onClick={() => act.mutate('accept')}>
                <CalendarCheck className="h-4 w-4" />
                قبول الوقت المقترح
              </Button>
              <Button variant="outline" loading={act.isPending && act.variables === 'reject'} onClick={() => act.mutate('reject')}>
                <X className="h-4 w-4" />
                رفض
              </Button>
            </>
          )}
          {a.can_cancel && (
            <Button variant="ghost" loading={act.isPending && act.variables === 'cancel'} onClick={() => act.mutate('cancel')}>
              {answering ? 'إلغاء الموعد' : 'إلغاء طلبي'}
            </Button>
          )}
        </div>
        {proposing && (
          <div className="space-y-3 rounded-lg border border-gray-200 p-4">
            <SlotPicker hostId={a.host.id} exclude={a.id} value={other} onChange={setOther} />
            <div className="flex justify-end">
              <Button disabled={!other} loading={propose.isPending} onClick={() => propose.mutate()} data-testid="appt-propose-send">
                إرسال الوقت المقترح
              </Button>
            </div>
          </div>
        )}
        {msg && <p className="text-sm text-red-600">{msg}</p>}
      </Card>
    </div>
  );
}

/** المدير يحدد متى يستقبل: الأيام والساعات، المدة، الأنواع، الأيام المغلقة، ومدير مكتبه. */
function SettingsTab() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const directory = useDirectory();
  const { data, isLoading } = useQuery({ queryKey: ['appointments', 'settings'], queryFn: appointmentsApi.settings });
  const [enabled, setEnabled] = useState(false);
  const [slot, setSlot] = useState(30);
  const [hours, setHours] = useState<Hours>({});
  const [kinds, setKinds] = useState<AppointmentKind[]>([]);
  const [delegate, setDelegate] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [block, setBlock] = useState({ start_date: '', end_date: '', note: '' });
  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setSlot(data.slot_minutes);
    setHours(data.hours);
    setKinds(data.kinds.length ? data.kinds : ['meeting', 'visit']);
    setDelegate(data.delegate?.id ?? '');
  }, [data]);
  const people = useMemo(
    () => (directory.data ?? []).filter((u) => String(u.id) !== String(user?.id)).sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? '', 'ar')),
    [directory.data, user],
  );
  const refresh = (s: unknown) => {
    queryClient.setQueryData(['appointments', 'settings'], s);
    void queryClient.invalidateQueries({ queryKey: ['appointments', 'hosts'] });
  };
  const save = useMutation({
    mutationFn: () => appointmentsApi.saveSettings({ enabled, slot_minutes: slot, hours, kinds, delegate_id: delegate || null }),
    onSuccess: (s) => {
      refresh(s);
      setMsg({ ok: true, text: s.enabled ? 'حُفظت — يستطيع الموظفون طلب مواعيد في الأوقات التي حددتها.' : 'حُفظت — استقبال الطلبات متوقف.' });
    },
    onError: (err) => setMsg({ ok: false, text: toUserMessage(err, 'تعذر الحفظ') }),
  });
  const addBlock = useMutation({
    mutationFn: () => appointmentsApi.addBlock({ ...block, end_date: block.end_date || block.start_date }),
    onSuccess: (s) => {
      refresh(s);
      setBlock({ start_date: '', end_date: '', note: '' });
    },
    onError: (err) => setMsg({ ok: false, text: toUserMessage(err, 'تعذر الحفظ') }),
  });
  const removeBlock = useMutation({ mutationFn: appointmentsApi.removeBlock, onSuccess: refresh });

  if (isLoading || !data) return <Spinner />;
  const setDay = (d: string, range: [string, string] | null) =>
    setHours((h) => {
      const next = { ...h };
      if (range) next[d] = [range];
      else delete next[d];
      return next;
    });

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]" data-testid="appt-settings">
      <Card className="space-y-4 p-5">
        <label className="flex items-center gap-2 text-sm font-semibold text-gray-900">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="h-4 w-4 accent-primary-600" data-testid="appt-enabled" />
          أستقبل طلبات المواعيد
        </label>
        <p className="text-xs leading-6 text-gray-500">
          الموظف يرى الأوقات الفاضية فقط ويطلب منها — لا يرى جدولك ولا ما يشغلك. اجتماعاتك في «التذكيرات» تُستبعد تلقائيًا.
        </p>
        <div className="space-y-2">
          <p className="text-sm font-medium text-gray-800">الأيام والساعات</p>
          {WEEK.map(([d, name]) => {
            const range = hours[d]?.[0] ?? null;
            return (
              <div key={d} className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 px-3 py-2">
                <label className="flex w-28 items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={!!range}
                    onChange={(e) => setDay(d, e.target.checked ? ['10:00', '13:00'] : null)}
                    className="h-4 w-4 accent-primary-600"
                    data-testid={`appt-day-${d}`}
                  />
                  {name}
                </label>
                {range ? (
                  <span className="flex items-center gap-2 text-sm">
                    من
                    <Input type="time" aria-label={`${name} من`} value={range[0]} onChange={(e) => setDay(d, [e.target.value, range[1]])} className="w-32" />
                    إلى
                    <Input type="time" aria-label={`${name} إلى`} value={range[1]} onChange={(e) => setDay(d, [range[0], e.target.value])} className="w-32" />
                  </span>
                ) : (
                  <span className="text-sm text-gray-400">لا أستقبل</span>
                )}
              </div>
            );
          })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="appt-slot">مدة الموعد</Label>
            <select id="appt-slot" value={slot} onChange={(e) => setSlot(Number(e.target.value))} className="h-10 w-full rounded-lg border border-gray-300 px-2 text-sm">
              {data.slot_choices.map((m) => (
                <option key={m} value={m}>
                  {m} دقيقة
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="appt-delegate">مدير المكتب (يرى الطلبات ويرد عليها نيابةً عني)</Label>
            <select id="appt-delegate" value={delegate} onChange={(e) => setDelegate(e.target.value)} className="h-10 w-full rounded-lg border border-gray-300 px-2 text-sm">
              <option value="">لا أحد</option>
              {people.map((u) => (
                <option key={String(u.id)} value={String(u.id)}>
                  {u.full_name}
                  {u.primary_membership?.branch ? ` — ${u.primary_membership.branch}` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-gray-800">أنواع المواعيد التي أقبلها</p>
          <div className="flex flex-wrap gap-2">
            {KINDS.map((k) => (
              <Pill key={k} on={kinds.includes(k)} onClick={() => setKinds((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]))}>
                {KIND_LABELS[k]}
              </Pill>
            ))}
          </div>
        </div>
        {msg && <p className={cn('text-sm', msg.ok ? 'text-emerald-700' : 'text-red-600')}>{msg.text}</p>}
        <div className="flex justify-end">
          <Button loading={save.isPending} onClick={() => save.mutate()} data-testid="appt-save">
            حفظ
          </Button>
        </div>
      </Card>
      <Card className="space-y-3 p-5">
        <p className="text-sm font-semibold text-gray-900">أيام مغلقة (سفر، إجازة…)</p>
        {data.blocks.length === 0 && <p className="text-sm text-gray-500">لا أيام مغلقة.</p>}
        {data.blocks.map((b) => (
          <div key={b.id} className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2 text-sm">
            <span>
              {b.start_date === b.end_date ? dayLabel(b.start_date) : `${dayLabel(b.start_date)} — ${dayLabel(b.end_date)}`}
              {b.note && <span className="text-gray-500"> · {b.note}</span>}
            </span>
            <button type="button" aria-label="حذف" onClick={() => removeBlock.mutate(b.id)} className="text-gray-400 hover:text-red-600">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        <div className="space-y-2 border-t border-gray-100 pt-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="blk-from">من</Label>
              <Input id="blk-from" type="date" value={block.start_date} onChange={(e) => setBlock({ ...block, start_date: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="blk-to">إلى (اختياري)</Label>
              <Input id="blk-to" type="date" value={block.end_date} onChange={(e) => setBlock({ ...block, end_date: e.target.value })} />
            </div>
          </div>
          <Input aria-label="ملاحظة" placeholder="ملاحظة لك (اختياري)" value={block.note} maxLength={200} onChange={(e) => setBlock({ ...block, note: e.target.value })} />
          <Button size="sm" variant="outline" disabled={!block.start_date} loading={addBlock.isPending} onClick={() => addBlock.mutate()}>
            <Plus className="h-4 w-4" />
            إغلاق هذه الأيام
          </Button>
        </div>
      </Card>
    </div>
  );
}
