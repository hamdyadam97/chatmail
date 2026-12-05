/** `/api/v1/appointments/` — مواعيد مع المدير: أوقات الاستقبال، الأوقات المتاحة فقط، والطلبات وردودها. */
import { apiFetch } from '../../shared/api';

export type AppointmentKind = 'meeting' | 'visit' | 'interview' | 'other';
export type AppointmentStatus = 'pending' | 'proposed' | 'confirmed' | 'declined' | 'cancelled' | 'expired';

export interface UserRef {
  id: string;
  full_name: string;
  username: string;
}

export interface Appointment {
  id: string;
  kind: AppointmentKind;
  status: AppointmentStatus;
  subject: string;
  start_at: string;
  end_at: string;
  /** «اقتُرح وقت آخر»: الوقت الذي عرضه المدير. */
  proposed_start_at: string | null;
  host: UserRef;
  requester: UserRef;
  /** وظيفة مقدم الطلب وفرعه (يراها المدير ومدير مكتبه). */
  requester_job: string;
  decided_by: UserRef | null;
  decided_at: string | null;
  created_at: string;
  role: 'requester' | 'host' | 'delegate';
  can_answer: boolean;
  can_confirm: boolean;
  can_respond_proposal: boolean;
  can_cancel: boolean;
}

export interface Host {
  user: UserRef;
  job: string;
  kinds: AppointmentKind[];
  slot_minutes: number;
}

export interface FreeSlots {
  slot_minutes: number;
  days: Array<{ date: string; slots: string[] }>;
}

/** أيام الأسبوع بترقيم بايثون (الاثنين = 0). */
export type Hours = Record<string, Array<[string, string]>>;

export interface BookingSettings {
  enabled: boolean;
  slot_minutes: number;
  hours: Hours;
  kinds: AppointmentKind[];
  delegate: UserRef | null;
  blocks: Array<{ id: string; start_date: string; end_date: string; note: string }>;
  slot_choices: number[];
  /** من أرد على طلباته كمدير مكتب. */
  delegate_for: UserRef[];
}

export type Box = 'mine' | 'incoming';
export type ListState = 'open' | 'upcoming' | 'past';

export const appointmentsApi = {
  hosts: () => apiFetch<Host[]>('/appointments/hosts/'),
  slots: (hostId: string, opts: { from?: string; days?: number; exclude?: string } = {}) => {
    const q = new URLSearchParams({ days: String(opts.days ?? 30) });
    if (opts.from) q.set('from', opts.from);
    if (opts.exclude) q.set('exclude', opts.exclude);
    return apiFetch<FreeSlots>(`/appointments/hosts/${hostId}/slots/?${q}`);
  },
  list: (box: Box, state: ListState) => apiFetch<Appointment[]>(`/appointments/?box=${box}&state=${state}`),
  get: (id: string) => apiFetch<Appointment>(`/appointments/${id}/`),
  request: (body: { host_id: string; kind: AppointmentKind; subject: string; start_at: string }) =>
    apiFetch<Appointment>('/appointments/', { method: 'POST', body }),
  act: (id: string, action: 'confirm' | 'decline' | 'accept' | 'reject' | 'cancel') =>
    apiFetch<Appointment>(`/appointments/${id}/${action}/`, { method: 'POST' }),
  propose: (id: string, start_at: string) => apiFetch<Appointment>(`/appointments/${id}/propose/`, { method: 'POST', body: { start_at } }),
  settings: () => apiFetch<BookingSettings>('/appointments/settings/'),
  saveSettings: (body: Partial<{ enabled: boolean; slot_minutes: number; hours: Hours; kinds: AppointmentKind[]; delegate_id: string | null }>) =>
    apiFetch<BookingSettings>('/appointments/settings/', { method: 'PUT', body }),
  addBlock: (body: { start_date: string; end_date: string; note: string }) =>
    apiFetch<BookingSettings>('/appointments/settings/blocks/', { method: 'POST', body }),
  removeBlock: (id: string) => apiFetch<BookingSettings>(`/appointments/settings/blocks/${id}/`, { method: 'DELETE' }),
};

export const KIND_LABELS: Record<AppointmentKind, string> = { meeting: 'اجتماع', visit: 'زيارة', interview: 'مقابلة', other: 'أخرى' };
export const KINDS: AppointmentKind[] = ['meeting', 'visit', 'interview', 'other'];

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  pending: 'بانتظار التأكيد',
  proposed: 'اقتُرح وقت آخر',
  confirmed: 'مؤكد',
  declined: 'اعتُذر عنه',
  cancelled: 'أُلغي',
  expired: 'انتهت مهلته',
};

/** أيام الأسبوع بالترتيب المحلي (الأحد أولًا) مع رقمها عند الخادم. */
export const WEEK: Array<[string, string]> = [
  ['6', 'الأحد'],
  ['0', 'الاثنين'],
  ['1', 'الثلاثاء'],
  ['2', 'الأربعاء'],
  ['3', 'الخميس'],
  ['4', 'الجمعة'],
  ['5', 'السبت'],
];

const TZ = 'Asia/Riyadh';

/** «10:30 ص». */
export function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat('ar', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(iso));
}

/** «الثلاثاء 8 ديسمبر» من YYYY-MM-DD. */
export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(`${date}T12:00:00Z`),
  );
}

/** «الثلاثاء 8 ديسمبر · 10:30 ص». */
export function whenLabel(iso: string): string {
  const day = new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }).format(new Date(iso));
  return `${day} · ${timeLabel(iso)}`;
}
