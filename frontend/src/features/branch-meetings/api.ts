/** `/api/v1/branch-meetings/*` — «اجتماعات الفروع»: الاجتماع اليومي 9–10 بين مدير الفرع ورؤساء الأقسام، يثبته النظام بكود متغير وموقع الموبايل. */
import { ApiError, apiFetch, rawFetch } from '../../shared/api';
import type { UserRef } from '../approvals/api';
import type { AttachmentMeta } from '../correspondence/api';

export type Department = 'finance' | 'training' | 'marketing' | 'admin' | 'general' | 'hr';
export type FieldKind = 'number' | 'text' | 'yesno';
/** «إرفاق ملف» جنب أي نوع خانة. */
export type AttachMode = 'none' | 'optional' | 'required';
export const ATTACH_LABEL: Record<AttachMode, string> = { none: 'بدون ملف', optional: 'ملف اختياري', required: 'ملف مطلوب' };
export const MAX_BOX_FILES = 5;
/** «مفيش جديد» في خانة: السبب بدل القيمة. */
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
  can_wka: boolean;
  can_wka_config: boolean;
  can_wka_analysis: boolean;
  can_class_visits: boolean;
  can_marketers: boolean;
  can_employee_evals?: boolean;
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
  /** اتفعّل بعد ميعاد اجتماع النهارده: أول يوم يتحسب عليه. */
  starts_on: string | null;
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
  attach: AttachMode;
  /** «مفيش جديد» مسموح في الخانة (المسؤول يقفله على اللي لازم تتكتب). */
  allow_none: boolean;
  scope: 'shared' | 'branch' | 'removed' | 'saved';
  /** خانة برنامج تسويق: تتدار من «برامج التسويق» مش من هنا. */
  program?: string;
}

