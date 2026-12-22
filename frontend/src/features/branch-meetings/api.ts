/** `/api/v1/branch-meetings/*` — «اجتماعات الفروع»: الاجتماع اليومي 9–10 بين مدير الفرع ورؤساء الأقسام، يثبته النظام بكود متغير وموقع الموبايل. */
import { apiFetch } from '../../shared/api';
import type { UserRef } from '../approvals/api';

export type Department = 'finance' | 'training' | 'marketing' | 'admin' | 'hr';
export type FieldKind = 'number' | 'text' | 'yesno';
export type RemoteReason = 'visit' | 'work_task' | 'outside_meeting' | 'other_branch';
export type MeetingStatus = 'open' | 'held' | 'partial' | 'weak' | 'missed' | 'exempt';
export type CardStatus = MeetingStatus | 'not_started';
export type CardRole = 'manager' | 'head' | 'regional' | 'quality' | 'executive' | 'witness';

export interface BranchRef {
  id: string;
  name: string;
  institute: string;
}

export interface MeetingMeta {
  has_any: boolean;
  can_manage: boolean;
  can_report: boolean;
  window: { start: number; end: number; remind_before: number; close_grace: number };
  remote_days: number;
  departments: Array<{ key: Department; label: string }>;
  field_kinds: Array<{ key: FieldKind; label: string }>;
  reasons: Array<{ key: RemoteReason; label: string }>;
}

export interface TodayCard {
  branch: BranchRef;
  role: CardRole;
  departments: Department[];
  status: CardStatus;
  meeting_id: string | null;
  mode: '' | 'in_branch' | 'remote';
  started_at: string | null;
  manager_on_leave: boolean;
  has_manager: boolean;
  can_start: boolean;
  attended: '' | 'in_branch' | 'remote';
  can_check_in: boolean;
  check_in_id: string | null;
}

/** خانة في تقرير القسم: مشتركة (من الإعدادات) أو خاصة بالفرع؛ «removed» أُزيلت بعد ما اتكتبت، و«saved» نسخة المحضر المقفول. */
export interface ReportField {
  id: string;
  department: Department;
  label: string;
  kind: FieldKind;
  required: boolean;
  scope: 'shared' | 'branch' | 'removed' | 'saved';
}

export interface ItemField extends ReportField {
  value: string;
  can_remove: boolean;
}

export interface MeetingItem {
  department: Department;
  label: string;
  author: UserRef | null;
  head: UserRef | null;
  fields: ItemField[];
  written: boolean;
  updated_at: string | null;
  approved_at: string | null;
  approved_by: UserRef | null;
  review: string;
  can_edit: boolean;
  can_approve: boolean;
  can_add_field: boolean;
}

export interface Attendance {
  user: UserRef;
  role: 'head' | 'witness';
  kind: 'in_branch' | 'remote';
  remote_reason: RemoteReason | '';
  over_remote_limit: boolean;
  distance_m: number | null;
  checked_at: string;
  confirmed_at: string | null;
  objection: string;
}

export interface Expected {
  user_id: string;
  user: UserRef | null;
  departments: Department[];
  state: 'leave' | 'absent' | 'pending' | 'in_branch' | 'remote';
}

export interface Meeting {
  id: string;
  branch: BranchRef;
  date: string;
  status: MeetingStatus;
  open: boolean;
  mode: '' | 'in_branch' | 'remote';
  remote_reason: RemoteReason | '';
  over_remote_limit: boolean;
  manager: UserRef | null;
  start_distance_m: number | null;
  started_at: string | null;
  closed_at: string | null;
  closed_by_system: boolean;
  close_by: string;
  proofs: number;
  min_proofs: number;
  absent: UserRef[];
  excused: UserRef[];
  expected: Expected[];
  attendance: Attendance[];
  items: MeetingItem[];
  decisions: string;
  is_manager: boolean;
  my_departments: Department[];
  my_attendance: { kind: 'in_branch' | 'remote'; confirmed_at: string | null } | null;
  can_close: boolean;
  can_check_in: boolean;
  can_confirm: boolean;
}

export interface HistoryRow {
  id: string;
  branch: BranchRef;
  date: string;
  status: MeetingStatus;
  mode: '' | 'in_branch' | 'remote';
  remote_reason: RemoteReason | '';
  over_remote_limit: boolean;
  manager: UserRef | null;
  proofs: number;
  absent: number;
  closed_by_system: boolean;
}

export interface ReportRow {
  branch: BranchRef;
  working_days: number;
  held: number;
  partial: number;
  weak: number;
  missed: number;
  exempt: number;
  open: number;
  remote: number;
  over_remote_limit: number;
  head_absences: number;
  warnings: number;
  rate: number | null;
}

export interface SettingsBranch extends BranchRef {
  enabled: boolean;
  latitude: number | null;
  longitude: number | null;
  radius_m: number | null;
  managers: UserRef[];
  heads: Partial<Record<Department, UserRef>>;
  quality: UserRef[];
  witnesses: UserRef[];
}

