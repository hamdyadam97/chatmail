/**
 * «متابعة الفروع» — الاجتماع اليومي للفرع (9–10). مدير الفرع يبدؤه من التطبيق داخل
 * الفرع، أو «عن بُعد» بسبب. رؤساء الأقسام يسجّلون حضورهم بكود يتغير كل دقيقة من
 * موبايلاتهم (الموقع)، ويكتب كل قسم بنده، والمدير القرارات ويقفل المحضر. الحالة
 * يحددها النظام: تم / ناقص / إثبات ضعيف / لم يُعقد / معفى.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, CalendarCheck2, CheckCircle2, ChevronLeft, ChevronRight, MapPin, Plus, Printer, Smartphone, Users, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker } from '../correspondence/components';
import { formatDate } from '../approvals/components';
import {
  branchMeetingsApi,
  clock,
  DEPT_LABEL,
  KIND_LABEL,
  REASON_LABEL,
  ROLE_LABEL,
  STATUS_LABEL,
  WEEKDAYS,
  type CardStatus,
  type Department,
  type FieldKind,
  type ItemField,
  type Meeting,
  type MeetingAction,
  type MeetingItem,
  type MeetingSettings,
  type WeeklyReport,
  type RemoteReason,
  type TodayCard,
} from './api';
import { BranchWkaPage, WkaOverview } from './wka';
import { WkaAnalysisPage } from './wka-analysis';
import { ClassVisitsTab } from './class-visits';
import { MarketersTab } from './marketers';
import { scoreText, scoreTone, WeekEvalCard, WeekEvalConfig } from './week-eval';

export function useBranchMeetingsMeta(enabled = true) {
  return useQuery({ queryKey: ['branch-meetings', 'meta'], queryFn: branchMeetingsApi.meta, staleTime: 5 * 60_000, enabled });
}

const STATUS_TONE: Record<CardStatus, string> = {
  not_started: 'bg-gray-100 text-gray-700',
  open: 'bg-sky-100 text-sky-800',
  held: 'bg-emerald-100 text-emerald-800',
  partial: 'bg-amber-100 text-amber-800',
  weak: 'bg-orange-100 text-orange-800',
  missed: 'bg-red-100 text-red-700',
  exempt: 'bg-gray-100 text-gray-600',
};

export function StatusPill({ status }: { status: CardStatus }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE[status])} data-testid="bm-status" data-status={status}>
      {STATUS_LABEL[status]}
    </span>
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

function dayLabel(iso: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${iso}T12:00:00`));
}

function timeLabel(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('ar', { timeStyle: 'short' }).format(new Date(iso));
}

// --- «اليوم» ----------------------------------------------------------------------

function RemoteStart({ card }: { card: TodayCard }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<RemoteReason | ''>('');
  const [error, setError] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => branchMeetingsApi.start({ branch_id: card.branch.id, mode: 'remote', reason: reason as RemoteReason }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['branch-meetings'] }),
    onError: (err) => setError(toUserMessage(err, 'تعذر بدء الاجتماع')),
  });
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3" data-testid="bm-remote-start">
      <p className="flex items-center gap-1.5 text-sm text-gray-800">
        <Smartphone className="h-4 w-4 text-primary-700" />
        داخل الفرع: ابدأ الاجتماع من تطبيق الموبايل (يتحقق من موقعك).
      </p>
      <p className="text-xs text-gray-600">بره الفرع في شغل؟ ابدأه عن بُعد واختر السبب — رؤساء الأقسام يثبتونه من داخل الفرع.</p>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor={`bm-reason-${card.branch.id}`}>السبب</Label>
          <select
            id={`bm-reason-${card.branch.id}`}
            value={reason}
            onChange={(e) => setReason(e.target.value as RemoteReason)}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">اختر السبب…</option>
            {(Object.keys(REASON_LABEL) as RemoteReason[]).map((k) => (
              <option key={k} value={k}>
                {REASON_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <Button size="sm" variant="outline" disabled={!reason} loading={start.isPending} onClick={() => start.mutate()} data-testid="bm-start-remote">
          بدء الاجتماع عن بُعد
        </Button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

function TodayCardView({ card }: { card: TodayCard }) {
  return (
    <Card className="space-y-3 p-4" data-testid="bm-card" data-branch={card.branch.name}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold text-gray-900">
            {card.branch.institute} — {card.branch.name}
          </p>
          <p className="text-xs text-gray-500">
            {ROLE_LABEL[card.role]}
            {card.departments.length > 0 && ` · ${card.departments.map((d) => DEPT_LABEL[d]).join('، ')}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {card.mode === 'remote' && <span className="text-xs text-gray-500">عن بُعد</span>}
          <StatusPill status={card.status} />
        </div>
      </div>
      {!card.has_manager && <p className="text-xs text-amber-700">لا مدير مسجَّل لهذا الفرع.</p>}
      {card.manager_on_leave && card.status === 'not_started' && <p className="text-xs text-gray-600">المدير في إجازة اليوم — اليوم معفى.</p>}
      {card.can_start && <RemoteStart card={card} />}
      {card.can_check_in && (
        <p className="flex items-center gap-1.5 rounded-lg bg-sky-50 p-2 text-sm text-sky-900" data-testid="bm-check-in-hint">
          <Smartphone className="h-4 w-4" />
          الاجتماع شغال — سجّل حضورك بالكود من تطبيق الموبايل.
        </p>
      )}
      {card.attended && <p className="text-xs text-emerald-700">سجّلت حضورك {card.attended === 'remote' ? 'عن بُعد' : 'من داخل الفرع'}.</p>}
      {card.meeting_id && (
        <Link to={`/branch-meetings/${card.meeting_id}`} className="inline-block text-sm font-medium text-primary-700 hover:underline" data-testid="bm-open">
          فتح المحضر
        </Link>
      )}
    </Card>
  );
}

function Today() {
  const { data, isLoading } = useQuery({ queryKey: ['branch-meetings', 'today'], queryFn: branchMeetingsApi.today, refetchInterval: 30_000 });
  const { data: meta } = useBranchMeetingsMeta();
  if (isLoading) return <Spinner />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600">
        {data ? dayLabel(data.date) : ''}
        {meta && ` · الاجتماع من ${clock(meta.window.start)} إلى ${clock(meta.window.end)}، والمحضر يُقفل ${clock(meta.window.end + meta.window.close_grace)}`}
      </p>
      {data && !data.working_day && <p className="text-sm text-gray-500">اليوم ليس يوم عمل.</p>}
      {!data?.cards.length ? (
        <EmptyState icon={CalendarCheck2} title="لا فروع مفعّل لها الاجتماع اليومي" />
      ) : (
        data.cards.map((c) => <TodayCardView key={c.branch.id} card={c} />)
      )}
    </div>
  );
}

// --- السجل والتقرير ---------------------------------------------------------------------

function History() {
  const [month, setMonth] = useState(thisMonth);
  const { data, isLoading } = useQuery({ queryKey: ['branch-meetings', 'history', month], queryFn: () => branchMeetingsApi.history(month) });
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Label htmlFor="bm-history-month">الشهر</Label>
        <input id="bm-history-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-gray-300 px-2 py-1 text-sm" />
      </div>
      {isLoading ? (
        <Spinner />
      ) : !data?.length ? (
        <EmptyState icon={CalendarCheck2} title="لا اجتماعات في هذا الشهر" />
      ) : (
        <Card className="divide-y divide-gray-100 overflow-hidden">
          {data.map((r) => (
            <Link key={r.id} to={`/branch-meetings/${r.id}`} className="block px-4 py-3 hover:bg-gray-50" data-testid="bm-history-row">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-gray-900">
                  {dayLabel(r.date)} — {r.branch.name}
                </span>
                <StatusPill status={r.status} />
              </div>
              <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-gray-500">
                {r.manager && <span>{r.manager.full_name}</span>}
                {r.mode === 'remote' && <span>عن بُعد{r.remote_reason ? ` (${REASON_LABEL[r.remote_reason]})` : ''}</span>}
                {r.over_remote_limit && <span className="text-amber-700">بعد حد أيام «عن بُعد»</span>}
                {r.absent > 0 && <span className="text-red-700">غياب: {r.absent}</span>}
                {r.closed_by_system && r.status !== 'missed' && r.status !== 'exempt' && <span>قفله النظام</span>}
              </div>
            </Link>
          ))}
        </Card>
      )}
    </div>
  );
}

function Report() {
  const [month, setMonth] = useState(thisMonth);
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'report', month], queryFn: () => branchMeetingsApi.report(month) });
  return (
    <div className="space-y-3" data-testid="bm-report">
      <div className="flex items-center gap-2">
        <Label htmlFor="bm-month">الشهر</Label>
        <input id="bm-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-gray-300 px-2 py-1 text-sm" />
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقرير')}</p>
      ) : !data?.rows.length ? (
        <EmptyState icon={CalendarCheck2} title="لا فروع مفعّل لها الاجتماع اليومي" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-600">
              <tr>
                <th className="px-3 py-2 text-start">الفرع</th>
                <th className="px-3 py-2">أيام العمل</th>
                <th className="px-3 py-2">تم</th>
                <th className="px-3 py-2">ناقص</th>
                <th className="px-3 py-2">إثبات ضعيف</th>
                <th className="px-3 py-2">لم يُعقد</th>
                <th className="px-3 py-2">معفى</th>
                <th className="px-3 py-2">عن بُعد</th>
                <th className="px-3 py-2">غياب رؤساء الأقسام</th>
                <th className="px-3 py-2">إنذارات</th>
                <th className="px-3 py-2">النسبة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.map((r) => (
                <tr key={r.branch.id} data-testid="bm-report-row">
                  <td className="px-3 py-2">
                    {r.branch.institute} — {r.branch.name}
                  </td>
                  <td className="px-3 py-2 text-center">{r.working_days}</td>
                  <td className="px-3 py-2 text-center">{r.held}</td>
                  <td className="px-3 py-2 text-center">{r.partial}</td>
                  <td className="px-3 py-2 text-center">{r.weak}</td>
                  <td className={cn('px-3 py-2 text-center', r.missed ? 'font-semibold text-red-700' : '')} data-testid="bm-report-missed">
                    {r.missed}
                  </td>
                  <td className="px-3 py-2 text-center">{r.exempt}</td>
                  <td className="px-3 py-2 text-center">
                    {r.remote}
                    {r.over_remote_limit > 0 && <span className="text-amber-700"> ({r.over_remote_limit} فوق الحد)</span>}
                  </td>
                  <td className="px-3 py-2 text-center">{r.head_absences}</td>
                  <td className={cn('px-3 py-2 text-center', r.warnings ? 'font-semibold text-red-700' : '')}>{r.warnings}</td>
                  <td className="px-3 py-2 text-center" dir="ltr">
                    {r.rate === null ? '—' : `${r.rate}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="p-3 text-xs text-gray-500">النسبة = الاجتماعات المنعقدة (تم + ناقص + إثبات ضعيف) ÷ أيام العمل بدون الأيام المعفاة.</p>
        </Card>
      )}
    </div>
  );
}

// --- الإعدادات -------------------------------------------------------------------------------

function minutesOf(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function parseCoords(text: string): [number, number] | null {
  const parts = text.split(/[,،\s]+/).filter(Boolean).map(Number);
  if (parts.length !== 2 || parts.some((n) => Number.isNaN(n))) return null;
  return [parts[0], parts[1]];
}

type SiteDraft = { enabled: boolean; coords: string; radius: string };

function BranchSettingsRow({ b, draft, heads, quality, witnesses, onDraft, onHead, onQuality, onWitnesses }: {
  b: MeetingSettings['branches'][number];
  draft: SiteDraft;
  heads: Partial<Record<Department, string | null>>;
  quality: string[] | undefined;
  witnesses: string[] | undefined;
  onDraft: (d: SiteDraft) => void;
  onHead: (dept: Department, id: string | null) => void;
  onQuality: (ids: string[]) => void;
  onWitnesses: (ids: string[]) => void;
}) {
  const coordsOk = !draft.coords.trim() || parseCoords(draft.coords) !== null;
  return (
    <div className="space-y-3 p-3" data-testid="bm-branch-row" data-branch={b.name}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <p className="font-medium text-gray-900">
            {b.institute} — {b.name}
          </p>
          <p className="text-xs text-gray-500">المدير: {b.managers.map((m) => m.full_name).join('، ') || 'لا أحد'}</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => onDraft({ ...draft, enabled: e.target.checked })} data-testid="bm-enabled" />
          الاجتماع اليومي مطلوب
        </label>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
        <div>
          <Label htmlFor={`bm-coords-${b.id}`}>موقع الفرع (خط العرض، خط الطول — من خرائط جوجل)</Label>
          <Input id={`bm-coords-${b.id}`} dir="ltr" value={draft.coords} placeholder="24.7136, 46.6753" onChange={(e) => onDraft({ ...draft, coords: e.target.value })} />
          {!coordsOk && <p className="mt-1 text-xs text-red-600">اكتب رقمين بينهما فاصلة.</p>}
        </div>
        <div>
          <Label htmlFor={`bm-radius-${b.id}`}>النطاق (متر)</Label>
          <Input id={`bm-radius-${b.id}`} type="number" min={20} max={5000} value={draft.radius} placeholder="الافتراضي" onChange={(e) => onDraft({ ...draft, radius: e.target.value })} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {(Object.keys(DEPT_LABEL) as Department[]).map((dept) => {
          const current = dept in heads ? heads[dept] : b.heads[dept]?.id ?? null;
          return (
            <RecipientPicker
              key={dept}
              id={`bm-head-${b.id}-${dept}`}
              label={`رئيس ${DEPT_LABEL[dept]}`}
              value={current ? [current] : []}
              onChange={(v) => onHead(dept, v.length ? v[v.length - 1] : null)}
            />
          );
        })}
        <RecipientPicker
          id={`bm-quality-${b.id}`}
          label="متابعة الجودة (يقرأ محاضر الفرع)"
          value={quality ?? b.quality.map((q) => q.id)}
          onChange={(v) => onQuality(v.slice(0, 10))}
        />
        <RecipientPicker
          id={`bm-witnesses-${b.id}`}
          label="موظفون آخرون يحضرون الاجتماع (شهود)"
          value={witnesses ?? b.witnesses.map((w) => w.id)}
          onChange={(v) => onWitnesses(v.slice(0, 30))}
        />
      </div>
    </div>
  );
}

/** «خانات تقارير الأقسام» المشتركة لكل الفروع: تُضاف وتُزال من هنا؛ التقارير المكتوبة تحتفظ بقيمها. */
function SharedFieldsCard({ data }: { data: MeetingSettings }) {
  const queryClient = useQueryClient();
  const [dept, setDept] = useState<Department>('finance');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [required, setRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'settings'] });
  const add = useMutation({
    mutationFn: () => branchMeetingsApi.addField({ department: dept, label, kind, required, branch_id: null }),
    onSuccess: () => {
      setLabel('');
      setRequired(false);
      setError(null);
      refresh();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت إضافة الخانة')),
  });
  const remove = useMutation({
    mutationFn: (id: string) => branchMeetingsApi.removeField(id),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذرت إزالة الخانة')),
  });
  const fields = data.fields.filter((f) => f.department === dept);
  return (
    <Card className="space-y-3 p-4" data-testid="bm-fields">
      <div>
        <h3 className="font-semibold text-gray-900">خانات تقارير الأقسام</h3>
        <p className="mt-1 text-xs text-gray-500">
          كل قسم يملأ تقريره اليومي من الخانات دي، والمدير يعتمده. الخانة اللي تتشال تختفي من التقارير الجديدة بس، والتقارير المكتوبة قبلها تفضل بقيمها. رئيس القسم يقدر يزود خانات خاصة بفرعه من المحضر.
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(DEPT_LABEL) as Department[]).map((d) => (
          <Chip key={d} active={dept === d} onClick={() => setDept(d)}>
            {DEPT_LABEL[d]}
          </Chip>
        ))}
      </div>
      <ul className="divide-y divide-gray-100 text-sm" data-testid="bm-fields-list">
        {fields.map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-2 py-1.5" data-testid="bm-shared-field" data-label={f.label}>
            <span>
              {f.label} <span className="text-xs text-gray-500">({KIND_LABEL[f.kind]}{f.required ? ' · مطلوبة' : ''})</span>
            </span>
            <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => remove.mutate(f.id)} data-testid="bm-shared-field-remove">
              إزالة
            </button>
          </li>
        ))}
        {!fields.length && <li className="py-2 text-gray-400">لا خانات لهذا القسم.</li>}
      </ul>
      <div className="grid items-end gap-2 sm:grid-cols-[1fr_9rem_auto_auto]">
        <div>
          <Label htmlFor="bm-field-label">خانة جديدة في {DEPT_LABEL[dept]}</Label>
          <Input id="bm-field-label" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="bm-field-kind">النوع</Label>
          <select id="bm-field-kind" value={kind} onChange={(e) => setKind(e.target.value as FieldKind)} className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
            {(Object.keys(KIND_LABEL) as FieldKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-1.5 pb-2 text-sm">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
          مطلوبة
        </label>
        <Button size="sm" variant="outline" disabled={!label.trim()} loading={add.isPending} onClick={() => add.mutate()} data-testid="bm-field-add">
          إضافة الخانة
        </Button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Card>
  );
}

