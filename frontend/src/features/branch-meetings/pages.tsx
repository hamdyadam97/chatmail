/**
 * «متابعة الفروع» — الاجتماع اليومي للفرع (9–10). مدير الفرع يبدؤه من التطبيق داخل
 * الفرع، أو «عن بُعد» بسبب. رؤساء الأقسام يسجّلون حضورهم بكود يتغير كل دقيقة من
 * موبايلاتهم (الموقع)، ويكتب كل قسم بنده، والمدير القرارات ويقفل المحضر. الحالة
 * يحددها النظام: تم / ناقص / إثبات ضعيف / لم يُعقد / معفى.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, CalendarCheck2, CheckCircle2, MapPin, Plus, Smartphone, Users, X } from 'lucide-react';
import { cn } from '../../shared/lib/cn';
import { Button, Card, EmptyState, Input, Label, Spinner } from '../../shared/ui';
import { toUserMessage } from '../../shared/api';
import { RecipientPicker } from '../correspondence/components';
import { formatDate } from '../approvals/components';
import type { AttachmentMeta } from '../correspondence/api';
import {
  branchMeetingsApi,
  clock,
  DEPT_LABEL,
  KIND_LABEL,
  REASON_LABEL,
  ROLE_LABEL,
  STATUS_LABEL,
  WEEKDAYS,
  type AttachMode,
  type CardStatus,
  type Department,
  type FieldKind,
  type ItemField,
  type Meeting,
  type MeetingAction,
  type MeetingItem,
  type MeetingMeta,
  type MeetingSettings,
  type NoneMark,
  type WeeklyReport,
  type RemoteReason,
  type TodayCard,
} from './api';
import { fieldSummary, groupEntries, PdfButton, SAMPLE_ID, sampleWeekly, useAutoPrint } from './report-tools';
import { BranchWkaPage, WkaOverview } from './wka';
import { Overview } from './overview';
import { History } from './history';
import { WeeklyOverview } from './weekly-view';
import { Report } from './month-view';
import { AnimatedNumber, Bar, Ring, SectionNav, STATUS_MARK, Timeline, TipLayer, toneHex, useBranchColor, type TimelineEvent } from './viz';
import { dayLabel, pct, riyadhMinutes, saturdayOf, shortDay, timeLabel, weekday } from './time';
import { WkaAnalysisPage } from './wka-analysis';
import { BranchCardPage } from './highlights';
import { MonthDetailPage } from './month-detail';
import { AttachSelect, BoxFileChip, BoxFilesByDay, BoxFilesEditor } from './box-files';
import { NoneBadge, NoneEditor, NoneSummary, NoneToggle } from './nothing-new';
import { ComparePage } from './compare';
import { ClassVisitsTab } from './class-visits';
import { MarketersTab } from './marketers';
import { EmployeeEvalsTab } from './employee-evals';
import { scoreText, WeekEvalCard } from './week-eval';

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
    <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE[status])} data-testid="bm-status" data-status={status}>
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

/** مكان الدقيقة على خط الاجتماع (من فتح البداية لقفل المحضر). */
function railAt(minute: number, w: MeetingMeta['window']): number {
  const end = w.end + w.close_grace;
  return Math.max(0, Math.min(100, ((minute - w.start) / Math.max(1, end - w.start)) * 100));
}