export interface ItemField extends ReportField {
  value: string;
  /** ملفات الخانة (مختومة، تنزل لأعضاء الاجتماع). */
  files: AttachmentMeta[];
  /** «مفيش جديد» بسببه بدل القيمة. */
  none: NoneMark | null;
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

export interface MeetingAction {
  id: string;
  date: string;
  department: Department | '';
  text: string;
  status: 'open' | 'done' | 'dropped';
  created_by: UserRef;
  done_at: string | null;
  done_by: UserRef | null;
  carried: boolean;
  can_done: boolean;
  can_manage: boolean;
  orders: Array<{ id: string; assignee: UserRef; status: 'open' | 'created' | 'replaced'; mine: boolean }>;
  can_order: boolean;
}

export interface WeeklyField {
  label: string;
  kind: FieldKind;
  count: number;
  sum: number | null;
  yes: number;
  no: number;
  entries: Array<{ date: string; value: string }>;
  /** ملفات الخانة باليوم. */
  files?: Array<AttachmentMeta & { date: string }>;
  /** أيام «مفيش جديد» بأسبابها، والأيام اللي اتسابت فاضية، وأطول كام يوم «مفيش جديد» ورا بعض. */
  none?: number;
  none_reasons?: Partial<Record<NoneReason, number>>;
  empty?: number;
  none_run?: number;
  none_flag?: boolean;
}

export interface WeeklyReport {
  id: string;
  branch: BranchRef;
  week_start: string;
  week_end: string;
  deadline: string;
  submit_from: string;
  days: Array<{ date: string; working: boolean; status: MeetingStatus | 'none' | 'off' | 'upcoming'; meeting_id: string | null; mode: string; absent: number; proofs: number }>;
  counts: { held: number; partial: number; weak: number; missed: number; exempt: number; working_days: number };
  meetings_rate: number | null;
  departments: Array<{ department: Department; label: string; days: number; approved: number; fields: WeeklyField[] }>;
  decisions: Array<{ date: string; text: string }>;
  directives: Array<{ date: string; department: Department; label: string; text: string }>;
  actions: Array<{ id: string; date: string; department: Department | ''; text: string; status: MeetingAction['status']; done_at: string | null; carried: boolean }>;
  actions_done: number;
  actions_total: number;
  achievement: number | null;
  notes: string;
  submitted_at: string | null;
  submitted_by: UserRef | null;
  late: boolean;
  can_edit: boolean;
  can_submit: boolean;
  evaluation: WeekEvaluation;
}

export interface WeekEvaluation {
  score: number | null;
  line: number;
  week_start: string;
  parts: Array<{ key: string; label: string; weight: number; pct: number | null; detail: string }>;
}

export interface WeekEvalSettings {
  weights: Record<string, number>;
  alert: number;
  parts: Array<{ key: string; label: string }>;
  can_edit: boolean;
}

export interface WeeklyRow {
  branch: BranchRef;
  report_id: string | null;
  held: number;
  working_days: number;
  meetings_rate: number | null;
  actions_done: number;
  actions_total: number;
  achievement: number | null;
  submitted_at: string | null;
  late: boolean;
  score: number | null;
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
  actions: MeetingAction[];
  can_add_action: boolean;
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
  /** تفعيل الفروع والتعيينات — لمدير النظام بس؛ التنفيذي يشوفها من غير تعديل. */
  can_assign?: boolean;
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
  programs: MarketingProgram[];
}

export interface MarketingProgram {
  key: string;
  label: string;
}

/** أرقام برنامج تسويق في شهر لفرع. */
export interface ProgramStat extends MarketingProgram {
  inquiries: number | null;
  registered: number | null;
  target: number | null;
  achievement: number | null;
  conversion: number | null;
  last_registered: number | null;
  change: number | null;
  projection: number | null;
}

export interface MonthAction {
  id: string;
  date: string;
  department: Department | '';
  text: string;
  status: MeetingAction['status'];
  done_at: string | null;
  done_by: string | null;
  done_days: number | null;
  done_in_month: boolean;
  open_days: number | null;
  overdue: boolean;
  carried: boolean;
  orders: Array<{ assignee: string; status: 'open' | 'created' | 'replaced' }>;
}

/** «تقرير الشهر المفصّل» لفرع: رئيس القسم بيشوف قسمه بس (scope = department). */
export interface MonthDetail {
  branch: BranchRef;
  month: string;
  scope: 'full' | 'department';
  departments: Array<{ key: Department; label: string }>;
  meetings: { working_days: number; rate: number | null; held: number; partial: number; weak: number; missed: number; exempt: number; open: number } | null;
  days: Array<{ date: string; status: MeetingStatus; mode: string; absent: number; meeting_id: string | null; reports: number }>;
  actions: MonthAction[];
  actions_summary: { total: number; done: number; open: number; dropped: number; overdue: number; rate: number | null; avg_days: number | null; overdue_after: number };
  reports: WeeklyReport['departments'];
  /** كل قسم: كتب كام تقرير من الاجتماعات المنعقدة اللي كانت مستنياه، والأيام اللي ما كتبش فيها (اللي ما كتبش خالص الأول). */
  coverage?: Array<{ department: Department; label: string; expected: number; written: number; missing: string[] }>;
  decisions: Array<{ date: string; text: string }>;
  directives: Array<{ date: string; department: Department; label: string; text: string }>;
  programs: ProgramStat[] | null;
  can_target: boolean;
  marketers: Array<{ key: string; label: string; total: number | null }> | null;
}

export interface ProgramsOverview {
  month: string;
  programs: MarketingProgram[];
  rows: Array<{ branch: BranchRef; programs: ProgramStat[] }>;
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

// --- «معيار WKA» ----------------------------------------------------------------------

export type WkaLineKind = 'target' | 'low' | 'std' | 'share' | 'score' | 'late' | 'auto' | 'count' | 'info';
/** ok محسوب · blank لم يُدخل (= صفر) · no_target لا مستهدف · none لا يوجد · off لا ينطبق · info للمعلومة. */
export type WkaStatus = 'ok' | 'blank' | 'no_target' | 'none' | 'off' | 'info';
export type WkaSection = 'info' | 'fin' | 'trn' | 'mkt' | 'adm';

export interface WkaLine {
  key: string;
  label: string;
  kind: WkaLineKind;
  weight: number;
  unit: string;
  value: number | null;
  target: number | null;
  std: number | null;
  of: string | null;
  pct: number | null;
  status: WkaStatus;
  formula: string;
  /** Its share of the final score, and the points of the final it cost (null = out of the calculation). */
  share?: number;
  loss?: number | null;
}

/** «لماذا X؟» of a node: the calculation, what lowered it, what scored full and what was left out. */
export interface WkaWhy {
  calc: string;
  top: Array<{ label: string; pct: number | null; loss: number }>;
  full: string[];
  out: Array<{ label: string; reason: string }>;
}

export interface WkaStep {
  key: string;
  label: string;
  calc: string;
  pct: number | null;
  loss: number | null;
}

export interface WkaExplain {
  steps: { sections: WkaStep[]; departments: WkaStep; visit: WkaStep; final: WkaStep; total_loss: number | null };
  reasons: Array<{ key: string; label: string; path: string; basis: string; pct: number | null; loss: number }>;
}

export interface WkaNode {
  key: string;
  label: string;
  weight: number;
  note: string;
  children: Array<WkaNode | WkaLine>;
  pct: number | null;
  status: WkaStatus;
  formula: string;
  share?: number;
  loss?: number | null;
  why?: WkaWhy;
}

export function isWkaNode(x: WkaNode | WkaLine): x is WkaNode {
  return 'children' in x;
}

export type WkaProof = AttachmentMeta & { proof_id: string };

export interface WkaScores {
  final: number | null;
  departments: number | null;
  visit: number | null;
  sections: Record<'fin' | 'trn' | 'mkt' | 'adm', number | null>;
}

export interface WkaVisit {
  id: string;
  scheduled_at: string;
  mode: 'in_person' | 'remote';
  link: string;
  status: 'scheduled' | 'recorded';
  created_by: UserRef | null;
  minutes: string;
  score: number | null;
  recorded_at: string | null;
  recorded_by: UserRef | null;
  minutes_file: AttachmentMeta | null;
  on_behalf: boolean;
  response: '' | 'confirmed' | 'commented';
  response_text: string;
  responded_at: string | null;
  responded_by: UserRef | null;
  can_record: boolean;
  can_respond: boolean;
  can_cancel: boolean;
}

export interface WkaSubmission {
  id: string;
  version: number;
  file: AttachmentMeta;
  correspondence_id: string | null;
  submitted_at: string;
  submitted_by: UserRef | null;
  reopened_at: string | null;
  reopened_by: UserRef | null;
  reopen_reason: string;
}

export interface WkaMonth extends WkaScores {
  id: string;
  branch: BranchRef;
  month: string;
  trial: boolean;
  no_visit: boolean;
  explain: WkaExplain;
  marketers: Record<string, number>;
  visits: WkaVisit[];
  can_schedule: boolean;
  submission: WkaSubmission | null;
  versions: number;
  locked: boolean;
  month_over: boolean;
  can_submit: boolean;
  can_reopen: boolean;
  submit_blockers: string[];
  pledge: string;
  info: WkaNode;
  tree: WkaNode;
  proofs: Record<WkaSection, WkaProof[]>;
  filled: number;
  expected: number;
  editable_until: string;
  can_edit: boolean;
  can_target: boolean;
  values_at: string | null;
  targets_at: string | null;
}

export interface WkaRow extends WkaScores {
  branch: BranchRef;
  wka_id: string;
  filled: number;
  expected: number;
  submitted: boolean;
}

export interface WkaConfig {
  trial: boolean;
  programs: Array<{ key: string; label: string }>;
  tunable: Array<{ key: string; label: string; what: 'std' | 'weight'; value: number }>;
  defaults: Record<string, number>;
  office: UserRef[];
}

async function postWkaForm(path: string, form: FormData): Promise<WkaMonth> {
  const res = await rawFetch(path, { method: 'POST', headers: { Accept: 'application/json' }, body: form });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as WkaMonth;
}

export type WkaItemChange = { key: string; label: string; where: string; pct: number; prev_pct: number; change: number };
export type WkaAnalysisRow = WkaScores & {
  branch: { id: string; name: string; institute: string };
  wka_id: string;
  submitted: boolean;
  filled: number;
  expected: number;
  prev: (WkaScores & { month: string }) | null;
  avg: { final: number | null; departments: number | null; months: number };
  delta: { final: number | null; departments: number | null; sections: WkaScores['sections'] };
  trend: 'up' | 'down' | 'flat' | 'new';
  drops: WkaItemChange[];
  rises: WkaItemChange[];
  weak: Array<{ key: string; label: string; where: string; pct: number }>;
  no_visit_months: number;
  reasons: Array<{ label: string; where: string; pct: number | null; loss: number }>;
  rank: number | null;
  prev_rank: number | null;
};
export type WkaAiResult = {
  summary: string;
  branches: Array<{ branch: string; headline: string; points: string[]; actions: string[] }>;
  recommendations: string[];
  watch: string[];
};
export type WkaAi = {
  id: string;
  month: string;
  status: 'pending' | 'done' | 'failed';
  error: string;
  branches: number;
  model: string;
  created_at: string;
  finished_at: string | null;
  result: WkaAiResult | null;
};
export type WkaAnalysisData = {
  month: string;
  trial: boolean;
  totals: {
    branches: number; final: number | null; departments: number | null; up: number; down: number; flat: number;
    no_visit: number; submitted: number; best: string | null; worst: string | null;
  };
  rows: WkaAnalysisRow[];
  ai_enabled: boolean;
  analyses: WkaAi[];
};

export type ClassRubricItem = { key: string; label: string };
export type ClassVisit = {
  id: string;
  date: string;
  trainer: { id: string; name: string };
  visitor: UserRef | null;
  scores: Array<{ key: string; label: string; score: number; max: number }>;
  score: number | null;
  course: string;
  present: number | null;
  notes: string;
  can_delete: boolean;
};
export type ClassVisitsPage = {
  branch: { id: string; name: string; institute: string };
  month: string;
  role: string | null;
  role_label: string;
  can_write: boolean;
  can_edit_trainers: boolean;
  can_configure: boolean;
  locked: boolean;
  rubric: ClassRubricItem[];
  max: number;
  target: number;
  today: string;
  suggestion: { id: string; name: string } | null;
  progress: { pct: number | null; detail: string };
  trainers: Array<{ id: string; name: string; removed: boolean; visits: number; avg: number | null; last: string | null }>;
  visits: ClassVisit[];
};
export type ClassVisitsData = { branches: Array<{ id: string; name: string; institute: string }>; page: ClassVisitsPage | null };

export type MarketerFigures = Record<string, number | null>;
export type MarketersPage = {
  branch: { id: string; name: string; institute: string };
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
  marketers: Array<{
    id: string; name: string; removed: boolean; week: MarketerFigures; month: MarketerFigures; target: MarketerFigures;
    week_score: number | null; month_score: number | null;
  }>;
  totals: { week: MarketerFigures; month: MarketerFigures };
};

export const marketersApi = {
  get: (branch: string | null, week: string) =>
    apiFetch<{ branches: Array<{ id: string; name: string; institute: string }>; page: MarketersPage | null }>(
      `/branch-meetings/marketers/?week=${week}${branch ? `&branch=${branch}` : ''}`),
  add: (branch: string, name: string) => apiFetch<MarketersPage>('/branch-meetings/marketers/', { method: 'POST', body: { branch, name } }),
  remove: (id: string) => apiFetch<MarketersPage>(`/branch-meetings/marketers/${id}/`, { method: 'DELETE' }),
  saveWeek: (id: string, week: string, values: Record<string, string>) =>
    apiFetch<MarketersPage>(`/branch-meetings/marketers/${id}/`, { method: 'PUT', body: { week, values } }),
  saveTargets: (id: string, month: string, week: string, targets: Record<string, string>) =>
    apiFetch<MarketersPage>(`/branch-meetings/marketers/${id}/`, { method: 'PUT', body: { month, week, targets } }),
  saveConfig: (items: Array<{ key?: string; label: string }>) =>
    apiFetch<{ metrics: Array<{ key: string; label: string }> }>('/branch-meetings/marketers/config/', { method: 'PUT', body: { items } }),
};

export type EvalCriterion = { key: string; label: string; weight: number };
export type EvalStatus = 'draft' | 'manager' | 'regional' | 'executive' | 'approved' | 'returned';
/** Who evaluated whom: a head's staff, the manager's heads, the regional's branch manager, the executive's regionals. */
export type EvalKind = 'staff' | 'head' | 'manager' | 'regional';

export type EmployeeEval = {
  id: string;
  month: string;
  employee: UserRef;
  evaluator: UserRef;
  kind: EvalKind;
  kind_label: string;
  department: string;
  department_label: string;
  status: EvalStatus;
  status_label: string;
  criteria: EvalCriterion[];
  scores: Record<string, number>;
  notes: string;
  final: number | null;
  grade: string;
  submitted_at: string | null;
  manager_by: UserRef | null;
  manager_at: string | null;
  regional_by: UserRef | null;
  regional_at: string | null;
  approved_by: UserRef | null;
  approved_at: string | null;
  returned_by: UserRef | null;
  returned_at: string | null;
  return_reason: string;
  sent_by: UserRef | null;
  sent_at: string | null;
  correspondence_id: string | null;
  can_edit: boolean;
  can_submit: boolean;
  can_delete: boolean;
  can_approve: boolean;
  can_return: boolean;
  can_send: boolean;
};
export type EmployeeEvalsPage = {
  branch: { id: string; name: string; institute: string };
  month: string;
  open: boolean;
  role: string | null;
  role_label: string;
  can_configure: boolean;
  criteria: EvalCriterion[];
  has_regional: boolean;
  mine: Array<{
    employee: UserRef & { job_title: string };
    kind: EvalKind;
    kind_label: string;
    department_label: string;
    taken: boolean;
    chain: string;
    eval: EmployeeEval | null;
  }>;
  review: Array<EmployeeEval & { job_title: string; pending_me: boolean }>;
};

export const employeeEvalsApi = {
  get: (branch: string | null, month: string) =>
    apiFetch<{ branches: Array<{ id: string; name: string; institute: string; pending: number }>; page: EmployeeEvalsPage | null }>(
      `/branch-meetings/employee-evals/?month=${month}${branch ? `&branch=${branch}` : ''}`),
  save: (body: { branch: string; month: string; employee: string; scores: Record<string, string>; notes: string; submit: boolean }) =>
    apiFetch<EmployeeEvalsPage>('/branch-meetings/employee-evals/', { method: 'POST', body }),
  act: (id: string, action: 'submit' | 'approve' | 'return' | 'send', reason = '') =>
    apiFetch<EmployeeEvalsPage>(`/branch-meetings/employee-evals/${id}/`, { method: 'POST', body: { action, reason } }),
  remove: (id: string) => apiFetch<EmployeeEvalsPage>(`/branch-meetings/employee-evals/${id}/`, { method: 'DELETE' }),
  saveConfig: (items: Array<{ key?: string; label: string; weight: number | string }>) =>
    apiFetch<{ criteria: EvalCriterion[] }>('/branch-meetings/employee-evals/config/', { method: 'PUT', body: { items } }),
};

export const classVisitsApi = {
  get: (branch: string | null, month: string) =>
    apiFetch<ClassVisitsData>(`/branch-meetings/class-visits/?month=${month}${branch ? `&branch=${branch}` : ''}`),
  record: (body: { branch: string; trainer: string; date: string; scores: Record<string, number>; course: string; present: number | null; notes: string }) =>
    apiFetch<ClassVisitsPage>('/branch-meetings/class-visits/', { method: 'POST', body }),
  remove: (id: string) => apiFetch<ClassVisitsPage>(`/branch-meetings/class-visits/${id}/`, { method: 'DELETE' }),
  addTrainer: (branch: string, name: string) =>
    apiFetch<ClassVisitsPage>('/branch-meetings/class-visits/trainers/', { method: 'POST', body: { branch, name } }),
  removeTrainer: (id: string) => apiFetch<ClassVisitsPage>(`/branch-meetings/class-visits/trainers/${id}/`, { method: 'DELETE' }),
  saveConfig: (body: { items?: ClassRubricItem[] | Array<{ label: string; key?: string }>; target?: number }) =>
    apiFetch<{ rubric: ClassRubricItem[]; target: number }>('/branch-meetings/class-visits/config/', { method: 'PUT', body }),
};

export const wkaApi = {
  analysis: (month: string) => apiFetch<WkaAnalysisData>(`/branch-meetings/wka/analysis/?month=${month}`),
  startAi: (month: string) => apiFetch<WkaAi>('/branch-meetings/wka/analysis/ai/', { method: 'POST', body: { month } }),
  /** «تحليل الأداء» PDF (ومعه تحليل مكتوب من تحليلاتي لو اخترته). */
  analysisPdf: async (month: string, ai?: string | null): Promise<Blob> => {
    const res = await rawFetch(`/branch-meetings/wka/analysis/pdf/?month=${month}${ai ? `&ai=${ai}` : ''}`, {});
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res.blob();
  },
  sendAnalysis: (body: { month: string; to_ids: string[]; cc_ids: string[]; note: string; ai?: string | null }) =>
    apiFetch<{ correspondence_id: string; reference_number: string }>('/branch-meetings/wka/analysis/send/', { method: 'POST', body }),
  getAi: (id: string) => apiFetch<WkaAi>(`/branch-meetings/wka/analysis/ai/${id}/`),
  overview: (month: string) => apiFetch<{ month: string; trial: boolean; rows: WkaRow[] }>(`/branch-meetings/wka/overview/?month=${month}`),
  get: (id: string) => apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/`),
  open: (branchId: string, month: string) => apiFetch<WkaMonth>(`/branch-meetings/wka/?branch=${branchId}&month=${month}`),
  save: (id: string, action: 'values' | 'targets', data: Record<string, number | string | null>) =>
    apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/${action}/`, { method: 'PUT', body: { [action]: data } }),
  setOff: (id: string, off: string[]) => apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/off/`, { method: 'PUT', body: { off } }),
  addProofs: (id: string, section: WkaSection, files: File[]) => {
    const form = new FormData();
    form.append('section', section);
    for (const f of files) form.append('files', f, f.name);
    return postWkaForm(`/branch-meetings/wka/${id}/proofs/`, form);
  },
  removeProof: (id: string, proofId: string) => apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/proofs/${proofId}/`, { method: 'DELETE' }),
  scheduleVisit: (id: string, body: { at: string; mode: WkaVisit['mode']; link: string }) =>
    apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/visits/`, { method: 'POST', body }),
  recordVisit: (visitId: string, body: { minutes: string; score: string; files: File[] }) => {
    const form = new FormData();
    form.append('minutes', body.minutes);
    form.append('score', body.score);
    for (const f of body.files) form.append('file', f, f.name);
    return postWkaForm(`/branch-meetings/wka/visits/${visitId}/record/`, form);
  },
  respondVisit: (visitId: string, comment: string) =>
    apiFetch<WkaMonth>(`/branch-meetings/wka/visits/${visitId}/respond/`, { method: 'POST', body: { comment } }),
  cancelVisit: (visitId: string) => apiFetch<WkaMonth>(`/branch-meetings/wka/visits/${visitId}/cancel/`, { method: 'POST', body: {} }),
  submit: (id: string, password: string) => apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/submit/`, { method: 'POST', body: { password } }),
  reopen: (id: string, reason: string) => apiFetch<WkaMonth>(`/branch-meetings/wka/${id}/reopen/`, { method: 'POST', body: { reason } }),
  config: () => apiFetch<WkaConfig>('/branch-meetings/wka/config/'),
  saveConfig: (body: { overrides?: Record<string, number>; programs?: Array<{ key?: string; label: string }>; trial?: boolean; office?: string[] }) =>
    apiFetch<WkaConfig>('/branch-meetings/wka/config/', { method: 'PUT', body }),
};

