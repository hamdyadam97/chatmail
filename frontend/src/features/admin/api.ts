/**
 * إدارة الموظفين والهيكل والأدوار — بيانات حسابات وتنظيم فقط. لا شيء هنا
 * يلمس الأجهزة أو المفاتيح أو المحتوى (الفصل التقني SEC-08)، والخادم يفرض
 * النطاق لكل عملية (accounts.manage_users / org.manage_structure /
 * accounts.manage_sessions / roles.manage).
 */
import { ApiError, apiFetch, rawFetch } from '../../shared/api';

export interface UnitRef {
  id: string;
  name: string;
  code: string;
}

export interface Membership {
  id: string;
  institute: UnitRef;
  branch: UnitRef | null;
  department: UnitRef | null;
  job_title: string;
  employment_type: EmploymentType;
  is_primary: boolean;
  started_on: string;
  ended_on: string | null;
  is_current: boolean;
}

export type EmploymentType = 'full_time' | 'part_time' | 'volunteer' | 'contract';

/** فلاتر قائمة الموظفين (القائمة والتصدير). */
export interface ManagedFilters {
  q?: string;
  status?: 'active' | 'inactive' | 'all';
  branch?: string;
  /** never = لم يدخل بعد، must_change = بانتظار تغيير كلمة المرور، done = دخل وغيّرها. */
  login?: '' | 'never' | 'must_change' | 'done';
  /** مستلمو تعميم (لمن يتابع اطلاعه)، و`ack` حالتهم فيه. */
  announcement?: string;
  ack?: '' | 'yes' | 'no' | 'read' | 'unread';
}

function managedQuery(params: ManagedFilters): URLSearchParams {
  const s = new URLSearchParams();
  for (const key of ['q', 'status', 'branch', 'login', 'announcement', 'ack'] as const) {
    const v = params[key];
    if (v) s.set(key, v);
  }
  return s;
}

export interface TitleRef {
  id: string;
  name: string;
}

/** «honorifics» = الألقاب قبل الاسم، «positions» = المناصب بعده. */
export type TitleKind = 'honorifics' | 'positions';

export interface TitleItem extends TitleRef {
  sort_order: number;
  /** كم موظفًا يحمله. */
  people: number;
}

export interface TitleList {
  items: TitleItem[];
  can_edit: boolean;
  /** كم شخصًا بلا لقب / بلا منصب بعد. */
  unset: number;
}

export interface ManagedUser {
  id: string;
  username: string;
  first_name: string;
  last_name: string;
  /** الاسم المجرد (للتعديل والفرز). */
  full_name: string;
  /** ما يراه الناس: اللقب + الاسم. */
  display_name?: string;
  honorific?: TitleRef | null;
  position?: TitleRef | null;
  phone: string;
  optional_email: string | null;
  /** إيميل التنبيهات الخارجي (فارغ = لا إيميلات). */
  notify_email?: string;
  is_active: boolean;
  must_change_password: boolean;
  mfa_enabled: boolean;
  last_login_at: string | null;
  /** Last authenticated request (written at most every 15 minutes). */
  last_active_at: string | null;
  created_at: string;
  deactivated_at: string | null;
  active_sessions: number | null;
  memberships: Membership[];
  /** مع فلتر التعميم فقط: حالته في التعميم المختار. */
  announcement_state?: { read_at: string | null; acknowledged_at: string | null };
}

export interface Page<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface Institute {
  id: string;
  name: string;
  code: string;
  is_active: boolean;
}

export interface Branch {
  id: string;
  institute: string;
  name: string;
  code: string;
  city: string;
  is_active: boolean;
}

export interface Department {
  id: string;
  institute: string;
  branch: string | null;
  parent: string | null;
  name: string;
  code: string;
}

export interface UnitChoice {
  institute: string;
  branch?: string | null;
  department?: string | null;
}

export type RoleScope = 'institute' | 'branch' | 'branches' | 'central';

export interface RoleInfo {
  code: string;
  name_ar: string;
  /** الأدوار الخمسة فقط تُسند؛ القديمة تظهر ما دام أحد يحملها. */
  assignable: boolean;
  scope: RoleScope | null;
  holders: number;
  permissions: Array<{ code: string; name_ar: string }>;
}

