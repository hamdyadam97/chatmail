/** الموافقات — نفس عقد الموقع (`/api/v1/approvals/`). */
import { API_BASE, ApiError, api, authHeaders, refreshSession } from './api';
import type { UserRef } from './types';

export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'returned' | 'completed' | 'cancelled';
export type Decision = 'approved' | 'rejected' | 'returned';
export type StepStatus = 'waiting' | 'active' | 'approved' | 'rejected' | 'returned' | 'cancelled' | 'skipped';

export interface FileMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export type FileKind = 'sign' | 'view';

/** «طلب واحد بمرفقاته»: ملف إضافي — «للتوقيع» (يوقّعه كل معتمد) أو «للاطلاع». */
export interface RequestFile {
  id: string;
  kind: FileKind;
  source_file: FileMeta;
  signed_file: FileMeta | null;
  signature_count: number;
  page_count: number;
  page_signatures: Record<string, number>;
}

export type LocalFile = { uri: string; name: string; mime: string; size?: number };

export interface ApprovalRequest {
  id: string;
  correspondence: { id: string; reference_number: string | null };
  status: RequestStatus;
  current_step_order: number;
  requested_by: UserRef;
  workflow_id?: string | null;
  created_at: string;
  decided_at: string | null;
  steps: {
    step_order: number;
    step_type: 'all' | 'any';
    status: StepStatus;
    approvers: { user: UserRef; decision: { decision: Decision; decided_at: string; verify_code: string | null; approver?: UserRef } | null; deferred_at: string | null }[];
  }[];
  my_slot: { slot_user_id: string; delegated: boolean } | null;
  my_early_step: number | null;
  reminded_at?: string | null;
  signable: boolean;
  workflow_name: string | null;
  title: string | null;
  source_file: FileMeta | null;
  signed_file: FileMeta | null;
  signature_count: number;
  page_count: number | null;
  files?: RequestFile[];
  events: ApprovalEvent[];
  can_resubmit: boolean;
  /** «طلب إعادة فتح» للطلب المرفوض: مقدّمه يطلب خلال 30 يومًا، والمدير التنفيذي يقرر. */
  reopen_state?: '' | 'pending' | 'approved' | 'refused';
  reopen_deadline?: string | null;
  can_request_reopen?: boolean;
  can_decide_reopen?: boolean;
  can_withdraw?: boolean;
  deliver_to?: UserRef[];
  deliver_cc?: UserRef[];
  /** «نسخة للعلم»: يتابعون الطلب ولا يقررون. */
  watchers?: UserRef[];
  delivered_correspondence?: { id: string; reference_number: string | null } | null;
  /** المنفّذ بعد الاعتماد: approved = بانتظار التنفيذ، completed = منفَّذ. */
  executor?: UserRef | null;
  can_execute?: boolean;
  /** «إلغاء الطلب»: قبل الاعتماد لمقدّمه، وبعده (قبل التنفيذ) لمقدّمه أو منفّذه أو المدير التنفيذي بالسبب. */
  can_cancel?: boolean;
  execution_blocked_at?: string | null;
  execution_file?: FileMeta | null;
  completed_at?: string | null;
  /** رُفع «موقّعًا مسبقًا» خارج النظام — موقّع من هذا الشخص بحسب مقدّم الطلب. */
  presigned_by?: UserRef | null;
  presigned_disputed_at?: string | null;
  /** أنا الموقّع المذكور: «لم أوقّعه». */
  can_dispute?: boolean;
  /** التدقيق بعد التنفيذ. */
  auditor?: UserRef | null;
  audit_state?: '' | 'pending' | 'flagged' | 'passed';
  audited_at?: string | null;
  /** «مهلة التدقيق»: حتى متى يستطيع المدقق التدقيق؛ و«تدقيق تلقائي» حين انتهت. */
  audit_due_at?: string | null;
  audit_auto?: boolean;
  can_audit?: boolean;
  can_resend_audit?: boolean;
}

export interface ApprovalEvent {
  id: string;
  /** تعليق يرد على ملاحظة في السجل. */
  reply_to: string | null;
  kind: string;
  actor: UserRef;
  step_order: number;
  note: string;
  /** ملفات التعليق أو الرد (لكل من يقرأ الطلب). */
  files?: FileMeta[];
  created_at: string;
}