function useClock(): number {
  const [now, setNow] = useState(() => riyadhMinutes(new Date()));
  useEffect(() => {
    const t = window.setInterval(() => setNow(riyadhMinutes(new Date())), 15_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

function phaseText(now: number, w: MeetingMeta['window']): string {
  if (now < w.start) return `الاجتماع يفتح ${clock(w.start)}`;
  if (now < w.end) return `باقي ${w.end - now} دقيقة على آخر موعد للبدء`;
  if (now < w.end + w.close_grace) return `انتهى وقت البدء، والمحاضر المفتوحة تُقفل ${clock(w.end + w.close_grace)}`;
  return 'اجتماعات النهارده انتهت، والمحاضر اتقفلت';
}

function TodayLane({ card, window: w, now, working }: { card: TodayCard; window: MeetingMeta['window'] | undefined; now: number; working: boolean }) {
  const mark = STATUS_MARK[card.status];
  const color = useBranchColor()(card.branch.id);
  const started = card.started_at ? riyadhMinutes(new Date(card.started_at)) : null;
  const silent = working && w && card.status === 'not_started' && now >= w.end && !card.manager_on_leave && !card.starts_on;
  return (
    <li className="space-y-3 px-4 py-4" data-testid="bm-card" data-branch={card.branch.name}>
      <div className="grid items-center gap-x-6 gap-y-3 md:grid-cols-[14rem_minmax(0,1fr)_17rem]">
        <div>
          <p className="flex items-center gap-2 font-semibold text-gray-900">
            <span className="h-4 w-1 rounded-full" style={{ background: color }} />
            {card.branch.institute} — {card.branch.name}
          </p>
          <p className="text-xs text-gray-500">
            {ROLE_LABEL[card.role]}
            {card.departments.length > 0 && ` · ${card.departments.map((d) => DEPT_LABEL[d]).join('، ')}`}
          </p>
        </div>
        {w && (
          <div className="relative h-8" aria-hidden="true">
            <span className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-gray-200" />
            {started !== null && <span className={cn('bf-grow absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full', mark.fill)} style={{ insetInlineStart: `${railAt(started, w)}%`, width: `${100 - railAt(started, w) - (card.status === 'open' ? 100 - railAt(now, w) : 0)}%` }} />}
            <span className="absolute inset-y-1 w-px bg-gray-400" style={{ insetInlineStart: `${railAt(w.end, w)}%` }} />
            {(started !== null || card.status !== 'not_started') && (
              <span className={cn('absolute top-1/2 flex h-7 w-7 -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-full text-white ring-4 ring-white', mark.fill)} style={{ insetInlineStart: `${railAt(started ?? w.end, w)}%` }}>
                <mark.icon className="h-3.5 w-3.5" />
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-3 md:justify-end">
          <span className="text-xs text-gray-600">
            {started !== null && `بدأ ${timeLabel(card.started_at)}`}
            {card.mode === 'remote' && ' · عن بُعد'}
          </span>
          {card.starts_on && card.status === 'not_started' ? (
            <span className="whitespace-nowrap rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700" data-testid="bm-starts-on">يبدأ {weekday(card.starts_on)}</span>
          ) : (
            <StatusPill status={card.status} />
          )}
          {card.meeting_id && (
            <Link to={`/branch-meetings/${card.meeting_id}`} className="whitespace-nowrap text-sm font-medium text-primary-700 hover:underline" data-testid="bm-open">
              فتح المحضر
            </Link>
          )}
          {card.role !== 'witness' && (
            <Link to={`/branch-meetings/month/${card.branch.id}`} className="whitespace-nowrap text-sm text-gray-600 hover:text-primary-700 hover:underline" data-testid="bm-month-link">
              تقرير الشهر
            </Link>
          )}
        </div>
      </div>
      {!card.has_manager && <p className="text-sm text-amber-800">لا مدير مسجَّل لهذا الفرع.</p>}
      {card.starts_on && card.status === 'not_started' && <p className="text-sm text-gray-600">الفرع اتفعّل بعد ميعاد اجتماع النهارده — أول اجتماع يتحسب عليه {dayLabel(card.starts_on)}.</p>}
      {card.manager_on_leave && card.status === 'not_started' && <p className="text-sm text-gray-600">المدير في إجازة اليوم — اليوم معفى.</p>}
      {silent && <p className="text-sm text-red-700">عدّى آخر موعد للبدء ومفيش اجتماع متسجل.</p>}
      {card.can_start && <RemoteStart card={card} />}
      {card.can_check_in && (
        <p className="flex items-center gap-1.5 rounded-lg bg-sky-50 p-2 text-sm text-sky-900" data-testid="bm-check-in-hint">
          <Smartphone className="h-4 w-4" />
          الاجتماع شغال — سجّل حضورك بالكود من تطبيق الموبايل.
        </p>
      )}
      {card.attended && <p className="text-xs text-emerald-700">سجّلت حضورك {card.attended === 'remote' ? 'عن بُعد' : 'من داخل الفرع'}.</p>}
    </li>
  );
}

/** «اليوم» لوحة تشغيل: ساعة الاجتماع فوق، وكل فرع خط بيبان عليه بدأ إمتى ووصل لفين. */
function Today() {
  const { data, isLoading } = useQuery({ queryKey: ['branch-meetings', 'today'], queryFn: branchMeetingsApi.today, refetchInterval: 30_000 });
  const { data: meta } = useBranchMeetingsMeta();
  const now = useClock();
  const [only, setOnly] = useState<CardStatus | null>(null);
  if (isLoading) return <Spinner />;
  const cards = data?.cards ?? [];
  const w = meta?.window;
  const kinds = [...new Set(cards.map((c) => c.status))];
  const end = w ? w.end + w.close_grace : 0;
  return (
    <div className="space-y-4" data-testid="bm-today">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-gray-900">{data ? dayLabel(data.date) : ''}</p>
          <p className="text-sm text-gray-600">{data && !data.working_day ? 'اليوم ليس يوم عمل.' : w ? phaseText(now, w) : ''}</p>
        </div>
        {cards.length > 1 && kinds.length > 1 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="فلتر الحالة">
            {kinds.map((k) => (
              <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(only === k ? null : k)} className={cn('rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors', only === k ? 'border-gray-900 bg-white text-gray-900' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400')}>
                {STATUS_LABEL[k]} <bdi className="text-gray-500">{cards.filter((c) => c.status === k).length}</bdi>
              </button>
            ))}
          </div>
        )}
      </div>
      {!cards.length ? (
        <EmptyState icon={CalendarCheck2} title="لا فروع مفعّل لها الاجتماع اليومي" />
      ) : (
        <Card className="overflow-hidden">
          {w && (
            <div className="hidden gap-x-6 border-b border-gray-200 bg-gray-50 px-4 py-2 text-xs text-gray-600 md:grid md:grid-cols-[14rem_minmax(0,1fr)_17rem]">
              <span>الفرع</span>
              <div className="relative h-9">
                {([[w.start, 'فتح البدء'], [w.end, 'آخر موعد'], [end, 'قفل المحضر']] as Array<[number, string]>).map(([m, label], i) => (
                  <span key={label} className={cn('absolute top-0 whitespace-nowrap leading-4', i === 1 && 'translate-x-1/2 text-center', i === 2 && 'translate-x-full text-end')} style={{ insetInlineStart: `${railAt(m, w)}%` }}>
                    <b className="block font-semibold text-gray-900"><bdi>{clock(m)}</bdi></b>
                    {label}
                  </span>
                ))}
                {data?.working_day && now >= w.start && now <= end && <span className="absolute inset-y-0 w-0.5 bg-primary-600" style={{ insetInlineStart: `${railAt(now, w)}%` }} title={`الساعة ${clock(now)}`} />}
              </div>
              <span className="text-end">الحالة</span>
            </div>
          )}
          <ul className="divide-y divide-gray-200">
            {cards.filter((c) => !only || c.status === only).map((c) => (
              <TodayLane key={c.branch.id} card={c} window={w} now={now} working={Boolean(data?.working_day)} />
            ))}
          </ul>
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

/** «برامج التسويق»: لكل برنامج خانتين أرقام في تقرير التسويق اليومي (الاستفسارات والمسجلين)،
 *  ومنهم نسب البرامج في تقرير الشهر. البرنامج اللي يتشال يختفي من التقارير الجديدة بس. */
function ProgramsCard({ data }: { data: MeetingSettings }) {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<Array<{ key?: string; label: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const list = items ?? data.programs;
  const save = useMutation({
    mutationFn: () => branchMeetingsApi.savePrograms(list.filter((p) => p.label.trim())),
    // Wait for the fresh list before dropping the draft, so the old one doesn't flash back.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'settings'] });
      setItems(null);
      setError(null);
      setSaved(true);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر حفظ البرامج')),
  });
  const change = (next: Array<{ key?: string; label: string }>) => {
    setItems(next);
    setSaved(false);
  };
  return (
    <Card className="space-y-3 p-4" data-testid="bm-programs">
      <div>
        <h3 className="font-semibold text-gray-900">برامج التسويق</h3>
        <p className="mt-1 text-xs text-gray-500">
          لكل برنامج خانتين في تقرير قسم التسويق اليومي: الاستفسارات والمسجلين. منهم بتطلع نسبة تحقيق المستهدف والتحويل لكل برنامج في تقرير الشهر. مدير الفرع أو المدير التنفيذي يحدد مستهدف كل شهر. تغيير الاسم بيحافظ على أرقامه القديمة.
        </p>
      </div>
      <ul className="space-y-2">
        {list.map((p, i) => (
          <li key={p.key ?? `new-${i}`} className="flex items-center gap-2">
            <Input aria-label={`اسم البرنامج ${i + 1}`} value={p.label} maxLength={60} onChange={(e) => change(list.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} data-testid="bm-program-label" />
            <Button size="sm" variant="ghost" aria-label={`شيل ${p.label || 'البرنامج'}`} onClick={() => change(list.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="outline" disabled={list.length >= 12} onClick={() => change([...list, { label: '' }])} data-testid="bm-program-add">
          <Plus className="h-4 w-4" />
          برنامج جديد
        </Button>
        <span className="flex items-center gap-2">
          {saved && <span className="text-xs text-emerald-700">اتحفظت.</span>}
          <Button size="sm" disabled={items === null} loading={save.isPending} onClick={() => save.mutate()} data-testid="bm-programs-save">
            حفظ البرامج
          </Button>
        </span>
      </div>
    </Card>
  );
}

/** «خانات تقارير الأقسام» المشتركة لكل الفروع: تُضاف وتُزال من هنا؛ التقارير المكتوبة تحتفظ بقيمها. */
function SharedFieldsCard({ data }: { data: MeetingSettings }) {
  const queryClient = useQueryClient();
  const [dept, setDept] = useState<Department>('finance');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  const [required, setRequired] = useState(false);
  const [attach, setAttach] = useState<AttachMode>('none');
  const [allowNone, setAllowNone] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'settings'] });
  const add = useMutation({
    mutationFn: () => branchMeetingsApi.addField({ department: dept, label, kind, required, attach, allow_none: allowNone, branch_id: null }),
    onSuccess: () => {
      setLabel('');
      setRequired(false);
      setAttach('none');
      setAllowNone(true);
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
  const setFieldAttach = useMutation({
    mutationFn: ({ id, attach: a }: { id: string; attach: AttachMode }) => branchMeetingsApi.setAttach(id, a),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذر تغيير إرفاق الملف')),
  });
  const setFieldNone = useMutation({
    mutationFn: ({ id, allow }: { id: string; allow: boolean }) => branchMeetingsApi.setAllowNone(id, allow),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذر تغيير «مفيش جديد»')),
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
            <span className="min-w-0 flex-1">
              {f.label} <span className="text-xs text-gray-500">({KIND_LABEL[f.kind]}{f.required ? ' · مطلوبة' : ''})</span>
            </span>
            <AttachSelect
              id={`bm-field-attach-${f.id}`}
              value={f.attach ?? 'none'}
              onChange={(a) => setFieldAttach.mutate({ id: f.id, attach: a })}
              className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs"
            />
            <label className="flex shrink-0 items-center gap-1 text-xs text-gray-600" title="يقدر يختار «مفيش جديد» بسبب بدل ما يكتب">
              <input
                type="checkbox"
                checked={f.allow_none ?? true}
                onChange={(e) => setFieldNone.mutate({ id: f.id, allow: e.target.checked })}
                data-testid="bm-field-allow-none"
              />
              مفيش جديد
            </label>
            {f.program ? (
              <span className="text-xs text-gray-500">من «برامج التسويق»</span>
            ) : (
              <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => remove.mutate(f.id)} data-testid="bm-shared-field-remove">
                إزالة
              </button>
            )}
          </li>
        ))}
        {!fields.length && <li className="py-2 text-gray-400">لا خانات لهذا القسم.</li>}
      </ul>
      <div className="grid items-end gap-2 sm:grid-cols-[1fr_9rem_9rem_auto_auto_auto]">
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
        <div>
          <Label htmlFor="bm-field-attach">إرفاق ملف</Label>
          <AttachSelect id="bm-field-attach" value={attach} onChange={setAttach} />
        </div>
        <label className="flex items-center gap-1.5 pb-2 text-sm">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
          مطلوبة
        </label>
        <label className="flex items-center gap-1.5 pb-2 text-sm" title="يقدر يختار «مفيش جديد» بسبب بدل ما يكتب">
          <input type="checkbox" checked={allowNone} onChange={(e) => setAllowNone(e.target.checked)} />
          مفيش جديد مسموح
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
      const assign = queryClient.getQueryData<MeetingSettings>(['branch-meetings', 'settings'])?.can_assign;
      return branchMeetingsApi.saveSettings(assign ? { ...values, sites: sitesOut, heads, quality, witnesses } : values);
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
    <div className="grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]" data-testid="bm-settings">
      <SectionNav
        label="أقسام الإعدادات"
        items={[
          { id: 'set-times', label: 'المواعيد والحدود' },
          { id: 'set-branches', label: 'الفروع ورؤساء الأقسام', end: <bdi className="text-xs text-gray-500">{data.branches.length}</bdi> },
          { id: 'set-fields', label: 'خانات التقارير', end: <bdi className="text-xs text-gray-500">{data.fields.length}</bdi> },
          { id: 'set-programs', label: 'برامج التسويق', end: <bdi className="text-xs text-gray-500">{data.programs.length}</bdi> },
          { id: 'set-leaves', label: 'الإجازات', end: <bdi className="text-xs text-gray-500">{data.leaves.length}</bdi> },
          { id: 'set-holidays', label: 'الإجازات الرسمية', end: <bdi className="text-xs text-gray-500">{data.holidays.length}</bdi> },
        ]}
      />
      <div className="min-w-0 space-y-6">
      <Card id="set-times" className="scroll-mt-14 space-y-3 p-4">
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

      <Card id="set-branches" className="scroll-mt-14">
        <div className="border-b border-gray-100 p-4">
          <h3 className="font-semibold text-gray-900">الفروع ورؤساء الأقسام</h3>
          <p className="mt-1 text-xs text-gray-500">
            فعّل الاجتماع للفرع بعد تحديد موقعه. رئيس كل قسم يسجّل حضوره من موبايله؛ ممكن شخص واحد يمسك أكثر من قسم. الموارد البشرية تظهر في محضر الفرع لما يتحدد لها رئيس. متابعة الجودة تقرأ محاضر الفرع وتقريره الشهري ولا تكتب فيها. باقي موظفي الفرع لا يرون شيئًا إلا من تضيفه في «يحضرون الاجتماع» (يسجّل حضوره شاهدًا)؛ مدير الفرع والإقليمي والتنفيذي يرونه بحكم دورهم.
          </p>
        </div>
        <fieldset disabled={!data.can_assign} className="divide-y divide-gray-100">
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
        </fieldset>
      </Card>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className={cn('flex items-center justify-end gap-2', dirty && 'bf-rise sticky bottom-3 z-10 rounded-xl border border-gray-200 bg-white p-3 shadow-lg')}>
        {dirty && <span className="me-auto text-sm text-gray-700">عندك تعديلات لسه متحفظتش.</span>}
        {message && <span className="text-xs text-emerald-700" data-testid="bm-settings-msg">{message}</span>}
        <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="bm-settings-save">
          حفظ الإعدادات
        </Button>
      </div>

      <div id="set-fields" className="scroll-mt-14"><SharedFieldsCard data={data} /></div>
      <div id="set-programs" className="scroll-mt-14"><ProgramsCard data={data} /></div>

      <Card id="set-leaves" className="scroll-mt-14 space-y-3 p-4">
        <h3 className="font-semibold text-gray-900">الإجازات</h3>
        <p className="text-xs text-gray-500">إجازة المدير تعفي يومه من الاجتماع، وإجازة رئيس القسم لا تُحسب غيابًا.</p>
        <div className="grid items-end gap-2 xl:grid-cols-[minmax(0,1fr)_10rem_10rem_auto]">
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

      <Card id="set-holidays" className="scroll-mt-14 space-y-3 p-4">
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
    </div>
  );
}

type Tab = 'overview' | 'today' | 'history' | 'report' | 'weekly' | 'wka' | 'classes' | 'marketers' | 'evals' | 'settings';
const TABS: Tab[] = ['overview', 'today', 'history', 'report', 'weekly', 'wka', 'classes', 'marketers', 'evals', 'settings'];

export function BranchMeetingsPage() {
  const { data: meta } = useBranchMeetingsMeta();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab') as Tab | null;
  // المدير التنفيذي والإقليمي والجودة بيبدأوا من «نظرة عامة»، ومدير الفرع ورؤساء الأقسام من «اليوم».
  const { data: today } = useQuery({ queryKey: ['branch-meetings', 'today'], queryFn: branchMeetingsApi.today });
  const watches = Boolean(meta?.can_report) && (today?.cards ?? []).some((c) => c.role === 'executive' || c.role === 'regional' || c.role === 'quality');
  const home: Tab | null = asked && TABS.includes(asked) ? asked : !meta || !today ? null : watches ? 'overview' : 'today';
  const tab = home;
  const setTab = (k: Tab) => setParams({ tab: k });
  const tabs: Array<[Tab, string]> = [
    ...(meta?.can_report ? ([['overview', 'نظرة عامة']] as Array<[Tab, string]>) : []),
    ['today', 'اليوم'],
    ['history', 'السجل'],
    ...(meta?.can_report ? ([['weekly', 'التقرير الأسبوعي'], ['report', 'تقرير الشهر']] as Array<[Tab, string]>) : []),
    ...(meta?.can_wka ? ([['wka', 'تقييم الفروع (WKA)']] as Array<[Tab, string]>) : []),
    ...(meta?.can_class_visits ? ([['classes', 'زيارات الفصول']] as Array<[Tab, string]>) : []),
    ...(meta?.can_marketers ? ([['marketers', 'المسوقين']] as Array<[Tab, string]>) : []),
    ...(meta?.can_employee_evals ? ([['evals', 'تقييم الموظفين']] as Array<[Tab, string]>) : []),
    ...(meta?.can_manage ? ([['settings', 'الإعدادات']] as Array<[Tab, string]>) : []),
  ];
  // على الموبايل: التبويب المفتوح يفضل ظاهر في الشريط.
  useEffect(() => {
    if (tab) document.querySelector('[data-testid="bm-tabs"] [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab, tabs.length]);
  return (
    <TipLayer>
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="print:hidden">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
          <Users className="h-5 w-5 text-primary-700" />
          متابعة الفروع
        </h2>
        {tab === 'today' && <p className="text-sm text-gray-500">الاجتماع بيتحسب لما الحاضرين يسجلوا بالكود من موبايلاتهم، واتنين على الأقل غير المدير يأكدوه.</p>}
      </div>
      <div className="relative flex gap-1 overflow-x-auto border-b border-gray-200 print:hidden" data-testid="bm-tabs">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={tab === k}
            onClick={() => setTab(k)}
            className={cn('shrink-0 border-b-2 px-3 py-2 text-sm font-medium', tab === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-600 hover:text-gray-900')}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === null ? <Spinner /> : (
        <div key={tab} className="bf-rise">
          {tab === 'overview' && meta?.can_report && <Overview meta={meta} />}
          {tab === 'today' && <Today />}
          {tab === 'history' && <History />}
          {tab === 'weekly' && <WeeklyOverview />}
          {tab === 'report' && <Report />}
          {tab === 'wka' && <WkaOverview canConfig={Boolean(meta?.can_wka_config)} canAnalyze={Boolean(meta?.can_wka_analysis)} />}
          {tab === 'classes' && <ClassVisitsTab />}
          {tab === 'marketers' && <MarketersTab />}
          {tab === 'evals' && <EmployeeEvalsTab />}
          {tab === 'settings' && <SettingsPanel />}
        </div>
      )}
    </div>
    </TipLayer>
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
  const [attach, setAttach] = useState<AttachMode>('none');
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => branchMeetingsApi.addField({ department: item.department, label, kind, required: false, attach, branch_id: meeting.branch.id }),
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
      <div className="grid items-end gap-2 sm:grid-cols-[1fr_8rem_8rem_auto]">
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
        <div>
          <Label htmlFor={`bm-newfield-attach-${item.department}`}>إرفاق ملف</Label>
          <AttachSelect id={`bm-newfield-attach-${item.department}`} value={attach} onChange={setAttach} />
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
  const [fileDraft, setFileDraft] = useState<Record<string, AttachmentMeta[]> | null>(null);
  const [noneDraft, setNoneDraft] = useState<Record<string, NoneMark> | null>(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // نسخة محفوظة جديدة: المسودة بتترمي زي الأول، بس «خانة جديدة» المفتوحة ما بتتقفلش.
  useEffect(() => {
    setDraft(null);
    setFileDraft(null);
    setNoneDraft(null);
    setError(null);
  }, [item.updated_at]);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['branch-meetings', 'meeting', meeting.id] });
  const boxFiles: Record<string, AttachmentMeta[]> = fileDraft ?? Object.fromEntries(editable.map((f) => [f.id, f.files ?? []]));
  const marks: Record<string, NoneMark> =
    noneDraft ?? Object.fromEntries(editable.filter((f) => f.none).map((f) => [f.id, f.none as NoneMark]));
  const save = useMutation({
    mutationFn: () =>
      branchMeetingsApi.item(meeting.id, {
        department: item.department,
        values: Object.fromEntries(Object.entries(draft ?? Object.fromEntries(editable.map((f) => [f.id, f.value]))).map(([k, v]) => [k, marks[k] ? '' : v])),
        files: Object.fromEntries(editable.map((f) => [f.id, marks[f.id] ? [] : (boxFiles[f.id] ?? []).map((m) => m.id)])),
        none: marks,
      }),
    onSuccess: (m) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', meeting.id], m);
      setDraft(null);
      setFileDraft(null);
      setNoneDraft(null);
      setError(null);
    },
    onError: (err) => setError(toUserMessage(err, 'تعذر الحفظ')),
  });
  const removeField = useMutation({
    mutationFn: (id: string) => branchMeetingsApi.removeField(id),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذرت إزالة الخانة')),
  });
  const setFieldAttach = useMutation({
    mutationFn: ({ id, attach }: { id: string; attach: AttachMode }) => branchMeetingsApi.setAttach(id, attach),
    onSuccess: refresh,
    onError: (err) => setError(toUserMessage(err, 'تعذر تغيير إرفاق الملف')),
  });
  const values: Record<string, string> = draft ?? Object.fromEntries(editable.map((f) => [f.id, f.value]));
  const filled = item.fields.filter((f) => f.value || f.files?.length || f.none);
  const setMark = (id: string, mark: NoneMark | null) => {
    const next = { ...marks };
    if (mark) next[id] = mark;
    else delete next[id];
    setNoneDraft(next);
  };
  const noneable = editable.filter((f) => f.allow_none);
  const allNone = noneable.length > 0 && noneable.every((f) => marks[f.id]);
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
                    {f.attach === 'required' && <span className="text-xs font-normal text-gray-500"> · ملف مطلوب</span>}
                  </Label>
                  {f.allow_none && <NoneToggle label={f.label} on={Boolean(marks[f.id])} onChange={(on) => setMark(f.id, on ? { reason: 'nothing', note: '' } : null)} />}
                  {f.can_remove && f.scope === 'branch' && (
                    <AttachSelect
                      id={`bm-item-attach-${f.id}`}
                      value={f.attach ?? 'none'}
                      onChange={(a) => setFieldAttach.mutate({ id: f.id, attach: a })}
                      className="ms-auto rounded border border-gray-200 bg-white px-1 py-0.5 text-xs text-gray-600"
                    />
                  )}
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
                {marks[f.id] ? (
                  <NoneEditor label={f.label} mark={marks[f.id]} onChange={(m) => setMark(f.id, m)} />
                ) : (
                  <>
                    <FieldInput f={f} value={values[f.id] ?? ''} onChange={(v) => setDraft({ ...values, [f.id]: v })} />
                    <BoxFilesEditor
                      label={f.label}
                      attach={f.attach}
                      files={boxFiles[f.id] ?? []}
                      onChange={(list) => setFileDraft({ ...boxFiles, [f.id]: list })}
                      onBusy={(b) => setUploading((n) => n + (b ? 1 : -1))}
                    />
                  </>
                )}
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
          {noneable.length > 0 && !allNone && (
            <button
              type="button"
              onClick={() => setNoneDraft({ ...marks, ...Object.fromEntries(noneable.filter((f) => !marks[f.id]).map((f) => [f.id, { reason: 'nothing' as const, note: '' }])) })}
              className="text-xs font-medium text-gray-600 hover:underline"
              data-testid={`bm-none-all-${item.department}`}
            >
              مفيش جديد في القسم النهاردة{noneable.length < editable.length ? ' (الخانات اللي تسمح)' : ''}
            </button>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {item.can_add_field ? <AddBranchField meeting={meeting} item={item} onDone={refresh} /> : <span />}
            <Button size="sm" disabled={(!draft && !fileDraft && !noneDraft) || uploading > 0} loading={save.isPending} onClick={() => save.mutate()} data-testid={`bm-item-save-${item.department}`}>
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
                {f.none ? <NoneBadge mark={f.none} /> : shownValue(f)}
              </dd>
              {f.files?.length > 0 && (
                <dd className="mt-1 flex flex-wrap gap-1.5">
                  {f.files.map((m) => (
                    <BoxFileChip key={m.id} meta={m} />
                  ))}
                </dd>
              )}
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

/** المسودة والحفظ في صفحة المحضر نفسها، عشان «قفل المحضر» يحفظ القرارات اللي لسه ما اتحفظتش قبل ما يقفل. */
function Decisions({ meeting, text, setText, save }: {
  meeting: Meeting;
  text: string | null;
  setText: (t: string) => void;
  save: { mutate: () => void; isPending: boolean };
}) {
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

/** أحداث المحضر بمواعيدها المسجلة: البدء، الحضور، الاعتماد، التأكيد، والقفل. */
function meetingEvents(m: Meeting): TimelineEvent[] {
  const out: Array<TimelineEvent & { at: string }> = [];
  const add = (at: string | null, e: Omit<TimelineEvent, 'when'>) => at && out.push({ ...e, at, when: timeLabel(at) });
  add(m.started_at, { key: 'start', title: `${m.manager?.full_name ?? 'المدير'} بدأ الاجتماع`, note: m.mode === 'remote' ? 'عن بُعد' : 'من داخل الفرع', dot: 'bg-primary-600', icon: MapPin });
  for (const a of m.attendance) {
    add(a.checked_at, { key: `in-${a.user.id}`, title: `${a.user.full_name} سجّل حضوره`, note: a.kind === 'in_branch' ? 'داخل الفرع' : 'عن بُعد', dot: a.kind === 'in_branch' ? 'bg-emerald-600' : 'bg-sky-600', icon: Smartphone });
    add(a.confirmed_at, { key: `ok-${a.user.id}`, title: `${a.user.full_name} أكّد المحضر`, note: a.objection ? 'مع ملاحظة' : undefined, dot: a.objection ? 'bg-amber-500' : 'bg-emerald-600', icon: CheckCircle2 });
  }
  for (const i of m.items) add(i.approved_at, { key: `ap-${i.department}`, title: `اعتماد تقرير ${i.label}`, note: i.approved_by?.full_name, dot: 'bg-emerald-600', icon: BadgeCheck });
  add(m.closed_at, { key: 'close', title: m.status === 'missed' ? 'سُجّل «لم يُعقد»' : m.status === 'exempt' ? 'سُجّل «معفى»' : m.closed_by_system ? 'النظام قفل المحضر' : 'المدير قفل المحضر', note: STATUS_LABEL[m.status], dot: STATUS_MARK[m.status].fill, icon: STATUS_MARK[m.status].icon });
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

function MeetingDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: m, isLoading, error } = useQuery({
    queryKey: ['branch-meetings', 'meeting', id],
    queryFn: () => branchMeetingsApi.get(id),
    refetchInterval: (q) => (q.state.data?.open ? 10_000 : false),
  });
  const [closeError, setCloseError] = useState<string | null>(null);
  const [decisionsDraft, setDecisionsDraft] = useState<string | null>(null);
  const saveDecisions = useMutation({
    mutationFn: () => branchMeetingsApi.decisions(id, decisionsDraft ?? ''),
    onSuccess: (out) => {
      queryClient.setQueryData(['branch-meetings', 'meeting', id], out);
      setDecisionsDraft(null);
    },
  });
  const close = useMutation({
    // A refresh already on its way would bring back the open minutes (and the code panel).
    onMutate: () => queryClient.cancelQueries({ queryKey: ['branch-meetings', 'meeting', id] }),
    // القرارات المكتوبة ولسه ما اتحفظتش تتحفظ الأول، وإلا تضيع مع القفل (والحفظ بعد القفل = 409).
    mutationFn: async () => {
      if (decisionsDraft !== null) {
        queryClient.setQueryData(['branch-meetings', 'meeting', id], await branchMeetingsApi.decisions(id, decisionsDraft));
        setDecisionsDraft(null);
      }
      return branchMeetingsApi.close(id);
    },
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
    <div className="mx-auto max-w-7xl space-y-4" data-testid="bm-meeting">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings" className="text-gray-500 hover:text-gray-800" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="text-lg font-semibold text-gray-900">
          اجتماع {m.branch.name} — {dayLabel(m.date)}
        </h2>
        <StatusPill status={m.status} />
        <span className="ms-auto">
          <PdfButton title={`محضر ${m.branch.name} - ${m.date}`} />
        </span>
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
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <aside className="space-y-6 lg:order-2 lg:sticky lg:top-0">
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
          <section>
            <h3 className="mb-3 font-semibold text-gray-900">سير الاجتماع</h3>
            <Timeline events={meetingEvents(m)} />
          </section>
          </aside>
          <div className="min-w-0 space-y-4">

          <Card className="divide-y divide-gray-100 overflow-hidden">
            {m.items.map((item) => (
              <ItemBox key={item.department} meeting={m} item={item} />
            ))}
          </Card>
          <Decisions meeting={m} text={decisionsDraft} setText={setDecisionsDraft} save={{ mutate: () => saveDecisions.mutate(), isPending: saveDecisions.isPending }} />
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
                <Button size="sm" disabled={saveDecisions.isPending} loading={close.isPending} onClick={() => close.mutate()} data-testid="bm-close">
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
          {m.started_at && <p className="text-xs text-gray-500">أُنشئ {formatDate(m.started_at)}</p>}
          </div>
        </div>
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

const DAY_TONE: Partial<Record<WeeklyReport['days'][number]['status'], string>> = {
  ...STATUS_TONE,
  none: 'bg-red-100 text-red-700',
};

/** اللي محتاج متابعة، مستخرج من بيانات التقرير نفسها. */
function weekIssues(r: WeeklyReport): string[] {
  const out: string[] = [];
  const names = (days: WeeklyReport['days']) => days.map((d) => shortDay(d.date)).join('، ');
  const missed = r.days.filter((d) => d.status === 'missed' || d.status === 'none');
  const weak = r.days.filter((d) => d.status === 'weak');
  const absent = r.days.filter((d) => d.absent > 0);
  if (missed.length) out.push(`اجتماعات لم تُعقد: ${names(missed)}.`);
  if (weak.length) out.push(`اجتماعات إثباتها ضعيف: ${names(weak)}.`);
  if (absent.length) out.push(`غياب رؤساء أقسام: ${absent.map((d) => `${shortDay(d.date)} (${d.absent})`).join('، ')}.`);
  for (const p of r.evaluation.parts) {
    if (p.pct !== null && p.weight > 0 && p.pct < r.evaluation.line) out.push(`${p.label} ${scoreText(p.pct)}، تحت حد التنبيه (${r.evaluation.line}%): ${p.detail}.`);
  }
  for (const d of r.departments) {
    if (d.approved < d.days) out.push(`${d.label}: ${d.days - d.approved} من ${d.days} تقارير لسه من غير اعتماد المدير.`);
  }
  return out;
}

/** الصفحة الأولى: خلاصة الأسبوع. كل اللي فيها موجود بالتفصيل في التقرير الكامل تحتها. */
function WeekSummary({ r }: { r: WeeklyReport }) {
  const open = r.actions.filter((a) => a.status === 'open');
  const issues = weekIssues(r);
  const held = r.counts.held + r.counts.partial + r.counts.weak;
  return (
    <section className="space-y-3" data-testid="bm-weekly-summary">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-gray-900">ملخص الأسبوع</h2>
        <a href="#weekly-full" className="text-sm font-medium text-primary-700 hover:underline print:hidden">
          انزل للتقرير الكامل
        </a>
      </div>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <Ring value={r.evaluation.score} color={toneHex(r.evaluation.score, r.evaluation.line)}>
          <span className="text-xl font-semibold text-gray-900">
            <AnimatedNumber value={r.evaluation.score} format={scoreText} />
          </span>
          <span className="text-[11px] text-gray-600">حد التنبيه {r.evaluation.line}%</span>
        </Ring>
        <div className="grid min-w-0 flex-1 gap-x-8 gap-y-3 sm:grid-cols-2">
          <div>
            <p className="mb-1 flex justify-between text-sm text-gray-700">
              <span>الاجتماعات: {held} من {r.counts.working_days} يوم عمل{r.counts.missed > 0 && `، ولم يُعقد ${r.counts.missed}`}</span>
              <bdi className="font-semibold text-gray-900">{pct(r.meetings_rate)}</bdi>
            </p>
            <Bar value={r.meetings_rate} color="#57529a" />
          </div>
          <div>
            <p className="mb-1 flex justify-between text-sm text-gray-700">
              <span>التوصيات: تم {r.actions_done} من {r.actions_total}</span>
              <bdi className="font-semibold text-gray-900" data-testid="bm-weekly-achievement">{pct(r.achievement)}</bdi>
            </p>
            <Bar value={r.achievement} color="#57529a" />
          </div>
          <p className="text-sm text-gray-700 sm:col-span-2">
            التسليم:{' '}
            <span className={cn('font-semibold', r.submitted_at ? (r.late ? 'text-amber-800' : 'text-emerald-700') : r.late ? 'text-red-700' : 'text-gray-900')} data-testid="bm-weekly-state">
              {r.submitted_at ? (r.late ? 'سُلّم متأخرًا' : 'سُلّم') : r.late ? 'متأخر — لم يُسلّم' : 'لم يُسلّم بعد'}
            </span>{' '}
            <span className="text-gray-600">
              ({r.submitted_at ? [r.submitted_by?.full_name, formatDate(r.submitted_at)].filter(Boolean).join(' · ') : `آخر موعد ${shortDay(r.deadline)}`})
            </span>
          </p>
        </div>
      </div>

      <Card className="space-y-4 p-4">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">أيام الأسبوع</h3>
          <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-7">
            {r.days.map((d) => (
              <li key={d.date} className={cn('rounded-lg px-2 py-1.5 text-center text-xs', DAY_TONE[d.status] ?? 'bg-gray-100 text-gray-600')}>
                <span className="block">{new Intl.DateTimeFormat('ar', { weekday: 'long' }).format(new Date(`${d.date}T12:00:00`))}</span>
                <span className="block font-semibold">{DAY_STATUS[d.status]}</span>
              </li>
            ))}
          </ul>
        </div>
        <div data-testid="bm-weekly-issues">
          <h3 className="text-sm font-semibold text-gray-900">محتاج متابعة</h3>
          {issues.length ? (
            <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-gray-800">
              {issues.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-gray-600">لا ملاحظات على الاجتماعات أو التقارير الأسبوع ده.</p>
          )}
        </div>
        <div data-testid="bm-weekly-open-actions">
          <h3 className="text-sm font-semibold text-gray-900">توصيات لسه مفتوحة ({open.length})</h3>
          {open.length ? (
            <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-gray-800">
              {open.map((a) => (
                <li key={a.id}>
                  {a.text}{' '}
                  <span className="text-xs text-gray-500">
                    ({a.department ? DEPT_LABEL[a.department] : 'عامة'}، {shortDay(a.date)}
                    {a.carried && '، من أسبوع سابق'})
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-gray-600">مفيش توصيات مفتوحة.</p>
          )}
        </div>
        {r.notes && (
          <div>
            <h3 className="text-sm font-semibold text-gray-900">ملاحظات مدير الفرع</h3>
            <p className="mt-1 whitespace-pre-wrap text-sm text-gray-800">{r.notes}</p>
          </div>
        )}
      </Card>
    </section>
  );
}

function WeeklyPage({ id }: { id: string }) {
  const sample = import.meta.env.DEV && id === SAMPLE_ID;
  const { data: r, isLoading, error } = useQuery({ queryKey: ['branch-meetings', 'weekly', id], queryFn: async () => (sample ? sampleWeekly(saturdayOf(new Date())) : branchMeetingsApi.weekly(id)) });
  const title = r ? `التقرير الأسبوعي - ${r.branch.name} - ${r.week_start}` : null;
  useAutoPrint(title);
  if (isLoading) return <Spinner />;
  if (error || !r) return <p className="text-sm text-red-600">{toUserMessage(error, 'تعذر فتح التقرير')}</p>;
  return (
    <div className="mx-auto max-w-5xl space-y-4" data-testid="bm-weekly-report">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/branch-meetings?tab=weekly" className="text-gray-500 hover:text-gray-800 print:hidden" aria-label="متابعة الفروع">
          <ArrowRight className="h-5 w-5" />
        </Link>
        <h2 className="flex-1 text-lg font-semibold text-gray-900">
          التقرير الشامل الأسبوعي — {r.branch.name} ({shortDay(r.week_start)} – {shortDay(r.week_end)})
        </h2>
        <PdfButton title={title ?? ''} />
      </div>
      {sample && (
        <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-medium text-amber-900" data-testid="bm-weekly-sample-note">
          مثال لشكل التقرير بس. كل الأرقام والنصوص هنا مش حقيقية ومش متسجلة في النظام.
        </p>
      )}
      <WeekSummary r={r} />

      <div className="pt-4 print:break-before-page print:pt-0">
        <h2 id="weekly-full" className="text-lg font-semibold text-gray-900">
          التقرير الكامل
        </h2>
        <p className="text-sm text-gray-500">كل بيانات الأسبوع بالتفصيل: التقييم، والأيام، وتقارير الأقسام، والقرارات، والتوصيات، وملاحظات المدير.</p>
      </div>
      <WeekEvalCard ev={r.evaluation} />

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
                  groupEntries(f.entries).map((e) => (
                    <dd key={e.dates[0]} className="whitespace-pre-wrap text-gray-800">
                      <span className="text-xs text-gray-500">{e.dates.map(shortDay).join('، ')}: </span>
                      {e.value}
                    </dd>
                  ))}
                <BoxFilesByDay files={f.files} day={shortDay} />
                <NoneSummary f={f} />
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

export const BranchMeetingsPages = { List: BranchMeetingsPage, Detail: BranchMeetingDetailPage, Weekly: BranchWeeklyPage, Wka: BranchWkaPage, WkaAnalysis: WkaAnalysisPage, BranchCard: BranchCardPage, Compare: ComparePage, MonthDetail: MonthDetailPage };