function SettingsPanel() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['branch-meetings', 'settings'], queryFn: branchMeetingsApi.settings });
  const [values, setValues] = useState<Record<string, number | number[]>>({});
  const [sites, setSites] = useState<Record<string, SiteDraft>>({});
  const [heads, setHeads] = useState<Record<string, Partial<Record<Department, string | null>>>>({});
  const [quality, setQuality] = useState<Record<string, string[]>>({});
  const [witnesses, setWitnesses] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaveUser, setLeaveUser] = useState<string[]>([]);
  const [leaveStart, setLeaveStart] = useState('');
  const [leaveEnd, setLeaveEnd] = useState('');
  const [holiday, setHoliday] = useState('');
  const [holidayLabel, setHolidayLabel] = useState('');
  const apply = (out: MeetingSettings) => {
    queryClient.setQueryData(['branch-meetings', 'settings'], out);
    void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'today'] });
    void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'meta'] });
  };
  const fail = (err: unknown) => setError(toUserMessage(err, 'تعذر الحفظ'));
  const save = useMutation({
    mutationFn: () => {
      const sitesOut: Record<string, unknown> = {};
      for (const [id, d] of Object.entries(sites)) {
        const c = parseCoords(d.coords);
        sitesOut[id] = { enabled: d.enabled, latitude: c ? c[0] : null, longitude: c ? c[1] : null, radius_m: d.radius ? Number(d.radius) : null };
      }
      return branchMeetingsApi.saveSettings({ ...values, sites: sitesOut, heads, quality, witnesses });
    },
    onSuccess: (out) => {
      apply(out);
      setValues({});
      setSites({});
      setHeads({});
      setQuality({});
      setWitnesses({});
      setError(null);
      setMessage('تم الحفظ');
    },
    onError: fail,
  });
  const addLeave = useMutation({
    mutationFn: () => branchMeetingsApi.addLeave({ user_id: leaveUser[0], start: leaveStart, end: leaveEnd || leaveStart }),
    onSuccess: (out) => {
      apply(out);
      setLeaveUser([]);
      setLeaveStart('');
      setLeaveEnd('');
      setError(null);
    },
    onError: fail,
  });
  const removeLeave = useMutation({ mutationFn: (id: string) => branchMeetingsApi.removeLeave(id), onSuccess: apply, onError: fail });
  const addHoliday = useMutation({
    mutationFn: () => branchMeetingsApi.addHoliday({ date: holiday, label: holidayLabel }),
    onSuccess: (out) => {
      apply(out);
      setHoliday('');
      setHolidayLabel('');
      setError(null);
    },
    onError: fail,
  });
  const removeHoliday = useMutation({ mutationFn: (id: string) => branchMeetingsApi.removeHoliday(id), onSuccess: apply, onError: fail });
  if (isLoading || !data) return <Spinner />;
  const val = <K extends keyof MeetingSettings>(k: K) => (k in values ? values[k as string] : data[k]) as MeetingSettings[K];
  const set = (k: string, v: number | number[]) => {
    setValues((p) => ({ ...p, [k]: v }));
    setMessage(null);
  };
  const offDays = val('off_days');
  const dirty = Object.keys(values).length + Object.keys(sites).length + Object.keys(heads).length + Object.keys(quality).length + Object.keys(witnesses).length > 0;
  const draftOf = (b: MeetingSettings['branches'][number]): SiteDraft =>
    sites[b.id] ?? { enabled: b.enabled, coords: b.latitude !== null && b.longitude !== null ? `${b.latitude}, ${b.longitude}` : '', radius: b.radius_m ? String(b.radius_m) : '' };
  return (
    <div className="space-y-4" data-testid="bm-settings">
      <Card className="space-y-3 p-4">
        <h3 className="font-semibold text-gray-900">المواعيد والحدود</h3>
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <Label htmlFor="bm-start">بداية الاجتماع</Label>
            <Input id="bm-start" type="time" value={clock(val('window_start'))} onChange={(e) => set('window_start', minutesOf(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="bm-end">آخر موعد للبدء</Label>
            <Input id="bm-end" type="time" value={clock(val('window_end'))} onChange={(e) => set('window_end', minutesOf(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="bm-remind">التنبيه قبل آخر موعد (دقيقة)</Label>
            <Input id="bm-remind" type="number" min={0} max={120} value={val('remind_before')} onChange={(e) => set('remind_before', Number(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="bm-grace">قفل المحضر بعد آخر موعد (دقيقة)</Label>
            <Input id="bm-grace" type="number" min={0} max={240} value={val('close_grace')} onChange={(e) => set('close_grace', Number(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="bm-remote-days">أيام «عن بُعد» في الشهر</Label>
            <Input id="bm-remote-days" type="number" min={0} max={31} value={val('remote_days')} onChange={(e) => set('remote_days', Number(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="bm-absence">الإنذار بعد غياب (يوم في الشهر)</Label>
            <Input id="bm-absence" type="number" min={1} max={31} value={val('absence_limit')} onChange={(e) => set('absence_limit', Number(e.target.value))} />
          </div>
          <div>
            <Label htmlFor="bm-radius">نطاق الفرع الافتراضي (متر)</Label>
            <Input id="bm-radius" type="number" min={20} max={5000} value={val('radius_m')} onChange={(e) => set('radius_m', Number(e.target.value))} />
          </div>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-gray-800">الإجازة الأسبوعية</legend>
          <div className="flex flex-wrap gap-3">
            {WEEKDAYS.map(([n, label]) => (
              <label key={n} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={offDays.includes(n)}
                  onChange={(e) => set('off_days', e.target.checked ? [...offDays, n] : offDays.filter((d) => d !== n))}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-gray-100 p-4">
          <h3 className="font-semibold text-gray-900">الفروع ورؤساء الأقسام</h3>
          <p className="mt-1 text-xs text-gray-500">
            فعّل الاجتماع للفرع بعد تحديد موقعه. رئيس كل قسم يسجّل حضوره من موبايله؛ ممكن شخص واحد يمسك أكثر من قسم. الموارد البشرية تظهر في محضر الفرع لما يتحدد لها رئيس. متابعة الجودة تقرأ محاضر الفرع وتقريره الشهري ولا تكتب فيها. باقي موظفي الفرع لا يرون شيئًا إلا من تضيفه في «يحضرون الاجتماع» (يسجّل حضوره شاهدًا)؛ مدير الفرع والإقليمي والتنفيذي يرونه بحكم دورهم.
          </p>
        </div>
        <div className="divide-y divide-gray-100">
          {data.branches.map((b) => (
            <BranchSettingsRow
              key={b.id}
              b={b}
              draft={draftOf(b)}
              heads={heads[b.id] ?? {}}
              quality={quality[b.id]}
              witnesses={witnesses[b.id]}
              onDraft={(d) => {
                setSites((p) => ({ ...p, [b.id]: d }));
                setMessage(null);
              }}
              onHead={(dept, id) => {
                setHeads((p) => ({ ...p, [b.id]: { ...(p[b.id] ?? {}), [dept]: id } }));
                setMessage(null);
              }}
              onQuality={(ids) => {
                setQuality((p) => ({ ...p, [b.id]: ids }));
                setMessage(null);
              }}
              onWitnesses={(ids) => {
                setWitnesses((p) => ({ ...p, [b.id]: ids }));
                setMessage(null);
              }}
            />
          ))}
        </div>
      </Card>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        {message && <span className="text-xs text-emerald-700" data-testid="bm-settings-msg">{message}</span>}
        <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="bm-settings-save">
          حفظ الإعدادات
        </Button>
      </div>

      <SharedFieldsCard data={data} />

      <Card className="space-y-3 p-4">
        <h3 className="font-semibold text-gray-900">الإجازات</h3>
        <p className="text-xs text-gray-500">إجازة المدير تعفي يومه من الاجتماع، وإجازة رئيس القسم لا تُحسب غيابًا.</p>
        <div className="grid items-end gap-2 sm:grid-cols-[1fr_10rem_10rem_auto]">
          <RecipientPicker id="bm-leave-user" label="الموظف" value={leaveUser} onChange={(v) => setLeaveUser(v.length ? [v[v.length - 1]] : [])} />
          <div>
            <Label htmlFor="bm-leave-start">من</Label>
            <Input id="bm-leave-start" type="date" value={leaveStart} onChange={(e) => setLeaveStart(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="bm-leave-end">إلى</Label>
            <Input id="bm-leave-end" type="date" value={leaveEnd} onChange={(e) => setLeaveEnd(e.target.value)} />
          </div>
          <Button size="sm" variant="outline" disabled={!leaveUser.length || !leaveStart} loading={addLeave.isPending} onClick={() => addLeave.mutate()} data-testid="bm-leave-add">
            إضافة
          </Button>
        </div>
        {data.leaves.length > 0 && (
          <ul className="divide-y divide-gray-100 text-sm" data-testid="bm-leaves">
            {data.leaves.map((l) => (
              <li key={l.id} className="flex items-center justify-between py-2">
                <span>
                  {l.user.full_name} — {l.start === l.end ? l.start : `${l.start} إلى ${l.end}`}
                </span>
                <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => removeLeave.mutate(l.id)}>
                  حذف
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="space-y-3 p-4">
        <h3 className="font-semibold text-gray-900">الإجازات الرسمية</h3>
        <div className="grid items-end gap-2 sm:grid-cols-[10rem_1fr_auto]">
          <div>
            <Label htmlFor="bm-holiday">اليوم</Label>
            <Input id="bm-holiday" type="date" value={holiday} onChange={(e) => setHoliday(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="bm-holiday-label">الاسم (اختياري)</Label>
            <Input id="bm-holiday-label" value={holidayLabel} maxLength={120} onChange={(e) => setHolidayLabel(e.target.value)} />
          </div>
          <Button size="sm" variant="outline" disabled={!holiday} loading={addHoliday.isPending} onClick={() => addHoliday.mutate()} data-testid="bm-holiday-add">
            إضافة
          </Button>
        </div>
        {data.holidays.length > 0 && (
          <ul className="divide-y divide-gray-100 text-sm">
            {data.holidays.map((h) => (
              <li key={h.id} className="flex items-center justify-between py-2">
                <span>
                  {h.date}
                  {h.label && ` — ${h.label}`}
                </span>
                <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => removeHoliday.mutate(h.id)}>
                  حذف
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// --- التقرير الشامل الأسبوعي -----------------------------------------------------------------

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** السبت اللي بيبدأ به الأسبوع. */
function saturdayOf(d: Date): string {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 1) % 7));
  return isoDay(out);
}

function shiftWeek(iso: string, weeks: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDay(new Date(y, m - 1, d + 7 * weeks));
}

function shortDay(iso: string): string {
  return new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'long' }).format(new Date(`${iso}T12:00:00`));
}

function pct(v: number | null): string {
  return v === null ? '—' : `${v}%`;
}

function WeeklyOverview() {
  const [week, setWeek] = useState(() => saturdayOf(new Date()));
  const { data, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'weekly-overview', week], queryFn: () => branchMeetingsApi.weeklyOverview(week) });
  return (
    <div className="space-y-3" data-testid="bm-weekly">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" aria-label="الأسبوع السابق" onClick={() => setWeek((w) => shiftWeek(w, -1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        <span className="text-sm font-medium text-gray-800" data-testid="bm-weekly-range">
          {data ? `${shortDay(data.week_start)} – ${shortDay(data.week_end)}` : '…'}
        </span>
        <Button size="sm" variant="ghost" aria-label="الأسبوع التالي" onClick={() => setWeek((w) => shiftWeek(w, 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر تحميل التقرير')}</p>
      ) : !data?.rows.length ? (
        <EmptyState icon={CalendarCheck2} title="لا اجتماعات في هذا الأسبوع" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-600">
              <tr>
                <th className="px-3 py-2 text-start">الفرع</th>
                <th className="px-3 py-2">الاجتماعات</th>
                <th className="px-3 py-2">التوصيات المنجزة</th>
                <th className="px-3 py-2">نسبة الإنجاز</th>
                <th className="px-3 py-2">التسليم</th>
                <th className="px-3 py-2">تقييم الأسبوع</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.map((r) => (
                <tr key={r.branch.id} data-testid="bm-weekly-row" data-branch={r.branch.name}>
                  <td className="px-3 py-2">
                    {r.branch.institute} — {r.branch.name}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {r.held} / {r.working_days} <span className="text-xs text-gray-500" dir="ltr">({pct(r.meetings_rate)})</span>
                  </td>
                  <td className="px-3 py-2 text-center">
                    {r.actions_done} / {r.actions_total}
                  </td>
                  <td className="px-3 py-2 text-center font-semibold" dir="ltr">
                    {pct(r.achievement)}
                  </td>
                  <td className={cn('px-3 py-2 text-center text-xs', r.submitted_at ? (r.late ? 'text-amber-700' : 'text-emerald-700') : r.late ? 'text-red-700' : 'text-gray-500')}>
                    {r.submitted_at ? (r.late ? 'سُلّم متأخرًا' : 'سُلّم') : r.late ? 'متأخر — لم يُسلّم' : 'لم يُسلّم بعد'}
                  </td>
                  <td className={cn('px-3 py-2 text-center font-semibold', scoreTone(r.score, data.evaluation.alert))} dir="ltr" data-testid="bm-weekly-score">
                    {scoreText(r.score)}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {r.report_id && (
                      <Link to={`/branch-meetings/weekly/${r.report_id}`} className="text-sm font-medium text-primary-700 hover:underline" data-testid="bm-weekly-open">
                        فتح
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="p-3 text-xs text-gray-500">نسبة الإنجاز = التوصيات اللي تمت لحد آخر الأسبوع ÷ توصيات الأسبوع (ومعها المفتوح من قبله)، من غير الملغاة. تقييم الأسبوع من الاجتماعات وتقارير الأقسام والتوصيات والتقرير الأسبوعي وزيارات الفصول — افتح التقرير تشوف التفاصيل.</p>
        </Card>
      )}
      {data?.evaluation.can_edit && <WeekEvalConfig settings={data.evaluation} />}
    </div>
  );
}

type Tab = 'today' | 'history' | 'report' | 'weekly' | 'wka' | 'classes' | 'marketers' | 'settings';
const TABS: Tab[] = ['today', 'history', 'report', 'weekly', 'wka', 'classes', 'marketers', 'settings'];

export function BranchMeetingsPage() {
  const { data: meta } = useBranchMeetingsMeta();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab') as Tab | null;
  const tab: Tab = asked && TABS.includes(asked) ? asked : 'today';
  const setTab = (k: Tab) => setParams(k === 'today' ? {} : { tab: k }, { replace: true });
  const tabs: Array<[Tab, string]> = [
    ['today', 'اليوم'],
    ['history', 'السجل'],
    ...(meta?.can_report ? ([['weekly', 'التقرير الأسبوعي'], ['report', 'تقرير الشهر']] as Array<[Tab, string]>) : []),
    ...(meta?.can_wka ? ([['wka', 'معيار WKA']] as Array<[Tab, string]>) : []),
    ...(meta?.can_class_visits ? ([['classes', 'زيارات الفصول']] as Array<[Tab, string]>) : []),
    ...(meta?.can_marketers ? ([['marketers', 'المسوقين']] as Array<[Tab, string]>) : []),
    ...(meta?.can_manage ? ([['settings', 'الإعدادات']] as Array<[Tab, string]>) : []),
  ];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
          <Users className="h-5 w-5 text-primary-700" />
          متابعة الفروع — الاجتماع اليومي
        </h2>
        <p className="text-sm text-gray-500">النظام هو اللي بيحدد إن الاجتماع اتعمل: كود متغير كل دقيقة، وموقع موبايل كل حاضر، وتأكيد اتنين على الأقل غير المدير.</p>
      </div>
      <div className="flex flex-wrap gap-1.5" data-testid="bm-tabs">
        {tabs.map(([k, label]) => (
          <Chip key={k} active={tab === k} onClick={() => setTab(k)}>
            {label}
          </Chip>
        ))}
      </div>
      {tab === 'today' && <Today />}
      {tab === 'history' && <History />}
      {tab === 'weekly' && <WeeklyOverview />}
      {tab === 'report' && <Report />}
      {tab === 'wka' && <WkaOverview canConfig={Boolean(meta?.can_wka_config)} canAnalyze={Boolean(meta?.can_wka_analysis)} />}
      {tab === 'classes' && <ClassVisitsTab />}
      {tab === 'marketers' && <MarketersTab />}
      {tab === 'settings' && <SettingsPanel />}
    </div>
  );
}

// --- المحضر ------------------------------------------------------------------------------

function CodePanel({ id }: { id: string }) {
  const { data } = useQuery({ queryKey: ['branch-meetings', 'code', id], queryFn: () => branchMeetingsApi.code(id), refetchInterval: 5_000 });
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!data) return;
    setLeft(data.seconds);
    const t = window.setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [data]);
  return (
    <Card className="space-y-1 p-4 text-center">
      <p className="text-sm text-gray-600">كود الحضور — يكتبه كل رئيس قسم من موبايله</p>
      <p className="font-mono text-4xl font-bold tracking-[0.3em] text-primary-800" dir="ltr" data-testid="bm-code">
        {data?.code ?? '······'}
      </p>
      <p className="text-xs text-gray-500">يتغير بعد {left} ثانية</p>
    </Card>
  );
}

const STATE_LABEL: Record<string, [string, string]> = {
  in_branch: ['من داخل الفرع', 'text-emerald-700'],
  remote: ['عن بُعد', 'text-sky-700'],
  pending: ['لم يسجّل بعد', 'text-gray-500'],
  absent: ['غائب', 'text-red-700'],
  leave: ['في إجازة', 'text-gray-500'],
};

function shownValue(f: ItemField): string {
  if (f.kind === 'yesno') return f.value === 'yes' ? 'نعم' : f.value === 'no' ? 'لا' : '';
  return f.value;
}

function FieldInput({ f, value, onChange }: { f: ItemField; value: string; onChange: (v: string) => void }) {
  const id = `bm-field-${f.id}`;
  if (f.kind === 'yesno') {
    return (
      <select id={id} data-label={f.label} value={value} onChange={(e) => onChange(e.target.value)} className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
        <option value="">—</option>
        <option value="yes">نعم</option>
        <option value="no">لا</option>
      </select>
    );
  }
  if (f.kind === 'number') {
    return <Input id={id} data-label={f.label} dir="ltr" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <textarea
      id={id}
      data-label={f.label}
      rows={2}
      maxLength={2000}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
    />
  );
}

/** خانة خاصة بالفرع يضيفها رئيس القسم أو مدير الفرع؛ تظهر في تقارير الفرع من بعدها. */
function AddBranchField({ meeting, item, onDone }: { meeting: Meeting; item: MeetingItem; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => branchMeetingsApi.addField({ department: item.department, label, kind, required: false, branch_id: meeting.branch.id }),
    onSuccess: () => {
      setLabel('');
      setOpen(false);
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت إضافة الخانة')),
  });
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1 text-xs font-medium text-primary-700 hover:underline" data-testid={`bm-newfield-open-${item.department}`}>
        <Plus className="h-3.5 w-3.5" />
        خانة جديدة لفرعنا
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-lg bg-gray-50 p-2">
      <div className="grid items-end gap-2 sm:grid-cols-[1fr_8rem_auto]">
        <div>
          <Label htmlFor={`bm-newfield-${item.department}`}>اسم الخانة</Label>
          <Input id={`bm-newfield-${item.department}`} value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div>
          <Label htmlFor={`bm-newfield-kind-${item.department}`}>النوع</Label>
          <select
            id={`bm-newfield-kind-${item.department}`}
            value={kind}
            onChange={(e) => setKind(e.target.value as FieldKind)}
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          >
            {(Object.keys(KIND_LABEL) as FieldKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="outline" disabled={!label.trim()} loading={add.isPending} onClick={() => add.mutate()} data-testid={`bm-newfield-add-${item.department}`}>
            إضافة
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            إلغاء
          </Button>
        </div>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

function ApproveBox({ meeting, item }: { meeting: Meeting; item: MeetingItem }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState(item.review);
  const [error, setError] = useState<string | null>(null);
  const approve = useMutation({
    mutationFn: () => branchMeetingsApi.approve(meeting.id, { department: item.department, note }),
    onSuccess: (m) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', meeting.id], m);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الاعتماد')),
  });
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 p-2">
      <Label htmlFor={`bm-review-${item.department}`}>ملاحظات المدير وتوجيهاته (اختياري)</Label>
      <textarea
        id={`bm-review-${item.department}`}
        rows={2}
        maxLength={2000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
      />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button size="sm" loading={approve.isPending} onClick={() => approve.mutate()} data-testid={`bm-approve-${item.department}`}>
          {item.approved_at ? 'تحديث الاعتماد' : 'اعتماد التقرير'}
        </Button>
      </div>
    </div>
  );
}

function ItemBox({ meeting, item }: { meeting: Meeting; item: MeetingItem }) {
  const queryClient = useQueryClient();
  const editable = item.fields.filter((f) => f.scope === 'shared' || f.scope === 'branch');
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'meeting', meeting.id] });
  const save = useMutation({
    mutationFn: () => branchMeetingsApi.item(meeting.id, { department: item.department, values: draft ?? {} }),
    onSuccess: (m) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', meeting.id], m);
      setDraft(null);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const removeField = useMutation({
    mutationFn: (id: string) => branchMeetingsApi.removeField(id),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذرت إزالة الخانة')),
  });
  const values: Record<string, string> = draft ?? Object.fromEntries(editable.map((f) => [f.id, f.value]));
  const filled = item.fields.filter((f) => f.value);
  return (
    <div className="space-y-3 p-4" data-testid="bm-item" data-dept={item.department}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-gray-900">{item.label}</p>
        <p className="text-xs text-gray-500">
          {item.head ? `رئيس القسم: ${item.head.full_name}` : 'لا رئيس قسم محدد'}
          {item.author && ` · كتبه ${item.author.full_name}`}
        </p>
      </div>
      {item.can_edit ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {editable.map((f) => (
              <div key={f.id} className={cn(f.kind === 'text' && 'sm:col-span-2')} data-testid="bm-field">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`bm-field-${f.id}`}>
                    {f.label}
                    {f.required && <span className="text-red-600"> *</span>}
                    {f.scope === 'branch' && <span className="text-xs font-normal text-gray-500"> (خاصة بالفرع)</span>}
                  </Label>
                  {f.can_remove && (
                    <button
                      type="button"
                      aria-label={`إزالة خانة ${f.label}`}
                      title="إزالة الخانة من التقارير الجديدة"
                      onClick={() => removeField.mutate(f.id)}
                      className="text-gray-400 hover:text-red-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <FieldInput f={f} value={values[f.id] ?? ''} onChange={(v) => setDraft({ ...values, [f.id]: v })} />
              </div>
            ))}
          </div>
          {item.fields
            .filter((f) => f.scope === 'removed')
            .map((f) => (
              <p key={`${f.id}-${f.label}`} className="text-xs text-gray-500">
                {f.label} (خانة أُزيلت): {shownValue(f)}
              </p>
            ))}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {item.can_add_field ? <AddBranchField meeting={meeting} item={item} onDone={refresh} /> : <span />}
            <Button size="sm" disabled={!draft} loading={save.isPending} onClick={() => save.mutate()} data-testid={`bm-item-save-${item.department}`}>
              حفظ التقرير
            </Button>
          </div>
        </>
      ) : !filled.length ? (
        <p className="text-sm text-gray-400">لم يُكتب تقرير.</p>
      ) : (
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
          {filled.map((f) => (
            <div key={`${f.id}-${f.label}`} className={cn(f.kind === 'text' && 'sm:col-span-2')}>
              <dt className="text-xs text-gray-500">{f.label}</dt>
              <dd className="whitespace-pre-wrap text-gray-800" data-testid="bm-field-value">
                {shownValue(f)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {item.approved_at && (
        <div className="space-y-0.5 rounded-lg bg-emerald-50 p-2 text-sm" data-testid="bm-approved">
          <p className="flex items-center gap-1.5 font-medium text-emerald-800">
            <BadgeCheck className="h-4 w-4" />
            اعتمده {item.approved_by?.full_name ?? 'المدير'} {timeLabel(item.approved_at)}
          </p>
          {item.review && <p className="whitespace-pre-wrap text-gray-800">{item.review}</p>}
        </div>
      )}
      {!item.approved_at && item.written && !meeting.open && <p className="text-xs text-amber-700">لم يعتمده المدير.</p>}
      {item.can_approve && <ApproveBox key={item.approved_at ?? 'new'} meeting={meeting} item={item} />}
    </div>
  );
}

function Decisions({ meeting }: { meeting: Meeting }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => branchMeetingsApi.decisions(meeting.id, text ?? ''),
    onSuccess: (m) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', meeting.id], m);
      setText(null);
    },
  });
  const editable = meeting.open && meeting.is_manager;
  return (
    <Card className="space-y-2 p-4">
      <h3 className="font-semibold text-gray-900">القرارات</h3>
      {editable ? (
        <>
          <textarea
            id="bm-decisions"
            rows={4}
            maxLength={6000}
            value={text ?? meeting.decisions}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
          />
          <div className="flex justify-end">
            <Button size="sm" disabled={text === null} loading={save.isPending} onClick={() => save.mutate()} data-testid="bm-decisions-save">
              حفظ القرارات
            </Button>
          </div>
        </>
      ) : meeting.decisions ? (
        <p className="whitespace-pre-wrap text-sm text-gray-800" data-testid="bm-decisions-text">
          {meeting.decisions}
        </p>
      ) : (
        <p className="text-sm text-gray-400">لا قرارات.</p>
      )}
    </Card>
  );
}

/** «إنشاء مهمة» على توصية: تكليف عادي من «إنشاء مهمة» (رئيس القسم المعني افتراضيًا). */
function ActionOrder({ meeting, action, onDone }: { meeting: Meeting; action: MeetingAction; onDone: () => void }) {
  const head = action.department ? meeting.items.find((i) => i.department === action.department)?.head : null;
  const [open, setOpen] = useState(false);
  const [assignee, setAssignee] = useState<string[]>(head ? [head.id] : []);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const give = useMutation({
    mutationFn: () => branchMeetingsApi.orderTask(action.id, { assignee_id: assignee[0], note }),
    onSuccess: () => {
      setOpen(false);
      setNote('');
      setError(null);
      onDone();
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر التكليف')),
  });
  if (!open) {
    return (
      <button type="button" className="text-xs font-medium text-primary-700 hover:underline" onClick={() => setOpen(true)} data-testid="bm-action-order-open">
        إنشاء مهمة
      </button>
    );
  }
  return (
    <div className="mt-2 w-full space-y-2 rounded-lg bg-gray-50 p-2">
      <RecipientPicker id={`bm-order-${action.id}`} label="مين ينشئ المهمة على برنامج المهام" value={assignee} onChange={(v) => setAssignee(v.length ? [v[v.length - 1]] : [])} />
      <div>
        <Label htmlFor={`bm-order-note-${action.id}`}>ملاحظات (اختياري)</Label>
        <Input id={`bm-order-note-${action.id}`} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          إلغاء
        </Button>
        <Button size="sm" disabled={!assignee.length} loading={give.isPending} onClick={() => give.mutate()} data-testid="bm-action-order-send">
          إرسال التكليف
        </Button>
      </div>
    </div>
  );
}

const ORDER_STATE: Record<'open' | 'created' | 'replaced', string> = {
  open: 'بانتظار إنشاء المهمة',
  created: 'أُنشئت المهمة',
  replaced: 'نُقل',
};

const ACTION_STATE: Record<MeetingAction['status'], [string, string]> = {
  open: ['مفتوحة', 'text-amber-700'],
  done: ['تمت', 'text-emerald-700'],
  dropped: ['أُلغيت', 'text-gray-500'],
};

/** «التوصيات والمتابعات»: يكتبها المدير في المحضر، وتفضل مفتوحة في المحاضر اللي بعدها لحد ما تتم. */
function ActionsCard({ meeting }: { meeting: Meeting }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [dept, setDept] = useState<Department | ''>('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'meeting', meeting.id] });
  const add = useMutation({
    mutationFn: () => branchMeetingsApi.addAction(meeting.id, { text, department: dept }),
    onSuccess: (m) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', meeting.id], m);
      setText('');
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذرت الإضافة')),
  });
  const settle = useMutation({
    mutationFn: ({ id, status }: { id: string; status: MeetingAction['status'] }) => branchMeetingsApi.settleAction(id, status),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذر التحديث')),
  });
  if (!meeting.actions.length && !meeting.can_add_action) return null;
  return (
    <Card className="space-y-3 p-4" data-testid="bm-actions">
      <div>
        <h3 className="font-semibold text-gray-900">التوصيات والمتابعات</h3>
        <p className="text-xs text-gray-500">تفضل مفتوحة في محاضر الفرع اللي بعدها لحد ما تتعلّم «تمت»، ومنها تتحسب نسبة الإنجاز في التقرير الأسبوعي.</p>
      </div>
      {meeting.actions.length > 0 && (
        <ul className="divide-y divide-gray-100 text-sm">
          {meeting.actions.map((a) => {
            const [label, tone] = ACTION_STATE[a.status];
            return (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 py-2" data-testid="bm-action" data-status={a.status}>
                <div className="min-w-0 flex-1">
                  <p className={cn('whitespace-pre-wrap text-gray-800', a.status === 'dropped' && 'line-through')}>{a.text}</p>
                  <p className="text-xs text-gray-500">
                    {a.department ? DEPT_LABEL[a.department] : 'عامة'}
                    {a.carried && ` · من ${shortDay(a.date)}`}
                    {a.done_by && a.status === 'done' && ` · علّمها ${a.done_by.full_name}`}
                  </p>
                  {a.orders.map((o) => (
                    <p key={o.id} className="text-xs text-sky-800" data-testid="bm-action-order" data-status={o.status}>
                      مهمة: {o.assignee.full_name} — {ORDER_STATE[o.status]}
                      {o.mine && (
                        <Link to={`/task-orders/${o.id}`} className="ms-1 text-primary-700 hover:underline">
                          التكليف
                        </Link>
                      )}
                    </p>
                  ))}
                  {a.can_order && <ActionOrder meeting={meeting} action={a} onDone={refresh} />}
                </div>
                <div className="flex items-center gap-2">
                  <span className={cn('text-xs font-medium', tone)}>{label}</span>
                  {a.can_done && (
                    <Button size="sm" variant="outline" loading={settle.isPending && settle.variables?.id === a.id} onClick={() => settle.mutate({ id: a.id, status: 'done' })} data-testid="bm-action-done">
                      تمت
                    </Button>
                  )}
                  {a.can_manage && a.status === 'open' && (
                    <button type="button" className="text-xs text-gray-500 hover:text-red-600 hover:underline" onClick={() => settle.mutate({ id: a.id, status: 'dropped' })}>
                      إلغاء
                    </button>
                  )}
                  {a.can_manage && a.status !== 'open' && (
                    <button type="button" className="text-xs text-gray-500 hover:underline" onClick={() => settle.mutate({ id: a.id, status: 'open' })}>
                      إعادة فتح
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {meeting.can_add_action && (
        <div className="grid items-end gap-2 sm:grid-cols-[1fr_10rem_auto]">
          <div>
            <Label htmlFor="bm-action-text">توصية جديدة</Label>
            <Input id="bm-action-text" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="bm-action-dept">القسم المعني</Label>
            <select id="bm-action-dept" value={dept} onChange={(e) => setDept(e.target.value as Department | '')} className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">عامة</option>
              {(Object.keys(DEPT_LABEL) as Department[]).map((d) => (
                <option key={d} value={d}>
                  {DEPT_LABEL[d]}
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" variant="outline" disabled={!text.trim()} loading={add.isPending} onClick={() => add.mutate()} data-testid="bm-action-add">
            إضافة
          </Button>
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Card>
  );
}

function ConfirmBox({ meeting }: { meeting: Meeting }) {
  const queryClient = useQueryClient();
  const [objecting, setObjecting] = useState(false);
  const [note, setNote] = useState('');
  const confirm = useMutation({
    mutationFn: (objection: string) => branchMeetingsApi.confirm(meeting.id, objection),
    onSuccess: (m) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', meeting.id], m);
      setObjecting(false);
    },
  });
  if (meeting.my_attendance?.confirmed_at) {
    return <p className="flex items-center gap-1.5 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4" />أكدت حضورك والمحضر.</p>;
  }
  return (
    <Card className="space-y-2 p-4" data-testid="bm-confirm-box">
      <p className="text-sm text-gray-800">بعد ما تراجع المحضر:</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={confirm.isPending && !objecting} onClick={() => confirm.mutate('')} data-testid="bm-confirm">
          حضرت والمحضر صحيح
        </Button>
        <Button size="sm" variant="outline" onClick={() => setObjecting(true)}>
          عندي ملاحظة
        </Button>
      </div>
      {objecting && (
        <>
          <textarea id="bm-objection" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm" />
          <Button size="sm" disabled={!note.trim()} loading={confirm.isPending} onClick={() => confirm.mutate(note)}>
            تأكيد مع الملاحظة
          </Button>
        </>
      )}
    </Card>
  );
}

function MeetingDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: m, isLoading, error } = useQuery({
    queryKey: ['branch-meetings', 'meeting', id],
    queryFn: () => branchMeetingsApi.get(id),
    refetchInterval: (q) => (q.state.data?.open ? 10_000 : false),
  });
  const [closeError, setCloseError] = useState<string | null>(null);
  const close = useMutation({
    // A refresh already on its way would bring back the open minutes (and the code panel).
    onMutate: () => queryClient.cancelQueries({ queryKey: ['branch-meetings', 'meeting', id] }),
    mutationFn: () => branchMeetingsApi.close(id),
    onSuccess: (out) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', id], out);
      void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'today'] });
    },
    onError: (err) => setCloseError(toUserMessage(err, 'تعذر قفل المحضر')),
  });
  if (isLoading) return <Spinner />;
  if (error || !m) return <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر فتح المحضر')}</p>;
  const unconfirmed = m.attendance.filter((a) => !a.confirmed_at).length;
  return (
    <div className="mx-auto max-w-4xl space-y-4" data-testid="bm-meeting">
      <div className="flex items-center gap-2">
        <Link to="/branch-meetings" className="text-gray-500 hover:text-gray-800" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="text-lg font-semibold text-gray-900">
          اجتماع {m.branch.name} — {dayLabel(m.date)}
        </h2>
        <StatusPill status={m.status} />
      </div>
      <Card className="flex flex-wrap gap-x-6 gap-y-1 p-4 text-sm text-gray-700">
        <span>المدير: {m.manager?.full_name ?? '—'}</span>
        {m.started_at && <span>بدأ {timeLabel(m.started_at)}</span>}
        {m.mode === 'in_branch' && (
          <span className="flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" />
            من داخل الفرع{m.start_distance_m !== null && ` (${m.start_distance_m} متر)`}
          </span>
        )}
        {m.mode === 'remote' && (
          <span>
            عن بُعد{m.remote_reason && ` — ${REASON_LABEL[m.remote_reason]}`}
            {m.over_remote_limit && <span className="text-amber-700"> (بعد حد أيام «عن بُعد» — يُحسب ناقص)</span>}
          </span>
        )}
        {m.open && <span>المحضر يُقفل {timeLabel(m.close_by)}</span>}
        {m.closed_at && m.status !== 'missed' && m.status !== 'exempt' && (
          <span>{m.closed_by_system ? 'قفله النظام' : 'أُقفل'} {timeLabel(m.closed_at)}</span>
        )}
        <span data-testid="bm-proofs">
          إثبات من داخل الفرع: {m.proofs} (المطلوب {m.min_proofs} على الأقل غير المدير)
        </span>
      </Card>

      {m.status === 'missed' && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">لم يبدأ الاجتماع قبل آخر موعد — اليوم «لم يُعقد».</p>}
      {m.status === 'exempt' && <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-700">المدير كان في إجازة — اليوم معفى.</p>}
      {m.is_manager && m.open && <CodePanel id={m.id} />}

      {m.status !== 'missed' && m.status !== 'exempt' && (
        <>
          <Card className="overflow-hidden">
            <h3 className="border-b border-gray-100 p-4 font-semibold text-gray-900">الحضور</h3>
            <ul className="divide-y divide-gray-100 text-sm" data-testid="bm-attendance">
              {m.expected.map((e) => {
                const [label, tone] = STATE_LABEL[e.state];
                return (
                  <li key={e.user_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2" data-testid="bm-expected" data-state={e.state}>
                    <span>
                      {e.user?.full_name} <span className="text-xs text-gray-500">({e.departments.map((d) => DEPT_LABEL[d]).join('، ')})</span>
                    </span>
                    <span className={cn('text-xs font-medium', tone)}>{label}</span>
                  </li>
                );
              })}
              {m.attendance.map((a) => (
                <li key={a.user.id} className="space-y-0.5 px-4 py-2" data-testid="bm-attendee">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {a.user.full_name}
                      {a.role === 'witness' && <span className="text-xs text-gray-500"> (شاهد)</span>}
                    </span>
                    <span className="text-xs text-gray-600">
                      {a.kind === 'in_branch' ? `داخل الفرع${a.distance_m !== null ? ` · ${a.distance_m} متر` : ''}` : `عن بُعد${a.remote_reason ? ` · ${REASON_LABEL[a.remote_reason]}` : ''}`}
                      {' · '}
                      {timeLabel(a.checked_at)}
                      {' · '}
                      {a.confirmed_at ? <span className="text-emerald-700">أكد المحضر</span> : <span className="text-amber-700">لم يؤكد</span>}
                    </span>
                  </div>
                  {a.over_remote_limit && <p className="text-xs text-amber-700">بعد حد أيام «عن بُعد» — يُحسب غيابًا.</p>}
                  {a.objection && <p className="text-xs text-red-700">ملاحظة: {a.objection}</p>}
                </li>
              ))}
            </ul>
          </Card>

          <Card className="divide-y divide-gray-100 overflow-hidden">
            {m.items.map((item) => (
              <ItemBox key={`${item.department}-${item.updated_at ?? ''}`} meeting={m} item={item} />
            ))}
          </Card>
          <Decisions key={m.decisions} meeting={m} />
          <ActionsCard meeting={m} />
          {m.can_check_in && (
            <p className="flex items-center gap-1.5 rounded-lg bg-sky-50 p-3 text-sm text-sky-900">
              <Smartphone className="h-4 w-4" />
              سجّل حضورك بالكود من تطبيق الموبايل، وبعدها اكتب بندك من هنا أو من التطبيق.
            </p>
          )}
          {m.can_confirm && <ConfirmBox meeting={m} />}
          {m.can_close && (
            <Card className="space-y-2 p-4">
              {unconfirmed > 0 && <p className="text-xs text-amber-700">{unconfirmed} لم يؤكد المحضر بعد — القفل الآن يجعله «ناقص».</p>}
              {m.proofs < m.min_proofs && <p className="text-xs text-amber-700">أقل من {m.min_proofs} إثبات من داخل الفرع — القفل الآن يجعله «إثبات ضعيف».</p>}
              {closeError && <p className="text-sm text-red-600">{closeError}</p>}
              <div className="flex justify-end">
                <Button size="sm" loading={close.isPending} onClick={() => close.mutate()} data-testid="bm-close">
                  قفل المحضر
                </Button>
              </div>
            </Card>
          )}
          {!m.open && (m.absent.length > 0 || m.excused.length > 0) && (
            <Card className="space-y-1 p-4 text-sm">
              {m.absent.length > 0 && <p className="text-red-700">غاب بدون إجازة: {m.absent.map((u) => u.full_name).join('، ')}</p>}
              {m.excused.length > 0 && <p className="text-gray-600">في إجازة: {m.excused.map((u) => u.full_name).join('، ')}</p>}
            </Card>
          )}
          {m.started_at && <p className="text-xs text-gray-400">أُنشئ {formatDate(m.started_at)}</p>}
        </>
      )}
    </div>
  );
}

export function BranchMeetingDetailPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <MeetingDetail key={id} id={id} /> : null;
}

const DAY_STATUS: Record<WeeklyReport['days'][number]['status'], string> = {
  ...STATUS_LABEL,
  none: 'لا اجتماع',
  off: 'إجازة',
  upcoming: 'لم يأتِ بعد',
};

function fieldSummary(f: WeeklyReport['departments'][number]['fields'][number]): string {
  if (f.kind === 'number') return `${f.sum ?? 0}`;
  if (f.kind === 'yesno') return `نعم ${f.yes} · لا ${f.no}`;
  return `${f.count} يوم`;
}

function WeeklyNotes({ report }: { report: WeeklyReport }) {
  const queryClient = useQueryClient();
  const [notes, setNotes] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apply = (r: WeeklyReport) => {
    queryClient.setQueryData(['branch-meetings', 'weekly', report.id], r);
    void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'weekly-overview'] });
  };
  const save = useMutation({
    mutationFn: () => branchMeetingsApi.weeklyNotes(report.id, notes ?? ''),
    onSuccess: (r) => {
      apply(r);
      setNotes(null);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const submit = useMutation({
    mutationFn: async () => {
      if (notes !== null) await branchMeetingsApi.weeklyNotes(report.id, notes);
      return branchMeetingsApi.weeklySubmit(report.id);
    },
    onSuccess: (r) => {
      apply(r);
      setNotes(null);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر التسليم')),
  });
  return (
    <Card className="space-y-2 p-4 print:shadow-none">
      <h3 className="font-semibold text-gray-900">ملاحظات مدير الفرع على الأسبوع</h3>
      {report.can_edit ? (
        <>
          <textarea
            id="bm-weekly-notes"
            rows={4}
            maxLength={6000}
            value={notes ?? report.notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-white p-2 text-sm"
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!report.can_submit && <span className="text-xs text-gray-500">التسليم من {shortDay(report.submit_from)}</span>}
            <Button size="sm" variant="outline" disabled={notes === null} loading={save.isPending} onClick={() => save.mutate()} data-testid="bm-weekly-save">
              حفظ الملاحظات
            </Button>
            <Button size="sm" disabled={!report.can_submit} loading={submit.isPending} onClick={() => submit.mutate()} data-testid="bm-weekly-submit">
              تسليم التقرير
            </Button>
          </div>
          <p className="text-xs text-gray-500">بعد التسليم يتقفل التقرير، ونسبة الإنجاز تتثبت، والمدير التنفيذي والإقليمي والجودة يوصلهم إشعار.</p>
        </>
      ) : report.notes ? (
        <p className="whitespace-pre-wrap text-sm text-gray-800" data-testid="bm-weekly-notes-text">
          {report.notes}
        </p>
      ) : (
        <p className="text-sm text-gray-400">لا ملاحظات.</p>
      )}
    </Card>
  );
}

function WeeklyPage({ id }: { id: string }) {
  const { data: r, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'weekly', id], queryFn: () => branchMeetingsApi.weekly(id) });
  if (isLoading) return <Spinner />;
  if (error || !r) return <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر فتح التقرير')}</p>;
  return (
    <div className="mx-auto max-w-5xl space-y-4" data-testid="bm-weekly-report">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings" className="text-gray-500 hover:text-gray-800 print:hidden" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="flex-1 text-lg font-semibold text-gray-900">
          التقرير الشامل الأسبوعي — {r.branch.name} ({shortDay(r.week_start)} – {shortDay(r.week_end)})
        </h2>
        <Button size="sm" variant="outline" className="print:hidden" onClick={() => window.print()}>
          <Printer className="h-4 w-4" />
          طباعة
        </Button>
      </div>
      <WeekEvalCard ev={r.evaluation} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-gray-500">نسبة الإنجاز</p>
          <p className="text-2xl font-semibold text-gray-900" dir="ltr" data-testid="bm-weekly-achievement">
            {pct(r.achievement)}
          </p>
          <p className="text-xs text-gray-500">
            {r.actions_done} من {r.actions_total} توصية
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-gray-500">الاجتماعات المنعقدة</p>
          <p className="text-2xl font-semibold text-gray-900" dir="ltr">
            {pct(r.meetings_rate)}
          </p>
          <p className="text-xs text-gray-500">
            {r.counts.held + r.counts.partial + r.counts.weak} من {r.counts.working_days} يوم عمل
            {r.counts.missed > 0 && ` · لم يُعقد ${r.counts.missed}`}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-gray-500">التسليم</p>
          <p className={cn('text-lg font-semibold', r.submitted_at ? (r.late ? 'text-amber-700' : 'text-emerald-700') : r.late ? 'text-red-700' : 'text-gray-700')} data-testid="bm-weekly-state">
            {r.submitted_at ? (r.late ? 'سُلّم متأخرًا' : 'سُلّم') : r.late ? 'متأخر — لم يُسلّم' : 'لم يُسلّم بعد'}
          </p>
          <p className="text-xs text-gray-500">
            {r.submitted_at ? `${r.submitted_by?.full_name ?? ''} · ${formatDate(r.submitted_at)}` : `آخر موعد ${shortDay(r.deadline)}`}
          </p>
        </Card>
      </div>

      <Card className="overflow-x-auto">
        <h3 className="border-b border-gray-100 p-4 font-semibold text-gray-900">أيام الأسبوع</h3>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-gray-100">
            {r.days.map((d) => (
              <tr key={d.date} data-testid="bm-weekly-day" data-status={d.status}>
                <td className="px-4 py-2">{dayLabel(d.date)}</td>
                <td className="px-4 py-2">{DAY_STATUS[d.status]}{d.mode === 'remote' && ' · عن بُعد'}</td>
                <td className="px-4 py-2 text-xs text-gray-500">{d.absent > 0 && `غياب ${d.absent}`}</td>
                <td className="px-4 py-2 text-end print:hidden">
                  {d.meeting_id && (
                    <Link to={`/branch-meetings/${d.meeting_id}`} className="text-xs text-primary-700 hover:underline">
                      المحضر
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {r.departments.map((d) => (
        <Card key={d.department} className="space-y-2 p-4" data-testid="bm-weekly-dept" data-dept={d.department}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-gray-900">{d.label}</h3>
            <span className="text-xs text-gray-500">
              تقارير {d.days} · اعتمد المدير {d.approved}
            </span>
          </div>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
            {d.fields.map((f) => (
              <div key={f.label} className={cn(f.kind === 'text' && 'sm:col-span-2')} data-testid="bm-weekly-field" data-label={f.label}>
                <dt className="text-xs text-gray-500">{f.label}</dt>
                <dd className="font-medium text-gray-900">{f.kind === 'text' ? null : fieldSummary(f)}</dd>
                {f.kind === 'text' &&
                  f.entries.map((e) => (
                    <dd key={e.date} className="whitespace-pre-wrap text-gray-800">
                      <span className="text-xs text-gray-500">{shortDay(e.date)}: </span>
                      {e.value}
                    </dd>
                  ))}
              </div>
            ))}
          </dl>
        </Card>
      ))}

      {(r.decisions.length > 0 || r.directives.length > 0) && (
        <Card className="space-y-2 p-4">
          <h3 className="font-semibold text-gray-900">القرارات وتوجيهات المدير</h3>
          <ul className="space-y-1 text-sm">
            {r.decisions.map((d) => (
              <li key={`d-${d.date}`} className="whitespace-pre-wrap">
                <span className="text-xs text-gray-500">{shortDay(d.date)} · قرار: </span>
                {d.text}
              </li>
            ))}
            {r.directives.map((d) => (
              <li key={`r-${d.date}-${d.department}`} className="whitespace-pre-wrap">
                <span className="text-xs text-gray-500">
                  {shortDay(d.date)} · {d.label}:{' '}
                </span>
                {d.text}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="space-y-2 p-4">
        <h3 className="font-semibold text-gray-900">التوصيات والمتابعات</h3>
        {!r.actions.length ? (
          <p className="text-sm text-gray-400">لا توصيات هذا الأسبوع.</p>
        ) : (
          <ul className="divide-y divide-gray-100 text-sm">
            {r.actions.map((a) => {
              const [label, tone] = ACTION_STATE[a.status];
              return (
                <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 py-2" data-testid="bm-weekly-action" data-status={a.status}>
                  <div className="min-w-0 flex-1">
                    <p className={cn('whitespace-pre-wrap', a.status === 'dropped' && 'line-through text-gray-500')}>{a.text}</p>
                    <p className="text-xs text-gray-500">
                      {a.department ? DEPT_LABEL[a.department] : 'عامة'} · {shortDay(a.date)}
                      {a.carried && ' (من أسبوع سابق)'}
                    </p>
                  </div>
                  <span className={cn('text-xs font-medium', tone)}>{label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <WeeklyNotes key={r.submitted_at ?? 'draft'} report={r} />
    </div>
  );
}

export function BranchWeeklyPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <WeeklyPage key={id} id={id} /> : null;
}

export const BranchMeetingsPages = { List: BranchMeetingsPage, Detail: BranchMeetingDetailPage, Weekly: BranchWeeklyPage, Wka: BranchWkaPage, WkaAnalysis: WkaAnalysisPage };
