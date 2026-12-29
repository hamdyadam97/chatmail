/** «متابعة الفروع»: الاجتماع اليومي للفرع — البدء والحضور بالكود وموقع الموبايل، والمحضر. */
import { api } from './api';
import type { Position } from './location';
import type { AttachmentMeta } from './types';

export type NoneReason = 'nothing' | 'done_before' | 'postponed' | 'not_needed';
export const NONE_LABEL: Record<NoneReason, string> = {
  nothing: 'لم يحدث شيء اليوم',
  done_before: 'تم إنجازه قبل كده',
  postponed: 'مؤجل',
  not_needed: 'مش مطلوب اليوم',
};
export interface NoneMark {
  reason: NoneReason;
  note: string;
}

export interface MeetingUserRef {
  id: string;
  full_name: string;
  username: string;
}

export type Department = 'finance' | 'training' | 'marketing' | 'admin' | 'general' | 'hr';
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
  /** الفرع اتفعّل بعد ميعاد النهارده: أول يوم عمل يتحسب عليه (YYYY-MM-DD)، وإلا null. */
  starts_on?: string | null;
  attended: '' | 'in_branch' | 'remote';
  can_check_in: boolean;
  check_in_id: string | null;
}

/** خانة في تقرير القسم؛ «removed» أُزيلت بعد ما اتكتبت، و«saved» نسخة المحضر المقفول. */
export interface ItemField {
  id: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** «إرفاق ملف» جنب النوع (نسخة الخادم القديمة من غيره = بدون ملف). */
  attach?: 'none' | 'optional' | 'required';
  /** «مفيش جديد» مسموح في الخانة. */
  allow_none?: boolean;
  /** «مفيش جديد» بسببه بدل القيمة. */
  none?: NoneMark | null;
  scope: 'shared' | 'branch' | 'removed' | 'saved';
  value: string;
  files?: AttachmentMeta[];
}

export interface MeetingItem {
  department: Department;
  label: string;
  author: MeetingUserRef | null;
  head: MeetingUserRef | null;
  fields: ItemField[];
  written: boolean;
  updated_at: string | null;
  approved_at: string | null;
  approved_by: MeetingUserRef | null;
  review: string;
  can_edit: boolean;
  can_approve: boolean;
}

export interface MeetingAction {
  id: string;
  date: string;
  department: Department | '';
  text: string;
  status: 'open' | 'done' | 'dropped';
  created_by: MeetingUserRef;
  done_at: string | null;
  done_by: MeetingUserRef | null;
  carried: boolean;
  can_done: boolean;
  can_manage: boolean;
  orders: Array<{ id: string; assignee: MeetingUserRef; status: 'open' | 'created' | 'replaced'; mine: boolean }>;
  can_order: boolean;
}

export interface Attendance {
  user: MeetingUserRef;
  role: 'head' | 'witness';
  kind: 'in_branch' | 'remote';
  remote_reason: RemoteReason | '';
  over_remote_limit: boolean;
  distance_m: number | null;
  checked_at: string;
  confirmed_at: string | null;
  objection: string;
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
  manager: MeetingUserRef | null;
  start_distance_m: number | null;
  started_at: string | null;
  closed_at: string | null;
  closed_by_system: boolean;
  close_by: string;
  proofs: number;
  min_proofs: number;
  absent: MeetingUserRef[];
  excused: MeetingUserRef[];
  expected: Array<{ user_id: string; user: MeetingUserRef | null; departments: Department[]; state: 'leave' | 'absent' | 'pending' | 'in_branch' | 'remote' }>;
  attendance: Attendance[];
  items: MeetingItem[];
  decisions: string;
  actions: MeetingAction[];
  can_add_action: boolean;
  is_manager: boolean;
  my_departments: Department[];
  my_attendance: { kind: 'in_branch' | 'remote'; confirmed_at: string | null } | null;
  can_close: boolean;
  can_check_in: boolean;
  can_confirm: boolean;
}

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/** اسم اليوم من تاريخ YYYY-MM-DD («الأحد»). */
export function weekdayOf(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()];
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
  admin: 'القبول والتسجيل',
  general: 'القسم الإداري',
  hr: 'الموارد البشرية',
};

export const ROLE_LABEL: Record<CardRole, string> = {
  manager: 'مدير الفرع',
  head: 'رئيس قسم',
  regional: 'المدير الإقليمي',
  quality: 'متابعة الجودة',
  executive: 'متابعة',
  witness: 'يحضر الاجتماع',
};

export const branchMeetingsApi = {
  meta: () => api<{ has_any: boolean; can_manage: boolean; can_report: boolean }>('/branch-meetings/meta/'),
  today: () => api<{ date: string; working_day: boolean; cards: TodayCard[] }>('/branch-meetings/today/'),
  start: (body: { branch_id: string; mode: 'in_branch' | 'remote'; reason?: RemoteReason; location?: Position }) =>
    api<Meeting>('/branch-meetings/start/', { method: 'POST', body }),
  get: (id: string) => api<Meeting>(`/branch-meetings/${id}/`),
  code: (id: string) => api<{ code: string | null; seconds: number }>(`/branch-meetings/${id}/code/`),
  checkIn: (id: string, body: { code: string; mode: 'in_branch' | 'remote'; reason?: RemoteReason; location?: Position }) =>
    api<Meeting>(`/branch-meetings/${id}/check-in/`, { method: 'POST', body }),
  item: (id: string, body: { department: Department; values: Record<string, string>; files?: Record<string, string[]>; none?: Record<string, NoneMark> }) =>
    api<Meeting>(`/branch-meetings/${id}/item/`, { method: 'POST', body }),
  approve: (id: string, body: { department: Department; note: string }) =>
    api<Meeting>(`/branch-meetings/${id}/approve/`, { method: 'POST', body }),
  decisions: (id: string, text: string) => api<Meeting>(`/branch-meetings/${id}/decisions/`, { method: 'POST', body: { text } }),
  confirm: (id: string, objection: string) => api<Meeting>(`/branch-meetings/${id}/confirm/`, { method: 'POST', body: { objection } }),
  close: (id: string) => api<Meeting>(`/branch-meetings/${id}/close/`, { method: 'POST', body: {} }),
  addAction: (id: string, body: { text: string; department: Department | '' }) =>
    api<Meeting>(`/branch-meetings/${id}/add-action/`, { method: 'POST', body }),
  settleAction: (actionId: string, status: MeetingAction['status']) =>
    api<{ id: string; status: string }>(`/branch-meetings/actions/${actionId}/`, { method: 'POST', body: { status } }),
};