export interface Assignment {
  id: string;
  user: string;
  full_name: string;
  role: string;
  role_name: string;
  institute: string | null;
  branch: string | null;
  department: string | null;
  granted_by: string | null;
  granted_at: string;
  expires_at: string | null;
}

export const adminApi = {
  /** branch: معرّف فرع العضوية الرئيسية، أو 'none' لمن لا فرع له. */
  managed: (params: ManagedFilters & { page?: number }) => {
    const s = managedQuery({ status: 'all', ...params });
    s.set('page', String(params.page ?? 1));
    return apiFetch<Page<ManagedUser>>(`/users/managed/?${s.toString()}`);
  },
  createUser: (body: {
    username: string;
    first_name: string;
    last_name: string;
    phone: string;
    optional_email?: string | null;
    membership?: { institute_id: string; branch_id?: string | null; department_id?: string | null; job_title?: string; employment_type?: EmploymentType };
  }) => apiFetch<{ id: string; temp_password?: string; tasks_sync?: TasksSync }>('/users/', { method: 'POST', body }),
  /** الاسم الذي يراه الجميع = الاسم الأول + اسم العائلة. */
  rename: (id: string, firstName: string, lastName: string) =>
    apiFetch<unknown>(`/users/${id}/`, { method: 'PATCH', body: { first_name: firstName, last_name: lastName } }),
  /** اللقب والمنصب من قائمتي المدير (null = بلا). */
  setTitles: (id: string, body: { honorific_id?: string | null; position_id?: string | null }) =>
    apiFetch<unknown>(`/users/${id}/`, { method: 'PATCH', body }),
  titles: (kind: TitleKind) => apiFetch<TitleList>(`/users/titles/${kind}/`),
  addTitle: (kind: TitleKind, name: string) =>
    apiFetch<TitleList>(`/users/titles/${kind}/`, { method: 'POST', body: { name } }),
  renameTitle: (kind: TitleKind, id: string, name: string) =>
    apiFetch<TitleList>(`/users/titles/${kind}/${id}/`, { method: 'PATCH', body: { name } }),
  reorderTitles: (kind: TitleKind, ids: string[]) =>
    apiFetch<TitleList>(`/users/titles/${kind}/`, { method: 'PUT', body: { ids } }),
  /** هذا اللقب/المنصب لكل من ليس له واحد بعد (من له يبقى كما هو). */
  fillUnset: (kind: TitleKind, id: string) =>
    apiFetch<TitleList & { count: number }>(`/users/titles/${kind}/${id}/fill-unset/`, { method: 'POST' }),
  /** تعيين جماعي: للمحددين، أو لكل نتائج فلتر القائمة. القيمة null = إزالة، والمفتاح الغائب = بلا تغيير. */
  bulkTitles: (
    filters: ManagedFilters,
    body: { ids?: string[]; all?: boolean; honorific_id?: string | null; position_id?: string | null },
  ) =>
    apiFetch<{ changed: Partial<Record<TitleKind, number>> }>(`/users/managed/bulk-titles/?${managedQuery(filters).toString()}`, {
      method: 'POST',
      body,
    }),
  deleteTitle: (kind: TitleKind, id: string) =>
    apiFetch<TitleList>(`/users/titles/${kind}/${id}/`, { method: 'DELETE' }),
  /** الجوال (الموظف يغيّره من «ملفي»، والمدير يصححه من هنا). */
  setPhone: (id: string, phone: string) =>
    apiFetch<{ tasks_sync?: TasksSync }>(`/users/${id}/`, { method: 'PATCH', body: { phone } }),
  setNotifyEmail: (id: string, address: string) =>
    apiFetch<unknown>(`/users/${id}/`, { method: 'PATCH', body: { notify_email: address } }),
  setActive: (id: string, isActive: boolean, reason = '') =>
    apiFetch<unknown>(`/users/${id}/`, { method: 'PATCH', body: { is_active: isActive, deactivation_reason: reason } }),
  /** استيراد موظفين من Excel: معاينة (apply=false) ثم إنشاء بنفس الملف. */
  importEmployees: async (file: File, opts: { apply: boolean; createBranches: boolean }): Promise<ImportResult> => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('apply', opts.apply ? '1' : '0');
    form.append('create_branches', opts.createBranches ? '1' : '0');
    const res = await rawFetch('/users/import/', { method: 'POST', headers: { Accept: 'application/json' }, body: form });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data);
    return data as ImportResult;
  },
  /** قائمة الموظفين بنفس فلاتر الصفحة كملف Excel. */
  /** نفس القائمة PDF للطباعة: الاسم، جهة العمل، الحالة، (والتعميم المختار). */
  exportManagedPdf: async (params: ManagedFilters): Promise<Blob> => {
    const res = await rawFetch(`/users/managed/export/pdf/?${managedQuery(params).toString()}`, {});
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res.blob();
  },
  exportManaged: async (params: ManagedFilters): Promise<Blob> => {
    const s = managedQuery(params);
    const res = await rawFetch(`/users/managed/export/?${s.toString()}`, {});
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res.blob();
  },
  importTemplate: async (): Promise<Blob> => {
    const res = await rawFetch('/users/import/template/', {});
    if (!res.ok) throw new ApiError(res.status, null);
    return res.blob();
  },
  /** كلمة مؤقتة يكتبها المسؤول؛ وبلا كلمة يُصدر الخادم واحدة عشوائية (حساب جديد). */
  resetPassword: (id: string, password?: string) =>
    apiFetch<{ temp_password: string }>(`/users/${id}/reset-password/`, { method: 'POST', body: password ? { password } : {} }),
  /** حذف نهائي لحساب لم يُستخدم أبدًا؛ الخادم يرفض (409) ما سواه. */
  deleteUser: (id: string) => apiFetch<null>(`/users/${id}/`, { method: 'DELETE' }),
  /** حذف نهائي لحساب مستخدَم (مدير النظام فقط): تبقى رسائله عند مستلميها باسم «موظف محذوف». */
  purgeUser: (id: string, confirmUsername: string) =>
    apiFetch<{ purged: boolean }>(`/users/${id}/purge/`, { method: 'POST', body: { confirm_username: confirmUsername } }),
  revokeSessions: (id: string) => apiFetch<{ revoked: number }>(`/users/${id}/revoke-sessions/`, { method: 'POST' }),
  memberships: (id: string) => apiFetch<Membership[]>(`/users/${id}/memberships/`),
  addMembership: (id: string, body: UnitChoice & { job_title?: string; employment_type?: EmploymentType; is_primary?: boolean }) =>
    apiFetch<Membership>(`/users/${id}/memberships/`, { method: 'POST', body }),
  updateMembership: (id: string, mid: string, body: { job_title?: string; make_primary?: boolean; end?: boolean }) =>
    apiFetch<Membership>(`/users/${id}/memberships/${mid}/`, { method: 'PATCH', body }),
  transfer: (id: string, body: UnitChoice & { job_title?: string; employment_type?: EmploymentType }) =>
    apiFetch<Membership>(`/users/${id}/transfer/`, { method: 'POST', body }),

  institutes: () => apiFetch<Institute[]>('/org/institutes/'),
  branches: () => apiFetch<Branch[]>('/org/branches/'),
  departments: () => apiFetch<Department[]>('/org/departments/'),
  createInstitute: (body: { name: string; code: string }) => apiFetch<Institute>('/org/institutes/', { method: 'POST', body }),
  createBranch: (body: { institute: string; name: string; code: string; city: string }) =>
    apiFetch<Branch>('/org/branches/', { method: 'POST', body }),
  updateBranch: (id: string, body: Partial<Pick<Branch, 'name' | 'city' | 'is_active'>>) =>
    apiFetch<Branch>(`/org/branches/${id}/`, { method: 'PATCH', body }),
  createDepartment: (body: { institute: string; branch: string | null; parent: string | null; name: string; code: string }) =>
    apiFetch<Department>('/org/departments/', { method: 'POST', body }),
  /** الأقسام الخمسة لكل فرع ناقصه واحد منها (القسم بنفس المعنى بيتحسب موجود). */
  baseDepartments: () => apiFetch<{ created: number; branches: number }>('/org/departments/base/', { method: 'POST' }),
  /** قسم واحد لمجموعة: كل موظف ياخد القسم بالمعنى ده في فرعه هو، ويتبعت للمهام. */
  bulkDepartment: (filters: ManagedFilters, body: { ids?: string[]; all?: boolean; department: string }) =>
    apiFetch<BulkDepartmentResult>(`/users/managed/bulk-department/?${managedQuery(filters).toString()}`, { method: 'POST', body }),
  updateDepartment: (id: string, body: Partial<Pick<Department, 'name'>>) =>
    apiFetch<Department>(`/org/departments/${id}/`, { method: 'PATCH', body }),

  roleCatalog: () => apiFetch<RoleInfo[]>('/roles/catalog/'),
  assignments: (username?: string) =>
    apiFetch<Assignment[]>(`/roles/assignments/${username ? `?user=${encodeURIComponent(username)}` : ''}`),
  assign: (body: { user_id: string; role_code: string; institute_id?: string | null; branch_id?: string | null; branch_ids?: string[]; department_id?: string | null; expires_at?: string | null }) =>
    apiFetch<unknown>('/roles/assignments/', { method: 'POST', body }),
  revokeAssignment: (id: string) => apiFetch<null>(`/roles/assignments/${id}/`, { method: 'DELETE' }),
};