export interface MeetingSettings {
  window_start: number;
  window_end: number;
  remind_before: number;
  close_grace: number;
  off_days: number[];
  remote_days: number;
  absence_limit: number;
  radius_m: number;
  branches: SettingsBranch[];
  fields: ReportField[];
  leaves: Array<{ id: string; user: UserRef; start: string; end: string }>;
  holidays: Array<{ id: string; date: string; label: string }>;
}

export const STATUS_LABEL: Record<CardStatus, string> = {
  not_started: 'لم يبدأ بعد',
  open: 'جارٍ الآن',
  held: 'تم',
  partial: 'ناقص',
  weak: 'إثبات ضعيف',
  missed: 'لم يُعقد',
  exempt: 'معفى — إجازة المدير',
};

export const REASON_LABEL: Record<RemoteReason, string> = {
  visit: 'زيارة',
  work_task: 'مهمة عمل',
  outside_meeting: 'اجتماع خارج الفرع',
  other_branch: 'في فرع آخر',
};

export const DEPT_LABEL: Record<Department, string> = {
  finance: 'القسم المالي',
  training: 'قسم التدريب',
  marketing: 'قسم التسويق',
  admin: 'القسم الإداري',
  hr: 'الموارد البشرية',
};

export const KIND_LABEL: Record<FieldKind, string> = { number: 'رقم', text: 'نص', yesno: 'نعم / لا' };

export const ROLE_LABEL: Record<CardRole, string> = {
  manager: 'مدير الفرع',
  head: 'رئيس قسم',
  regional: 'المدير الإقليمي',
  quality: 'متابعة الجودة',
  executive: 'متابعة',
  witness: 'يحضر الاجتماع',
};

/** أيام الأسبوع بترقيم الخادم (الاثنين = 0). */
export const WEEKDAYS: Array<[number, string]> = [
  [5, 'السبت'],
  [6, 'الأحد'],
  [0, 'الاثنين'],
  [1, 'الثلاثاء'],
  [2, 'الأربعاء'],
  [3, 'الخميس'],
  [4, 'الجمعة'],
];

export function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export const branchMeetingsApi = {
  meta: () => apiFetch<MeetingMeta>('/branch-meetings/meta/'),
  today: () => apiFetch<{ date: string; working_day: boolean; cards: TodayCard[] }>('/branch-meetings/today/'),
  start: (body: { branch_id: string; mode: 'remote'; reason: RemoteReason }) =>
    apiFetch<Meeting>('/branch-meetings/start/', { method: 'POST', body }),
  get: (id: string) => apiFetch<Meeting>(`/branch-meetings/${id}/`),
  code: (id: string) => apiFetch<{ code: string | null; seconds: number }>(`/branch-meetings/${id}/code/`),
  item: (id: string, body: { department: Department; values: Record<string, string> }) =>
    apiFetch<Meeting>(`/branch-meetings/${id}/item/`, { method: 'POST', body }),
  approve: (id: string, body: { department: Department; note: string }) =>
    apiFetch<Meeting>(`/branch-meetings/${id}/approve/`, { method: 'POST', body }),
  addField: (body: { department: Department; label: string; kind: FieldKind; required: boolean; branch_id: string | null }) =>
    apiFetch<ReportField>('/branch-meetings/fields/', { method: 'POST', body }),
  removeField: (id: string) => apiFetch<ReportField>(`/branch-meetings/fields/${id}/`, { method: 'DELETE' }),
  decisions: (id: string, text: string) => apiFetch<Meeting>(`/branch-meetings/${id}/decisions/`, { method: 'POST', body: { text } }),
  confirm: (id: string, objection: string) => apiFetch<Meeting>(`/branch-meetings/${id}/confirm/`, { method: 'POST', body: { objection } }),
  close: (id: string) => apiFetch<Meeting>(`/branch-meetings/${id}/close/`, { method: 'POST', body: {} }),
  history: (month: string) => apiFetch<HistoryRow[]>(`/branch-meetings/history/?month=${month}`),
  report: (month: string) => apiFetch<{ month: string; rows: ReportRow[] }>(`/branch-meetings/report/?month=${month}`),
  settings: () => apiFetch<MeetingSettings>('/branch-meetings/settings/'),
  saveSettings: (body: Record<string, unknown>) => apiFetch<MeetingSettings>('/branch-meetings/settings/', { method: 'PUT', body }),
  addLeave: (body: { user_id: string; start: string; end: string }) =>
    apiFetch<MeetingSettings>('/branch-meetings/settings/leaves/', { method: 'POST', body }),
  removeLeave: (id: string) => apiFetch<MeetingSettings>(`/branch-meetings/settings/leaves/${id}/`, { method: 'DELETE' }),
  addHoliday: (body: { date: string; label: string }) =>
    apiFetch<MeetingSettings>('/branch-meetings/settings/holidays/', { method: 'POST', body }),
  removeHoliday: (id: string) => apiFetch<MeetingSettings>(`/branch-meetings/settings/holidays/${id}/`, { method: 'DELETE' }),
};