export interface RequestType {
  id: string;
  name: string;
  steps: unknown[];
  executor?: UserRef | null;
  /** من يمكن ذكره موقّعًا لطلب «معتمد مسبقًا» (فارغ = النوع لا يقبله). */
  presigned_signers?: UserRef[];
  /** «مسار الاعتماد» لي بالأسماء، ومن يصله للعلم تلقائيًا. */
  chain?: { step_order: number; type: 'all' | 'any'; people: UserRef[] }[];
  chain_error?: string | null;
  observers?: UserRef[];
}

export type Box = 'pending_mine' | 'requested_by_me' | 'received' | 'watching' | 'executor' | 'auditor';

/** «للتدقيق»: بانتظار التدقيق، عليها ملاحظة، مدقَّقة. */
export type AuditStage = 'waiting' | 'flagged' | 'passed';

/** «للتنفيذ»: أين الطلب الآن. */
export type ExecutorStage = 'mine' | 'approvers' | 'waiting' | 'done' | 'closed';

export interface ExecutorSummary {
  total: number;
  counts: Record<ExecutorStage, number>;
  requesters: { id: string; full_name: string; count: number }[];
}

/** الحالة كما تُعرض: لطلب له منفّذ «بانتظار التنفيذ» / «تعذّر التنفيذ» / «منفَّذ». */
export function executionLabel(
  r: Pick<ApprovalRequest, 'status' | 'executor' | 'execution_blocked_at' | 'audit_state' | 'audit_auto'>,
): string | null {
  if (r.status === 'completed' && r.audit_state) {
    return { pending: 'بانتظار التدقيق', flagged: 'ملاحظة تدقيق', passed: r.audit_auto ? 'تدقيق تلقائي' : 'مدقَّق ✓' }[r.audit_state];
  }
  if (!r.executor) return null;
  if (r.status === 'completed') return 'منفَّذ ✓';
  if (r.status === 'approved') return r.execution_blocked_at ? 'تعذّر التنفيذ' : 'بانتظار التنفيذ';
  return null;
}

export const STATUS_LABELS: Record<RequestStatus, string> = {
  pending: 'قيد الاعتماد',
  approved: 'معتمد',
  rejected: 'مرفوض',
  returned: 'معاد للمراجعة',
  completed: 'مكتمل',
  cancelled: 'ملغى',
};

export const STEP_LABELS: Record<StepStatus, string> = {
  waiting: 'بالانتظار',
  active: 'جارية',
  approved: 'معتمدة',
  rejected: 'مرفوضة',
  returned: 'معادة',
  cancelled: 'ملغاة',
  skipped: 'تم تخطيها',
};

export const EVENT_LABELS: Record<string, string> = {
  approved: 'اعتمد',
  rejected: 'رفض',
  returned: 'أعاده للمراجعة',
  deferred: 'أجّل البتّ',
  resubmitted: 'أعاد إرساله',
  resubmitted_file: 'أعاد إرساله بملف جديد',
  skipped: 'تخطّى هذه الخطوة وقرر مباشرة',
  carried: 'اعتمد هذه الخطوة أيضًا (باعتماده السابق)',
  reminded: 'ذكّر بالتوقيع',
  withdrawn: 'سحب اعتماده — بدأ الطلب من جديد',
  comment: 'علّق',
  executed: 'نفّذ الطلب ✓',
  not_executed: 'تعذّر عليه التنفيذ',
  cancelled: 'ألغى الطلب',
  presigned: 'رفعه معتمدًا وموقّعًا مسبقًا',
  disputed: 'أفاد أنه لم يوقّعه — أُوقف الطلب',
  audit_passed: 'دقّق الطلب — سليم',
  audit_flagged: 'أبدى ملاحظة تدقيق — أُعيد للمنفّذ',
  audit_resent: 'ردّ على ملاحظة التدقيق وأعاده للتدقيق',
  audit_auto_passed: 'انتهت مهلة تدقيقه — أُغلق «تدقيق تلقائي»',
  reopen_requested: 'طلب إعادة فتح الطلب المرفوض',
  reopen_approved: 'وافق على إعادة فتح الطلب — يبدأ من أول خطوة بعد إعادة الإرسال',
  reopen_refused: 'رفض إعادة فتح الطلب',
};

/** عنوان الطلب للعرض (بلا اسم النوع المكرر). */
export function requestTitle(r: ApprovalRequest): string {
  if (r.title) return r.title.replace(`${r.workflow_name}: `, '');
  return r.correspondence.reference_number ?? 'طلب اعتماد';
}