export const branchMeetingsApi = {
  meta: () => apiFetch<MeetingMeta>('/branch-meetings/meta/'),
  today: () => apiFetch<{ date: string; working_day: boolean; cards: TodayCard[] }>('/branch-meetings/today/'),
  start: (body: { branch_id: string; mode: 'remote'; reason: RemoteReason }) =>
    apiFetch<Meeting>('/branch-meetings/start/', { method: 'POST', body }),
  get: (id: string) => apiFetch<Meeting>(`/branch-meetings/${id}/`),
  code: (id: string) => apiFetch<{ code: string | null; seconds: number }>(`/branch-meetings/${id}/code/`),
  item: (id: string, body: { department: Department; values: Record<string, string>; files?: Record<string, string[]>; none?: Record<string, NoneMark> }) =>
    apiFetch<Meeting>(`/branch-meetings/${id}/item/`, { method: 'POST', body }),
  approve: (id: string, body: { department: Department; note: string }) =>
    apiFetch<Meeting>(`/branch-meetings/${id}/approve/`, { method: 'POST', body }),
  addField: (body: { department: Department; label: string; kind: FieldKind; required: boolean; attach: AttachMode; allow_none?: boolean; branch_id: string | null }) =>
    apiFetch<ReportField>('/branch-meetings/fields/', { method: 'POST', body }),
  setAttach: (id: string, attach: AttachMode) => apiFetch<ReportField>(`/branch-meetings/fields/${id}/`, { method: 'PATCH', body: { attach } }),
  setAllowNone: (id: string, allow_none: boolean) => apiFetch<ReportField>(`/branch-meetings/fields/${id}/`, { method: 'PATCH', body: { allow_none } }),
  removeField: (id: string) => apiFetch<ReportField>(`/branch-meetings/fields/${id}/`, { method: 'DELETE' }),
  decisions: (id: string, text: string) => apiFetch<Meeting>(`/branch-meetings/${id}/decisions/`, { method: 'POST', body: { text } }),
  confirm: (id: string, objection: string) => apiFetch<Meeting>(`/branch-meetings/${id}/confirm/`, { method: 'POST', body: { objection } }),
  close: (id: string) => apiFetch<Meeting>(`/branch-meetings/${id}/close/`, { method: 'POST', body: {} }),
  addAction: (id: string, body: { text: string; department: Department | '' }) =>
    apiFetch<Meeting>(`/branch-meetings/${id}/add-action/`, { method: 'POST', body }),
  orderTask: (actionId: string, body: { assignee_id: string; note: string }) =>
    apiFetch<{ id: string; status: string }>(`/branch-meetings/actions/${actionId}/task-order/`, { method: 'POST', body }),
  settleAction: (actionId: string, status: MeetingAction['status']) =>
    apiFetch<{ id: string; status: string }>(`/branch-meetings/actions/${actionId}/`, { method: 'POST', body: { status } }),
  weeklyOverview: (week: string) =>
    apiFetch<{ week_start: string; week_end: string; rows: WeeklyRow[]; evaluation: WeekEvalSettings }>(`/branch-meetings/weekly/overview/?week=${week}`),
  weekEvalConfig: (body: { weights?: Record<string, number>; alert?: number }) =>
    apiFetch<{ weights: Record<string, number>; alert: number }>('/branch-meetings/week-evaluation/', { method: 'PUT', body }),
  weekly: (id: string) => apiFetch<WeeklyReport>(`/branch-meetings/weekly/${id}/`),
  weeklyNotes: (id: string, notes: string) => apiFetch<WeeklyReport>(`/branch-meetings/weekly/${id}/`, { method: 'PUT', body: { notes } }),
  weeklySubmit: (id: string) => apiFetch<WeeklyReport>(`/branch-meetings/weekly/${id}/submit/`, { method: 'POST', body: {} }),
  history: (month: string) => apiFetch<HistoryRow[]>(`/branch-meetings/history/?month=${month}`),
  report: (month: string) => apiFetch<{ month: string; rows: ReportRow[] }>(`/branch-meetings/report/?month=${month}`),
  monthDetail: (branch: string, month: string) => apiFetch<MonthDetail>(`/branch-meetings/month-detail/?branch=${branch}&month=${month}`),
  programs: (month: string) => apiFetch<ProgramsOverview>(`/branch-meetings/programs/?month=${month}`),
  savePrograms: (programs: Array<{ key?: string; label: string }>) =>
    apiFetch<{ programs: MarketingProgram[] }>('/branch-meetings/programs/', { method: 'PUT', body: { programs } }),
  saveTargets: (body: { branch_id: string; month: string; targets: Record<string, number | null> }) =>
    apiFetch<{ programs: ProgramStat[] }>('/branch-meetings/programs/targets/', { method: 'PUT', body }),
  settings: () => apiFetch<MeetingSettings>('/branch-meetings/settings/'),
  saveSettings: (body: Record<string, unknown>) => apiFetch<MeetingSettings>('/branch-meetings/settings/', { method: 'PUT', body }),
  addLeave: (body: { user_id: string; start: string; end: string }) =>
    apiFetch<MeetingSettings>('/branch-meetings/settings/leaves/', { method: 'POST', body }),
  removeLeave: (id: string) => apiFetch<MeetingSettings>(`/branch-meetings/settings/leaves/${id}/`, { method: 'DELETE' }),
  addHoliday: (body: { date: string; label: string }) =>
    apiFetch<MeetingSettings>('/branch-meetings/settings/holidays/', { method: 'POST', body }),
  removeHoliday: (id: string) => apiFetch<MeetingSettings>(`/branch-meetings/settings/holidays/${id}/`, { method: 'DELETE' }),
};

