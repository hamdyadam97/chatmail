import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlarmClock, CalendarClock, Check, ClipboardList, Plus, Undo2, Users, XCircle } from 'lucide-react';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { cn } from '../../shared/lib/cn';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker, useDirectory } from '../correspondence/components';
import { correspondenceApi } from '../correspondence/api';
import { announcementsApi } from '../announcements/api';
import { useAuth } from '../auth/AuthContext';
import {
  ALERT_OPTIONS,
  KIND_LABELS,
  REPEAT_OPTIONS,
  alertLabel,
  remindersApi,
  type Box,
  type Recurrence,
  type Reminder,
  type ReminderKind,
} from './api';

const KIND_ICONS = { meeting: Users, task: ClipboardList, note: AlarmClock } as const;
const KIND_STYLES: Record<ReminderKind, string> = {
  meeting: 'bg-violet-50 text-violet-700',
  task: 'bg-amber-50 text-amber-800',
  note: 'bg-sky-50 text-sky-700',
};

export function formatWhen(iso: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

/** «بعد ساعتين» / «فات منذ يوم». */
function relative(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60000);
  const text = mins < 60 ? `${mins} دقيقة` : mins < 1440 ? `${Math.round(mins / 60)} ساعة` : `${Math.round(mins / 1440)} يوم`;
  return diff >= 0 ? `بعد ${text}` : `فات منذ ${text}`;
}

function KindChip({ kind }: { kind: ReminderKind }) {
  const Icon = KIND_ICONS[kind];
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', KIND_STYLES[kind])}>
      <Icon className="h-3.5 w-3.5" />
      {KIND_LABELS[kind]}
    </span>
  );
}

function Row({ r }: { r: Reminder }) {
  const overdue = r.kind === 'task' && !r.mine?.done_at && new Date(r.at).getTime() < Date.now();
  const done = r.mine?.done_at || (r.people.length > 0 && r.people.every((p) => p.done_at));
  return (
    <Link
      to={`/reminders/${r.id}`}
      className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3 text-sm last:border-0 hover:bg-gray-50"
      data-testid="reminder-row"
    >
      <KindChip kind={r.kind} />
      <span className="min-w-0 flex-1 font-medium text-gray-900">{r.title}</span>
      {!r.is_creator && <span className="text-xs text-gray-500">من {r.created_by.full_name}</span>}
      {r.is_creator && r.people.some((p) => p.user.id !== r.created_by.id) && (
        <span className="text-xs text-gray-500">{r.people.length} شخص</span>
      )}
      {r.cancelled_at ? (
        <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">أُلغي</span>
      ) : done ? (
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">تمّت</span>
      ) : overdue ? (
        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">فات الموعد</span>
      ) : null}
      <span className="w-56 text-end text-xs text-gray-500">
        {formatWhen(r.at)} <span className="text-gray-400">· {relative(r.at)}</span>
      </span>
    </Link>
  );
}

/** «تذكير بموعد» من رسالة أو تعميم: /reminders?new=1&from=correspondence|announcement&id=… */
type Source = { type: 'correspondence' | 'announcement'; id: string };

function sourceFromUrl(): Source | null {
  const p = new URLSearchParams(window.location.search);
  const type = p.get('from');
  const id = p.get('id');
  return (type === 'correspondence' || type === 'announcement') && id ? { type, id } : null;
}

export function RemindersPage() {
  const [box, setBox] = useState<Box>('upcoming');
  const [creating, setCreating] = useState(() => new URLSearchParams(window.location.search).get('new') === '1');
  const [source] = useState(sourceFromUrl);
  const navigate = useNavigate();
  const { data, isLoading, error } = useQuery({ queryKey: ['reminders', box], queryFn: () => remindersApi.list(box) });
  const tabs: Array<[Box, string]> = [
    ['upcoming', 'القادمة'],
    ['done', 'المنتهية'],
    ['created', 'أنشأتها'],
  ];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-gray-900">التذكيرات</h2>
        {!creating && (
          <Button size="sm" onClick={() => setCreating(true)} data-testid="new-reminder">
            <Plus className="h-4 w-4" />
            تذكير جديد
          </Button>
        )}
      </div>
      {creating && <NewReminderForm source={source} onCancel={() => setCreating(false)} onDone={(id) => navigate(`/reminders/${id}`)} />}
      <div className="flex gap-1 border-b border-gray-200">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setBox(k)}
            className={cn(
              'border-b-2 px-4 py-2 text-sm font-medium',
              box === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-800',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner size="lg" />
        </div>
      ) : error ? (
        <Card className="p-6 text-sm text-red-600">{toUserMessage(error)}</Card>
      ) : !data?.length ? (
        <EmptyState
          icon={CalendarClock}
          title={box === 'upcoming' ? 'لا تذكيرات قادمة' : box === 'done' ? 'لا شيء منتهٍ بعد' : 'لم تنشئ تذكيرات'}
          description={box === 'upcoming' ? 'أنشئ تذكيرًا باجتماع أو مهمة لنفسك أو لأي موظف.' : undefined}
        />
      ) : (
        <Card className="overflow-hidden">
          {data.map((r) => (
            <Row key={r.id} r={r} />
          ))}
        </Card>
      )}
    </div>
  );
}