export const approvalsApi = {
  list: (box: Exclude<Box, 'executor' | 'auditor'>) => api<ApprovalRequest[]>(`/approvals/?box=${box}`),
  /** «للتنفيذ» بالفلاتر (الخادم يطبقها؛ أحدث 200). */
  executorList: (f: { stage: ExecutorStage | ''; requester: string; q: string }) => {
    const qs = ['box=executor', ...Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`)];
    return api<{ count: number; results: ApprovalRequest[]; truncated: boolean }>(`/approvals/?${qs.join('&')}`);
  },
  /** كل طلبات الاعتماد على المحادثة (ما أقرؤه منها)، أيًا كانت الرسالة المفتوحة. */
  forCorrespondence: (id: string) => api<ApprovalRequest[]>(`/approvals/?box=correspondence&correspondence_id=${id}`),
  executorSummary: () => api<ExecutorSummary>('/approvals/executor-summary/'),
  auditList: (stage: AuditStage) => api<ApprovalRequest[]>(`/approvals/?box=auditor&stage=${stage}`),
  auditSummary: () => api<{ is_auditor: boolean; total: number; counts: Record<AuditStage, number> }>('/approvals/audit-summary/'),
  /** المدقق: «سليم» أو «ملاحظة تدقيق» (بملاحظة) فيعود للمنفّذ. */
  audit: (id: string, result: 'passed' | 'flagged', note: string) =>
    api<ApprovalRequest>(`/approvals/${id}/audit/`, { method: 'POST', body: { result, note } }),
  get: (id: string) => api<ApprovalRequest>(`/approvals/${id}/`),
  decide: (
    id: string,
    body: { decision: Decision; note?: string; password?: string; page?: number; files?: { id: string; page: number }[] },
  ) =>
    api<ApprovalRequest>(`/approvals/${id}/decide/`, { method: 'POST', body }),
  defer: (id: string, note: string) => api<ApprovalRequest>(`/approvals/${id}/defer/`, { method: 'POST', body: { note } }),
  remind: (id: string) => api<ApprovalRequest & { reminded: number }>(`/approvals/${id}/remind/`, { method: 'POST' }),
  /** تعليق أو رد، ومعه حتى 5 ملفات (الملف وحده تعليق). */
  comment: (id: string, text: string, replyTo: string | null, files: LocalFile[] = []) =>
    files.length
      ? commentWithFiles(id, text, replyTo, files)
      : api<ApprovalRequest>(`/approvals/${id}/comment/`, { method: 'POST', body: { text, reply_to: replyTo } }),
  withdraw: (id: string) => api<ApprovalRequest>(`/approvals/${id}/withdraw/`, { method: 'POST', body: {} }),
  cancel: (id: string, note = '') => api<ApprovalRequest>(`/approvals/${id}/cancel/`, { method: 'POST', body: { note } }),
  /** مقدّم الطلب المرفوض يطلب إعادة فتحه بالسبب، والمدير التنفيذي يوافق أو يرفض. */
  requestReopen: (id: string, reason: string) =>
    api<ApprovalRequest>(`/approvals/${id}/reopen/`, { method: 'POST', body: { reason } }),
  decideReopen: (id: string, approve: boolean, note: string) =>
    api<ApprovalRequest>(`/approvals/${id}/reopen/decide/`, { method: 'POST', body: { approve, note } }),
  /** «تعذّر التنفيذ» بالسبب (المنفّذ). */
  notExecuted: (id: string, note: string) =>
    api<ApprovalRequest>(`/approvals/${id}/not-executed/`, { method: 'POST', body: { note } }),
  /** «لم أوقّعه»: الموقّع المذكور لطلب رُفع موقّعًا مسبقًا. */
  dispute: (id: string, note: string) => api<ApprovalRequest>(`/approvals/${id}/dispute/`, { method: 'POST', body: { note } }),
  signature: () => api<{ has_signature: boolean }>('/approvals/signature/'),
  types: () => api<RequestType[]>('/approvals/request-types/'),
};

async function commentWithFiles(id: string, text: string, replyTo: string | null, files: LocalFile[]): Promise<ApprovalRequest> {
  const send = async () => {
    const form = new FormData();
    form.append('text', text);
    if (replyTo) form.append('reply_to', replyTo);
    for (const f of files) form.append('files', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
    return fetch(`${API_BASE}/approvals/${id}/comment/`, { method: 'POST', headers: await authHeaders(), body: form });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, null, 'تعذر الإرسال — تأكد من الإنترنت');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as ApprovalRequest;
}

/** «طلب جديد»: ملف PDF أو صورة أو أكثر (تتحول PDF على الخادم).
 * split: «كل ملف طلب منفصل» — يرجع {requests}. */
export async function fileRequest(input: {
  workflowId: string;
  title: string;
  note: string;
  files: { file: LocalFile; kind: FileKind; title?: string }[];
  split?: boolean;
  deliverTo?: string[];
  watchers?: string[];
  /** موقّع مسبقًا من هذا المعتمد: يذهب للمنفّذ مباشرة. */
  presignedBy?: string | null;
}): Promise<ApprovalRequest | { requests: ApprovalRequest[] }> {
  const send = async () => {
    const form = new FormData();
    form.append('workflow_id', input.workflowId);
    form.append('title', input.title);
    form.append('note', input.note);
    for (const id of input.deliverTo ?? []) form.append('deliver_to', id);
    for (const id of input.watchers ?? []) form.append('watchers', id);
    if (input.presignedBy) form.append('presigned_by', input.presignedBy);
    if (input.split) form.append('mode', 'split');
    // React Native: {uri, name, type} يرفع الملف من مساره المحلي.
    for (const f of input.files) {
      form.append('files', { uri: f.file.uri, name: f.file.name, type: f.file.mime } as unknown as Blob);
      form.append('kinds', f.kind);
      if (input.split) form.append('titles', f.title ?? '');
    }
    return fetch(`${API_BASE}/approvals/file-request/`, { method: 'POST', headers: await authHeaders(), body: form });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, null, 'تعذر الاتصال بالخادم — تأكد من الإنترنت');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as ApprovalRequest | { requests: ApprovalRequest[] };
}

/** «أُعيد إليك الطلب»: إعادة الإرسال بملاحظة، وبملف رئيسي جديد اختياريًا (يبدأ التوقيع من الأول)،
 * وإضافة/حذف مرفقات (مرفق «للتوقيع» جديد يبدأ جولة جديدة، و«للاطلاع» يبقي التوقيعات). */
export function resubmitRequest(
  id: string,
  note: string,
  file?: LocalFile | null,
  extra?: { add?: { file: LocalFile; kind: FileKind }[]; remove?: string[]; noteFiles?: LocalFile[] },
): Promise<ApprovalRequest> {
  return postNoteAndFile(`/approvals/${id}/resubmit/`, note, file, (form) => {
    for (const a of extra?.add ?? []) {
      form.append('files', { uri: a.file.uri, name: a.file.name, type: a.file.mime } as unknown as Blob);
      form.append('kinds', a.kind);
    }
    for (const r of extra?.remove ?? []) form.append('remove', r);
    // ملفات مع الملاحظة (أي طلب، حتى 5): في سجل الطلب تحت «إعادة إرسال».
    for (const f of extra?.noteFiles ?? []) form.append('note_files', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
  });
}

function appendReceipt(files: LocalFile[]) {
  return (form: FormData) => {
    for (const f of files) form.append('file', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
  };
}

/** «تم التنفيذ» (المنفّذ): ملاحظة وإيصال اختياريان — ملف أو أكتر يتجمعوا على الخادم في PDF واحد. */
export function executeRequest(id: string, note: string, files: LocalFile[] = []): Promise<ApprovalRequest> {
  return postNoteAndFile(`/approvals/${id}/execute/`, note, null, appendReceipt(files));
}

/** بعد ملاحظة التدقيق (المنفّذ): رد و/أو إيصال جديد (ملف أو أكتر)، ويعود للمدقق. */
export function resendAudit(id: string, note: string, files: LocalFile[] = []): Promise<ApprovalRequest> {
  return postNoteAndFile(`/approvals/${id}/audit-resend/`, note, null, appendReceipt(files));
}

async function postNoteAndFile(
  path: string,
  note: string,
  file?: LocalFile | null,
  more?: (form: FormData) => void,
): Promise<ApprovalRequest> {
  const send = async () => {
    const form = new FormData();
    form.append('note', note);
    if (file) form.append('file', { uri: file.uri, name: file.name, type: file.mime } as unknown as Blob);
    more?.(form);
    return fetch(`${API_BASE}${path}`, { method: 'POST', headers: await authHeaders(), body: form });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, null, 'تعذر الاتصال بالخادم — تأكد من الإنترنت');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as ApprovalRequest;
}