export const EMPLOYMENT_LABELS: Record<EmploymentType, string> = {
  full_time: 'دوام كامل',
  part_time: 'دوام جزئي',
  volunteer: 'تطوع',
  contract: 'عقد',
};

export function unitLabel(m: Pick<Membership, 'institute' | 'branch' | 'department'>): string {
  return [m.institute.name, m.branch?.name, m.department?.name].filter(Boolean).join(' / ');
}

export interface ImportRow {
  name: string;
  username: string;
  branch: string;
  branch_matched: string | null;
  status: string;
  will_create: boolean;
  created: boolean;
  temp_password?: string;
}

export interface ImportResult {
  applied: boolean;
  created: number;
  rows: ImportRow[];
  shared_temp_password: string | null;
  new_branches: string[];
  tasks_sync?: TasksSync | null;
}

/** إرسال الموظف لـ«صرخة – المهام» لحظة ما الأدمن ينشئه أو يعدّله (قرار 2026-12-27). */
export type TasksSync = 'sent' | 'failed' | 'no_address' | 'off';

export interface BulkDepartmentResult {
  changed: number;
  /** فرعه مفيهوش القسم ده. */
  no_department: number;
  /** ملوش فرع (على مستوى المعهد). */
  no_branch: number;
  not_allowed: number;
  tasks_sync: TasksSync | null;
}