// --- «قارن الفترات والفروع» (قرار 2026-12-26) -------------------------------------------------

export type CompareKind = 'weeks' | 'months';
export type CompareChartKind = 'bars' | 'line' | 'change' | 'sections';

export interface CompareChart {
  kind: CompareChartKind;
  metric: string;
  /** معرّف الفرع لرسم الأقسام. */
  branch: string;
  title: string;
  caption: string;
}

export interface CompareData {
  kind: CompareKind;
  periods: string[];
  branches: Array<{ id: string; name: string; institute: string }>;
  metrics: Array<{ key: string; label: string; unit: '%' | 'count' }>;
  sections: Array<{ key: string; label: string }>;
  /** فرع ← فترة ← مؤشر. */
  values: Record<string, Record<string, Record<string, number | null>>>;
  section_values: Record<string, Record<string, Record<string, number | null> | null>>;
  trial: boolean;
  default_charts: CompareChart[];
}

export interface CompareResult {
  summary: string;
  findings: string[];
  branches: Array<{ branch: string; branch_id: string; headline: string; points: string[]; actions: string[] }>;
  recommendations: string[];
  charts: CompareChart[];
}

export interface Comparison {
  id: string;
  kind: CompareKind;
  periods: string[];
  branches: number;
  status: 'pending' | 'done' | 'failed';
  error: string;
  model: string;
  created_at: string;
  finished_at: string | null;
  data?: CompareData | null;
  result?: CompareResult | null;
}

export const compareApi = {
  get: (kind: CompareKind, periods: string[], branches: string[]) =>
    apiFetch<{ data: CompareData; ai_enabled: boolean; comparisons: Comparison[] }>(
      `/branch-meetings/compare/?kind=${kind}&periods=${periods.join(',')}&branches=${branches.join(',')}`,
    ),
  start: (body: { kind: CompareKind; periods: string[]; branches: string[] }) =>
    apiFetch<Comparison>('/branch-meetings/compare/ai/', { method: 'POST', body }),
  one: (id: string) => apiFetch<Comparison>(`/branch-meetings/compare/ai/${id}/`),
};
