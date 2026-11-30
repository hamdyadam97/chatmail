/** `/api/v1/reminders/` — اجتماعات ومهام وتذكيرات، لنفسي أو لأي موظف. */
import { apiFetch } from '../../shared/api';

export type ReminderKind = 'meeting' | 'task' | 'note';
export type Recurrence = 'none' | 'daily' | 'weekly';

export interface UserRef {
  id: string;
  full_name: string;
  username: string;
}

export interface Reminder {
  id: string;
  kind: ReminderKind;
  title: string;
  details: string;
  /** الاجتماع: موعده · المهمة: موعد إنجازها · التذكير: وقته. */
  at: string;
  /** دقائق قبل الموعد. */
  alerts: number[];
  /** المهمة: بعد موعدها يسأل كل N دقيقة حتى «تمّت». */
  repeat_minutes: number | null;
  recurrence: Recurrence;
  created_by: UserRef;
  is_creator: boolean;
  created_at: string;
  cancelled_at: string | null;
  /** حالتي إن كان التذكير لي. */
  mine: { done_at: string | null; next_at: string | null } | null;
  people: Array<{ user: UserRef; done_at: string | null }>;
}

export type Box = 'upcoming' | 'done' | 'created';

export interface NewReminder {
  kind: ReminderKind;
  title: string;
  details: string;
  at: string;
  alerts: number[];
  repeat_minutes: number | null;
  recurrence: Recurrence;
  user_ids: string[];
  include_me: boolean;
}

export const remindersApi = {
  list: (box: Box) => apiFetch<Reminder[]>(`/reminders/?box=${box}`),
  get: (id: string) => apiFetch<Reminder>(`/reminders/${id}/`),
  create: (body: NewReminder) => apiFetch<Reminder>('/reminders/', { method: 'POST', body }),
  done: (id: string, done: boolean) => apiFetch<Reminder>(`/reminders/${id}/done/`, { method: 'POST', body: { done } }),
  cancel: (id: string) => apiFetch<Reminder>(`/reminders/${id}/cancel/`, { method: 'POST' }),
};

export const KIND_LABELS: Record<ReminderKind, string> = { meeting: 'اجتماع', task: 'مهمة', note: 'تذكير' };

/** اختيارات «ذكّرني قبل» (بالدقائق). */
export const ALERT_OPTIONS: Array<[number, string]> = [
  [10080, 'قبلها بأسبوع'],
  [2880, 'قبلها بيومين'],
  [1440, 'قبلها بيوم'],
  [180, 'قبلها بـ3 ساعات'],
  [120, 'قبلها بساعتين'],
  [60, 'قبلها بساعة'],
  [30, 'قبلها بنصف ساعة'],
  [15, 'قبلها بربع ساعة'],
  [0, 'وقتها'],
];

export const REPEAT_OPTIONS: Array<[number | null, string]> = [
  [null, 'لا يكرر'],
  [60, 'كل ساعة'],
  [180, 'كل 3 ساعات'],
  [360, 'كل 6 ساعات'],
  [1440, 'كل يوم'],
];

export function alertLabel(m: number): string {
  return ALERT_OPTIONS.find(([v]) => v === m)?.[1] ?? `قبلها بـ${m} دقيقة`;
}
