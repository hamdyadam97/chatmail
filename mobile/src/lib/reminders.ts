/** التذكيرات — نفس عقد الموقع (`/api/v1/reminders/`). */
import { api } from './api';
import type { UserRef } from './types';

export type ReminderKind = 'meeting' | 'task' | 'note';
export type Recurrence = 'none' | 'daily' | 'weekly';
export type Box = 'upcoming' | 'done' | 'created';

export interface Reminder {
  id: string;
  kind: ReminderKind;
  title: string;
  details: string;
  at: string;
  alerts: number[];
  repeat_minutes: number | null;
  recurrence: Recurrence;
  created_by: UserRef;
  is_creator: boolean;
  created_at: string;
  cancelled_at: string | null;
  mine: { done_at: string | null; next_at: string | null } | null;
  people: { user: UserRef; done_at: string | null }[];
}

export const remindersApi = {
  list: (box: Box) => api<Reminder[]>(`/reminders/?box=${box}`),
  get: (id: string) => api<Reminder>(`/reminders/${id}/`),
  create: (body: {
    kind: ReminderKind;
    title: string;
    details: string;
    at: string;
    alerts: number[];
    repeat_minutes: number | null;
    recurrence: Recurrence;
    user_ids: string[];
    include_me: boolean;
  }) => api<Reminder>('/reminders/', { method: 'POST', body }),
  done: (id: string, done: boolean) => api<Reminder>(`/reminders/${id}/done/`, { method: 'POST', body: { done } }),
  cancel: (id: string) => api<Reminder>(`/reminders/${id}/cancel/`, { method: 'POST' }),
};

export const KIND_LABELS: Record<ReminderKind, string> = { meeting: 'اجتماع', task: 'مهمة', note: 'تذكير' };
export const KIND_ICONS = { meeting: 'people-outline', task: 'clipboard-outline', note: 'alarm-outline' } as const;

export const ALERT_OPTIONS: [number, string][] = [
  [1440, 'قبلها بيوم'],
  [180, 'بـ3 ساعات'],
  [60, 'بساعة'],
  [30, 'بنصف ساعة'],
  [15, 'بربع ساعة'],
  [0, 'وقتها'],
];

export const REPEAT_OPTIONS: [number | null, string][] = [
  [null, 'مرة واحدة'],
  [60, 'كل ساعة'],
  [180, 'كل 3 ساعات'],
  [1440, 'كل يوم'],
];

export function whenText(iso: string): string {
  return new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

export function relativeText(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const mins = Math.round(Math.abs(diff) / 60000);
  const t = mins < 60 ? `${mins} دقيقة` : mins < 1440 ? `${Math.round(mins / 60)} ساعة` : `${Math.round(mins / 1440)} يوم`;
  return diff >= 0 ? `بعد ${t}` : `فات منذ ${t}`;
}
