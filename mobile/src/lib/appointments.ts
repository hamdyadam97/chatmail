/** المواعيد — نفس عقد الموقع (`/api/v1/appointments/`). أوقات الاستقبال تُضبط من الموقع. */
import { api } from './api';
import { colors } from './theme';
import type { UserRef } from './types';

export type AppointmentKind = 'meeting' | 'visit' | 'interview' | 'other';
export type AppointmentStatus = 'pending' | 'proposed' | 'confirmed' | 'declined' | 'cancelled' | 'expired';
export type Box = 'mine' | 'incoming';
export type ListState = 'open' | 'upcoming' | 'past';

export interface Appointment {
  id: string;
  kind: AppointmentKind;
  status: AppointmentStatus;
  subject: string;
  start_at: string;
  end_at: string;
  proposed_start_at: string | null;
  host: UserRef;
  requester: UserRef;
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
  days: { date: string; slots: string[] }[];
}

export const appointmentsApi = {
  hosts: () => api<Host[]>('/appointments/hosts/'),
  slots: (hostId: string, exclude?: string) =>
    api<FreeSlots>(`/appointments/hosts/${hostId}/slots/?days=30${exclude ? `&exclude=${exclude}` : ''}`),
  list: (box: Box, state: ListState) => api<Appointment[]>(`/appointments/?box=${box}&state=${state}`),
  get: (id: string) => api<Appointment>(`/appointments/${id}/`),
  request: (body: { host_id: string; kind: AppointmentKind; subject: string; start_at: string }) =>
    api<Appointment>('/appointments/', { method: 'POST', body }),
  act: (id: string, action: 'confirm' | 'decline' | 'accept' | 'reject' | 'cancel') =>
    api<Appointment>(`/appointments/${id}/${action}/`, { method: 'POST' }),
  propose: (id: string, start_at: string) => api<Appointment>(`/appointments/${id}/propose/`, { method: 'POST', body: { start_at } }),
  settings: () => api<{ enabled: boolean; delegate_for: UserRef[] }>('/appointments/settings/'),
};

export const KIND_LABELS: Record<AppointmentKind, string> = { meeting: 'اجتماع', visit: 'زيارة', interview: 'مقابلة', other: 'أخرى' };

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  pending: 'بانتظار التأكيد',
  proposed: 'اقتُرح وقت آخر',
  confirmed: 'مؤكد',
  declined: 'اعتُذر عنه',
  cancelled: 'أُلغي',
  expired: 'انتهت مهلته',
};

/** لون الحالة: [النص، الخلفية]. */
export const STATUS_COLORS: Record<AppointmentStatus, [string, string]> = {
  pending: [colors.goldText, colors.goldSoft],
  proposed: [colors.info, colors.navySoft],
  confirmed: [colors.successText, colors.successSoft],
  declined: [colors.danger, colors.dangerSoft],
  cancelled: [colors.textSoft, colors.chip],
  expired: [colors.textSoft, colors.chip],
};

const TZ = 'Asia/Riyadh';

export function timeText(iso: string): string {
  return new Intl.DateTimeFormat('ar', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(iso));
}

export function dayText(date: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

export function whenText(iso: string): string {
  const day = new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }).format(new Date(iso));
  return `${day} · ${timeText(iso)}`;
}
