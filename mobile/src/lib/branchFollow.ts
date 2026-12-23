/** «زيارات الفصول» و«أرقام المسوقين» — نفس واجهات الموقع: رئيس التدريب يسجّل الزيارة من الفصل، والمسوقين أرقامهم أسبوعيًا. */
import { api } from './api';
import type { MeetingUserRef } from './branchMeetings';

export interface FollowBranch {
  id: string;
  name: string;
  institute: string;
}

export interface ClassVisit {
  id: string;
  date: string;
  trainer: { id: string; name: string };
  visitor: MeetingUserRef | null;
  scores: Array<{ key: string; label: string; score: number; max: number }>;
  score: number | null;
  course: string;
  present: number | null;
  notes: string;
  can_delete: boolean;
}

export interface ClassVisitsPage {
  branch: FollowBranch;
  month: string;
  role: string | null;
  role_label: string;
  can_write: boolean;
  can_edit_trainers: boolean;
  can_configure: boolean;
  locked: boolean;
  rubric: Array<{ key: string; label: string }>;
  max: number;
  target: number;
  today: string;
  suggestion: { id: string; name: string } | null;
  progress: { pct: number | null; detail: string };
  trainers: Array<{ id: string; name: string; removed: boolean; visits: number; avg: number | null; last: string | null }>;
  visits: ClassVisit[];
}

export type MarketerFigures = Record<string, number | null>;

export interface MarketerRow {
  id: string;
  name: string;
  removed: boolean;
  week: MarketerFigures;
  month: MarketerFigures;
  target: MarketerFigures;
  week_score: number | null;
  month_score: number | null;
}

export interface MarketersPage {
  branch: FollowBranch;
  week_start: string;
  week_end: string;
  month: string;
  weeks_in_month: number;
  role: string | null;
  role_label: string;
  can_write: boolean;
  can_edit_marketers: boolean;
  can_target: boolean;
  can_configure: boolean;
  locked: boolean;
  metrics: Array<{ key: string; label: string; wka: boolean }>;
  marketers: MarketerRow[];
  totals: { week: MarketerFigures; month: MarketerFigures };
}

const q = (branch: string | null) => (branch ? `&branch=${branch}` : '');

export const followApi = {
  classes: (branch: string | null, month: string) =>
    api<{ branches: FollowBranch[]; page: ClassVisitsPage | null }>(`/branch-meetings/class-visits/?month=${month}${q(branch)}`),
  recordVisit: (body: { branch: string; trainer: string; date: string; scores: Record<string, number>; course: string; present: number | null; notes: string }) =>
    api<ClassVisitsPage>('/branch-meetings/class-visits/', { method: 'POST', body }),
  removeVisit: (id: string) => api<ClassVisitsPage>(`/branch-meetings/class-visits/${id}/`, { method: 'DELETE' }),
  addTrainer: (branch: string, name: string) =>
    api<ClassVisitsPage>('/branch-meetings/class-visits/trainers/', { method: 'POST', body: { branch, name } }),
  removeTrainer: (id: string) => api<ClassVisitsPage>(`/branch-meetings/class-visits/trainers/${id}/`, { method: 'DELETE' }),

  marketers: (branch: string | null, week: string) =>
    api<{ branches: FollowBranch[]; page: MarketersPage | null }>(`/branch-meetings/marketers/?week=${week}${q(branch)}`),
  addMarketer: (branch: string, name: string) => api<MarketersPage>('/branch-meetings/marketers/', { method: 'POST', body: { branch, name } }),
  removeMarketer: (id: string) => api<MarketersPage>(`/branch-meetings/marketers/${id}/`, { method: 'DELETE' }),
  saveWeek: (id: string, week: string, values: Record<string, string>) =>
    api<MarketersPage>(`/branch-meetings/marketers/${id}/`, { method: 'PUT', body: { week, values } }),
  saveTargets: (id: string, month: string, week: string, targets: Record<string, string>) =>
    api<MarketersPage>(`/branch-meetings/marketers/${id}/`, { method: 'PUT', body: { month, week, targets } }),
};

export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** أسبوع المسوقين بيبدأ السبت (زي السيرفر). */
export function saturdayOf(d: Date): string {
  return isoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 1) % 7)));
}

export function shiftDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDay(new Date(y, m - 1, d + days));
}

export function dayLabel(iso: string, weekday = true): string {
  return new Intl.DateTimeFormat('ar', weekday ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'long' }).format(
    new Date(`${iso}T12:00:00`),
  );
}