/** «تذكير جديد»: النوع، العنوان، الموعد، متى يذكّر، ولمن. */
function NewReminderForm({ source, onCancel, onDone }: { source: Source | null; onCancel: () => void; onDone: (id: string) => void }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const directory = useDirectory();
  const [prefilled, setPrefilled] = useState<string | null>(null);
  const [kind, setKind] = useState<ReminderKind>('meeting');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [at, setAt] = useState('');
  const [alerts, setAlerts] = useState<number[]>([60]);
  const [repeat, setRepeat] = useState<number | null>(60);
  const [recurrence, setRecurrence] = useState<Recurrence>('none');
  const [people, setPeople] = useState<string[]>([]);
  const [includeMe, setIncludeMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      remindersApi.create({
        kind,
        title,
        details,
        at: new Date(at).toISOString(),
        alerts,
        repeat_minutes: kind === 'task' ? repeat : null,
        recurrence: kind === 'note' ? recurrence : 'none',
        user_ids: people,
        include_me: includeMe,
      }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['reminders'] });
      onDone(r.id);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  // From a message / announcement: its title, and — for its sender — everyone it went to
  // (a recipient gets it for themselves; they may add others). Archived people are left out.
  useEffect(() => {
    if (!source || prefilled === source.id || !user || !directory.data) return;
    const me = String(user.id);
    const active = new Set(directory.data.map((u) => String(u.id)));
    const keep = (ids: string[]) => [...new Set(ids)].filter((id) => id !== me && active.has(id));
    setPrefilled(source.id);
    setKind('meeting');
    setAlerts([1440, 60]);
    // A conversation I take part in as a sender (e.g. I sent the original and they replied):
    // everyone of the opened message and of the original, titled like the original.
    const peopleOf = (d: Awaited<ReturnType<typeof correspondenceApi.get>>) => [
      String(d.sender.id),
      ...d.participants.filter((p) => p.kind === 'to' || p.kind === 'cc').map((p) => String(p.user.id)),
    ];
    const load =
      source.type === 'correspondence'
        ? correspondenceApi.get(source.id).then(async (d) => {
            const root = d.thread_items.find((i) => !i.reply_to_id) ?? d.thread_items[0];
            const mine = String(d.sender.id) === me || d.thread_items.some((i) => String(i.sender_id) === me);
            let people = peopleOf(d);
            let title = d.content?.subject ?? '';
            if (root && root.id !== d.id) {
              title = root.subject || title;
              const original = await correspondenceApi.get(root.id).catch(() => null);
              if (original) people = [...people, ...peopleOf(original)];
            }
            return { title, mine, people };
          })
        : Promise.all([announcementsApi.get(source.id), announcementsApi.audience(source.id)]).then(([a, aud]) => ({
            title: a.content?.title ?? '',
            mine: String(aud.publisher.id) === me,
            people: aud.recipients.map((u) => String(u.id)),
          }));
    load
      .then(({ title: t, mine, people: ids }) => {
        if (t) setTitle(t);
        setIncludeMe(true);
        setPeople(mine ? keep(ids) : []);
      })
      .catch(() => undefined);
  }, [source, prefilled, user, directory.data]);

  const toggleAlert = (m: number) => setAlerts((a) => (a.includes(m) ? a.filter((x) => x !== m) : [...a, m]));
  const atLabel = kind === 'meeting' ? 'موعد الاجتماع' : kind === 'task' ? 'موعد إنجاز المهمة' : 'التاريخ والوقت';

  return (
    <Card className="space-y-4 p-5" data-testid="reminder-form">
      <div role="group" aria-label="النوع" className="flex gap-2">
        {(['meeting', 'task', 'note'] as const).map((k) => {
          const Icon = KIND_ICONS[k];
          return (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                setAlerts(k === 'note' ? [] : k === 'task' ? [1440] : [60]);
              }}
              className={cn(
                'flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium',
                kind === k ? 'border-primary-600 bg-primary-50 text-primary-800' : 'border-gray-200 text-gray-600 hover:bg-gray-50',
              )}
            >
              <Icon className="h-4 w-4" />
              {KIND_LABELS[k]}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <Label htmlFor="rm-title">العنوان</Label>
          <Input
            id="rm-title"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === 'meeting' ? 'اجتماع مديري الفروع' : kind === 'task' ? 'تسليم تقرير الشهر' : 'متابعة…'}
          />
        </div>
        <div>
          <Label htmlFor="rm-at">{atLabel}</Label>
          <Input id="rm-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </div>
      </div>
      <div>
        <Label htmlFor="rm-details">تفاصيل (اختياري){kind === 'meeting' ? ' — المكان، الرابط…' : ''}</Label>
        <textarea
          id="rm-details"
          value={details}
          maxLength={2000}
          onChange={(e) => setDetails(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-gray-300 p-2 text-sm"
        />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-gray-800">{kind === 'note' ? 'ذكّرني أيضًا (اختياري)' : 'ذكّرني'}</p>
        <div className="flex flex-wrap gap-1.5" data-testid="rm-alerts">
          {ALERT_OPTIONS.filter(([m]) => kind !== 'note' || m !== 0).map(([m, label]) => (
            <button
              key={m}
              type="button"
              aria-pressed={alerts.includes(m)}
              onClick={() => toggleAlert(m)}
              className={cn(
                'rounded-full px-3 py-1 text-xs font-medium',
                alerts.includes(m) ? 'bg-primary-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {kind === 'task' && (
        <div className="md:w-1/2">
          <Label htmlFor="rm-repeat">بعد فوات الموعد يسأل «هل أنجزتها؟»</Label>
          <select
            id="rm-repeat"
            value={repeat ?? ''}
            onChange={(e) => setRepeat(e.target.value ? Number(e.target.value) : null)}
            className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
          >
            {REPEAT_OPTIONS.map(([v, label]) => (
              <option key={label} value={v ?? ''}>
                {v ? `${label} حتى «تمّت»` : 'مرة واحدة وقت الموعد'}
              </option>
            ))}
          </select>
        </div>
      )}
      {kind === 'note' && (
        <div className="md:w-1/2">
          <Label htmlFor="rm-rec">التكرار</Label>
          <select
            id="rm-rec"
            value={recurrence}
            onChange={(e) => setRecurrence(e.target.value as Recurrence)}
            className="h-10 w-full rounded-lg border border-gray-300 bg-white px-2 text-sm"
          >
            <option value="none">مرة واحدة</option>
            <option value="daily">يوميًا</option>
            <option value="weekly">أسبوعيًا</option>
          </select>
        </div>
      )}
      <div className="space-y-2 rounded-lg border border-dashed border-gray-300 p-3">
        <label className="flex items-center gap-2 text-sm text-gray-800">
          <input type="checkbox" checked={includeMe} onChange={(e) => setIncludeMe(e.target.checked)} className="h-4 w-4" />
          لي أنا
        </label>
        <RecipientPicker
          id="rm-people"
          label={kind === 'meeting' ? 'الحضور (اختياري)' : kind === 'task' ? 'المكلّفون (اختياري)' : 'وأيضًا إلى (اختياري)'}
          value={people}
          onChange={setPeople}
        />
        <p className="text-xs text-gray-500">
          يصل كل واحد منهم إشعار في المواعيد نفسها. الإشعار لا يحمل العنوان — يقول «تذكير: لديك اجتماع قادم» ومن أنشأه،
          والتفاصيل عند فتحه.
        </p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>
          إلغاء
        </Button>
        <Button
          size="sm"
          disabled={!title.trim() || !at || (!includeMe && people.length === 0)}
          loading={save.isPending}
          onClick={() => save.mutate()}
          data-testid="save-reminder"
        >
          حفظ التذكير
        </Button>
      </div>
    </Card>
  );
}

export function ReminderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { data: r, isLoading, error } = useQuery({ queryKey: ['reminders', 'detail', id], queryFn: () => remindersApi.get(id!) });
  const refresh = (updated: Reminder) => {
    queryClient.setQueryData(['reminders', 'detail', id], updated);
    void queryClient.invalidateQueries({ queryKey: ['reminders'] });
  };
  const done = useMutation({ mutationFn: (v: boolean) => remindersApi.done(id!, v), onSuccess: refresh });
  const cancel = useMutation({ mutationFn: () => remindersApi.cancel(id!), onSuccess: refresh });
  const [confirmCancel, setConfirmCancel] = useState(false);

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (error || !r) {
    return <Card className="mx-auto mt-10 max-w-md p-8 text-center text-sm text-gray-600">{toUserMessage(error, 'لا تملك الاطلاع على هذا التذكير')}</Card>;
  }
  // A reminder only for its creator needs no people list.
  const showPeople = r.people.length > 1 || (r.people.length === 1 && r.people[0].user.id !== r.created_by.id);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link to="/reminders" className="text-sm text-primary-700 hover:underline">
        ← التذكيرات
      </Link>
      <Card className="space-y-4 p-6" data-testid="reminder-detail">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <KindChip kind={r.kind} />
            <h2 className="text-xl font-semibold text-gray-900">{r.title}</h2>
            <p className="text-sm text-gray-600">
              {formatWhen(r.at)} <span className="text-gray-400">· {relative(r.at)}</span>
            </p>
          </div>
          {r.cancelled_at && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">أُلغي</span>}
        </div>
        {r.details && <p className="whitespace-pre-wrap break-words rounded-lg bg-gray-50 p-3 text-sm text-gray-800">{r.details}</p>}
        <ul className="space-y-1 text-sm text-gray-700">
          <li>
            <span className="text-gray-500">أنشأه: </span>
            {r.is_creator ? 'أنت' : r.created_by.full_name}
          </li>
          {r.alerts.length > 0 && (
            <li>
              <span className="text-gray-500">التنبيه: </span>
              {r.alerts.map(alertLabel).join('، ')}
            </li>
          )}
          {r.kind === 'task' && (
            <li>
              <span className="text-gray-500">بعد الموعد: </span>
              {r.repeat_minutes ? `${REPEAT_OPTIONS.find(([v]) => v === r.repeat_minutes)?.[1] ?? ''} حتى «تمّت»` : 'مرة واحدة'}
            </li>
          )}
          {r.kind === 'note' && r.recurrence !== 'none' && (
            <li>
              <span className="text-gray-500">التكرار: </span>
              {r.recurrence === 'daily' ? 'يوميًا' : 'أسبوعيًا'}
            </li>
          )}
          {r.mine?.next_at && !r.cancelled_at && (
            <li>
              <span className="text-gray-500">التذكير التالي لك: </span>
              {formatWhen(r.mine.next_at)}
            </li>
          )}
        </ul>

        {r.mine && !r.cancelled_at && (
          <div className="flex flex-wrap items-center gap-2">
            {r.mine.done_at ? (
              <>
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm text-emerald-700">تمّت ✓</span>
                <Button size="sm" variant="ghost" loading={done.isPending} onClick={() => done.mutate(false)}>
                  <Undo2 className="h-4 w-4" />
                  لم تنتهِ بعد
                </Button>
              </>
            ) : (
              <Button size="sm" loading={done.isPending} onClick={() => done.mutate(true)} data-testid="reminder-done">
                <Check className="h-4 w-4" />
                {r.kind === 'task' ? 'تمّت — أنجزتها' : 'تمّ — أوقف التذكير'}
              </Button>
            )}
          </div>
        )}

        {showPeople && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-900">{r.kind === 'meeting' ? 'الحضور' : r.kind === 'task' ? 'المكلّفون' : 'لمن'}</h3>
            <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
              {r.people.map((p) => (
                <li key={p.user.id} className="flex items-center justify-between px-3 py-2 text-sm">
                  <span>{p.user.full_name}</span>
                  {r.kind === 'task' && (
                    <span className={cn('text-xs', p.done_at ? 'text-emerald-700' : 'text-gray-500')}>
                      {p.done_at ? `أنجزها ${formatWhen(p.done_at)}` : 'لم ينجزها بعد'}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {r.is_creator && !r.cancelled_at && (
          <div className="flex justify-end gap-2 border-t border-gray-100 pt-3">
            {confirmCancel ? (
              <>
                <span className="self-center text-sm text-gray-700">إلغاء التذكير للجميع؟</span>
                <Button size="sm" variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>
                  نعم، ألغه
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>
                  تراجع
                </Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setConfirmCancel(true)}>
                <XCircle className="h-4 w-4" />
                إلغاء التذكير
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