/** الأقسام الخمسة اللي في كل فرع (2026-12-27). */
export const BASE_DEPARTMENTS = ['التدريب', 'المالية', 'التسويق', 'الإداري', 'الجودة'];

/** نفس توحيد أسماء الأقسام اللي في الخادم (tasks_sync.department_name): «الشؤون المالية» = المالية. */
export function departmentMeaning(name: string): string {
  const n = name.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  const canon: Array<[string, string]> = [
    ['تدريب', 'التدريب'], ['مالي', 'المالية'], ['محاسب', 'المالية'], ['تسويق', 'التسويق'],
    ['جوده', 'الجودة'], ['موارد', 'الموارد البشرية'], ['اداري', 'الإداري'], ['اداره', 'الإداري'],
  ];
  return canon.find(([w]) => n.includes(w))?.[1] ?? name.trim();
}

export const TASKS_SYNC_WARNING: Partial<Record<TasksSync, string>> = {
  failed: 'اتحفظ هنا، بس ما وصلش لنظام المهام (ممكن يكون واقف). هيتبعت لما مدير النظام يشغّل أمر النقل sync_tasks_staff.',
  no_address: 'اتحفظ هنا، بس ما اتبعتش لنظام المهام: اسم المستخدم ما ينفعش يبقى عنوان بريد.',
};
