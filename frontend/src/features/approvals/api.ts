/** `/api/v1/approvals/*` — طلبات الاعتماد وقراراتها الموقّعة والتفويضات والمسارات. */
import { ApiError, apiFetch, rawFetch } from '../../shared/api';
import type { AttachmentMeta } from '../correspondence/api';

export interface UserRef {
  id: string;
  full_name: string;
  username: string;
}

export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'returned' | 'completed' | 'cancelled';
export type Decision = 'approved' | 'rejected' | 'returned';

export interface DecisionRecord {
  decision: Decision;
  slot_user_id: string;
  approver: UserRef;
  delegated: boolean;
  decided_at: string;
  /** طلب بتوقيع: رمز التحقق المطبوع في مربع التوقيع، والصفحة. */
  verify_code: string | null;
  signed_page: number | null;
}

export type VerifyResult =
  | { valid: false }
  | {
      valid: true;
      code: string;
      signer: string;
      on_behalf_of: string | null;
      signed_at: string;
      page: number | null;
      request_type: string | null;
      reference_number: string | null;
      requested_by: string;
      request_status: RequestStatus;
      /** استُبدل ملف الطلب بعد هذا التوقيع (نسخة سابقة). */
      superseded: boolean;
    };

export type EventKind =
  | Decision | 'deferred' | 'resubmitted' | 'resubmitted_file' | 'skipped' | 'carried' | 'reminded' | 'withdrawn' | 'comment'
  | 'executed' | 'not_executed' | 'cancelled' | 'presigned' | 'disputed' | 'audit_passed' | 'audit_flagged' | 'audit_resent' | 'audit_auto_passed' | 'audit_reopened'
  | 'receipt_replaced' | 'receipt_removed' | 'receipt_correction_requested' | 'receipt_correction_approved' | 'receipt_correction_rejected'
  | 'reopen_requested' | 'reopen_approved' | 'reopen_refused';

/** «طلب إعادة فتح» بعد الرفض: '' لا شيء، pending بانتظار التنفيذي، approved أُعيد فتحه (حتى إعادة الإرسال)، refused نهائي. */
export type ReopenState = '' | 'pending' | 'approved' | 'refused';

export type ListBox = 'pending_mine' | 'received' | 'watching' | 'cancelled_mine' | 'requested_by_me' | 'to_execute' | 'executed';

/** «للتدقيق»: بانتظار التدقيق، عليه ملاحظة (عند المنفّذ)، مدقَّق. */
export type AuditStage = 'waiting' | 'flagged' | 'passed';
export type AuditState = '' | 'pending' | 'flagged' | 'passed';

/** «طلبات للتنفيذ»: أين الطلب الآن. */
export type ExecutorStage = 'mine' | 'approvers' | 'waiting' | 'done' | 'closed';

export interface ExecutorSummary {
  total: number;
  counts: Record<ExecutorStage, number>;
  requesters: Array<{ id: string; full_name: string; count: number }>;
}

export interface ExecutorFilters {
  stage: ExecutorStage | '';
  requester: string;
  from: string;
  to: string;
  q: string;
}

/** سجل الطلب: القرارات والتأجيل وإعادة الإرسال، مع الملاحظة إن وُجدت. */
export interface RequestEvent {
  id: string;
  /** تعليق يرد على ملاحظة في السجل (معرّفها). */
  reply_to: string | null;
  kind: EventKind;
  actor: UserRef;
  on_behalf_of: UserRef | null;
  step_order: number;
  round: number;
  note: string;
  /** ملفات التعليق أو الرد (يقرؤها كل من يقرأ الطلب). */
  files?: AttachmentMeta[];
  created_at: string;
}

export interface RequestStep {
  step_order: number;
  step_type: 'all' | 'any';
  status: 'waiting' | 'active' | 'approved' | 'rejected' | 'returned' | 'cancelled' | 'skipped';
  approvers: Array<{ user: UserRef; decision: DecisionRecord | null; deferred_at: string | null }>;
}

export interface ApprovalRequest {
  id: string;
  correspondence: { id: string; reference_number: string | null };
  status: RequestStatus;
  current_step_order: number;
  requested_by: UserRef;
  content_hash: string;
  workflow_id: string | null;
  created_at: string;
  decided_at: string | null;
  completed_at: string | null;
  steps: RequestStep[];
  my_slot: { slot_user_id: string; delegated: boolean } | null;
  /** المدير التنفيذي قبل وصول دوره: رقم خطوته — يستطيع الاعتماد أو الرفض مباشرة (تُتخطى الخطوات السابقة). */
  my_early_step: number | null;
  /** آخر «تذكير بالتوقيع» أرسله المدير التنفيذي (له وحده). */
  reminded_at?: string | null;
  /** طلب بتوقيع (صرف، إجازة…): الاعتماد يختم توقيع المعتمد على الملف. */
  signable: boolean;
  workflow_name: string | null;
  title: string | null;
  source_file: FileRef | null;
  signed_file: FileRef | null;
  signature_count: number;
  /** صفحات الملف، وعدد التوقيعات على كل صفحة ({"2": 1}). */
  page_count: number | null;
  page_signatures: Record<string, number>;
  /** أماكن التوقيعات المختومة (نقاط PDF من أعلى يسار الصفحة)، ومقاس مربع التوقيع. */
  signature_boxes: Array<{ page: number; x: number; y: number; w: number; h: number }>;
  signature_box: { w: number; h: number } | null;
  /** «طلب واحد بمرفقاته»: باقي الملفات — «للتوقيع» (يوقّعها كل معتمد) أو «للاطلاع فقط». */
  files?: RequestFile[];
  /** الجولة: تزيد حين يُعاد إرسال الطلب بملف جديد (يوقّع الجميع من جديد). */
  round: number;
  events: RequestEvent[];
  /** مقدّم الطلب وطلبه معاد للمراجعة: «تعديل وإعادة إرسال». */
  can_resubmit: boolean;
  /** «طلب إعادة فتح» للطلب المرفوض: مقدّمه يطلب خلال 30 يومًا، والمدير التنفيذي يقرر. */
  reopen_state?: ReopenState;
  reopen_requested_at?: string | null;
  reopen_deadline?: string | null;
  can_request_reopen?: boolean;
  can_decide_reopen?: boolean;
  /** «سحب اعتمادي»: approved, and nobody else has approved since. */
  can_withdraw?: boolean;
  /** «يُرسل بعد الاعتماد إلى»: يصلهم الخطاب المعتمد من آخر معتمد، ومقدّمه نسخة. */
  deliver_to?: UserRef[];
  deliver_cc?: UserRef[];
  /** «نسخة للعلم»: يتابعون الطلب من تقديمه ولا يقررون. */
  watchers?: UserRef[];
  delivered_correspondence?: { id: string; reference_number: string | null } | null;
  /** المنفّذ بعد الاعتماد (من نوع الطلب): approved = بانتظار التنفيذ، completed = منفَّذ. */
  executor?: UserRef | null;
  /** أنا المنفّذ والطلب معتمد: «تم التنفيذ» / «تعذّر التنفيذ». */
  can_execute?: boolean;
  /** «إلغاء الطلب»: قبل الاعتماد لمقدّمه، وبعده (قبل التنفيذ) لمقدّمه أو منفّذه أو المدير التنفيذي بالسبب. */
  can_cancel?: boolean;
  execution_blocked_at?: string | null;
  /** إيصال التنفيذ (اختياري). */
  execution_file?: FileRef | null;
  /** رُفع «موقّعًا مسبقًا» خارج النظام — موقّع من هذا الشخص بحسب مقدّم الطلب. */
  presigned_by?: UserRef | null;
  /** الموقّع المذكور أفاد «لم أوقّعه». */
  presigned_disputed_at?: string | null;
  /** أنا الموقّع المذكور: «لم أوقّعه». */
  can_dispute?: boolean;
  /** التدقيق بعد التنفيذ: المدقق (من نوع الطلب)، والحالة، ومتى قال «سليم». */
  auditor?: UserRef | null;
  audit_state?: AuditState;
  audited_at?: string | null;
  /** «مهلة التدقيق»: حتى متى يستطيع المدقق التدقيق؛ و«تدقيق تلقائي» حين انتهت. */
  audit_due_at?: string | null;
  audit_auto?: boolean;
  /** أنا المدقق والطلب بانتظار التدقيق: «سليم» / «ملاحظة تدقيق». */
  can_audit?: boolean;
  /** أنا المنفّذ وعلى الطلب ملاحظة تدقيق: «أُعيد للتدقيق». */
  can_resend_audit?: boolean;
  /** مدير مركزي (تنفيذي/نظام) والطلب أُغلق «تدقيق تلقائي»: إعادته «لم يدقق» لفرصة جديدة. */
  can_reopen_audit?: boolean;
  /** رفعت الإيصال ولم يطّلع عليه غيري ولم يكتب المدقق بعده: حذف/استبدال مباشر. */
  can_edit_receipt?: boolean;
  /** سبب قفل تعديل الإيصال: viewed | auditor_message (فارغ = التعديل مُتاح). */
  receipt_lock_reason?: string;
  /** رفعت الإيصال وقُفل: يمكنني إرسال طلب تصحيح (سبب + إيصال جديد). */
  can_request_receipt_correction?: boolean;
  /** طلب التصحيح المعلّق لهذا الطلب (إن وُجد). */
  pending_receipt_correction?: ReceiptCorrectionInfo | null;
  /** سجل نسخ الإيصالات بمن رفع كل نسخة ومن شاهدها (صفحة الطلب فقط). */
  execution_receipts?: ExecutionReceiptInfo[];
  /** طلبات تصحيح الإيصال وقراراتها (صفحة الطلب فقط). */
  receipt_corrections?: ReceiptCorrectionInfo[];
}

export interface ReceiptViewInfo {
  viewer: UserRef;
  first_viewed_at: string;
  last_viewed_at: string;
  views_count: number;
}

export interface ExecutionReceiptInfo {
  id: string;
  file: FileRef;
  uploaded_by: UserRef;
  created_at: string;
  superseded_at: string | null;
  end_reason: '' | 'removed' | 'replaced' | 'corrected' | 'audit_resend';
  end_reason_label: string;
  ended_by: UserRef | null;
  is_current: boolean;
  views: ReceiptViewInfo[];
}

export interface ReceiptCorrectionInfo {
  id: string;
  old_file: FileRef;
  new_file: FileRef;
  requested_by: UserRef;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  decided_by: UserRef | null;
  decided_at: string | null;
  decision_note: string;
  can_decide: boolean;
}

export type FileKind = 'sign' | 'view';

export interface RequestFile {
  id: string;
  kind: FileKind;
  source_file: FileRef;
  signed_file: FileRef | null;
  signature_count: number;
  page_count: number;
  page_signatures: Record<string, number>;
  signature_boxes: Array<{ page: number; x: number; y: number; w: number; h: number }>;
}

/** توقيعي على ملف «للتوقيع» إضافي: الصفحة والمكان (اختياري). */
export interface FilePlacement {
  id: string;
  page: number;
  x?: number;
  y?: number;
}

async function formResult<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

export interface FileRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/** محدِّد المعتمد في نوع الطلب: دور + نطاق نسبةً لمقدّم الطلب. */
export type SelectorScope = 'central' | 'sender_branch' | 'sender_institute';

export interface Delegation {
  id: string;
  delegator: UserRef;
  delegate: UserRef;
  starts_at: string;
  ends_at: string;
  revoked_at: string | null;
}

export type FilerRole = 'branch_manager' | 'regional_manager';

export interface WorkflowTemplate {
  id: string;
  name: string;
  version: number;
  signable?: boolean;
  /** false = «مخفي» (أنواع الطلبات فقط). */
  is_active?: boolean;
  /** «بعد الاعتماد يُنفّذه». */
  executor?: UserRef | null;
  /** «يقبل طلبات موقّعة مسبقًا»: تذهب للمنفّذ مباشرة. */
  allow_presigned?: boolean;
  /** «بعد التنفيذ يدققه». */
  auditor?: UserRef | null;
  /** «مهلة التدقيق» بالساعات؛ بعدها يُغلق «تدقيق تلقائي». */
  audit_hours?: number | null;
  /** «من يقدّمه»: [] كل الموظفين. */
  filer_roles?: FilerRole[];
  /** في «طلب جديد»: من يمكن ذكره موقّعًا (معتمدو النوع لي). */
  presigned_signers?: UserRef[];
  /** في «طلب جديد»: مسار الاعتماد لي بالأسماء، ومن يصله للعلم تلقائيًا. */
  chain?: Array<{ step_order: number; type: 'all' | 'any'; people: UserRef[] }>;
  chain_error?: string | null;
  observers?: UserRef[];
  steps: Array<{ step_order: number; type: 'all' | 'any'; approver_selectors: Array<Record<string, string>> }>;
}

export interface StepSpec {
  type: 'all' | 'any';
  approver_ids: string[];
}

export const approvalsApi = {
  list: (box: ListBox) => apiFetch<ApprovalRequest[]>(`/approvals/?box=${box}`),
  /** «طلبات للتنفيذ» بالفلاتر (الخادم يطبقها؛ أحدث 200). */
  executorList: (f: ExecutorFilters) => {
    const qs = new URLSearchParams({ box: 'executor' });
    for (const [k, v] of Object.entries(f)) if (v) qs.set(k, v);
    return apiFetch<{ count: number; results: ApprovalRequest[]; truncated: boolean }>(`/approvals/?${qs.toString()}`);
  },
  executorSummary: () => apiFetch<ExecutorSummary>('/approvals/executor-summary/'),
  /** «تم التنفيذ» لعدة طلبات معتمدة مرة واحدة (بلا إيصال). */
  executeBulk: (ids: string[], note: string) =>
    apiFetch<{ done: string[]; failed: string[] }>('/approvals/execute-bulk/', { method: 'POST', body: { ids, note } }),
  /** «تم التنفيذ» بملاحظة وإيصال اختياريين (المنفّذ فقط) — ملف أو أكتر يتجمعوا في PDF واحد. */
  execute: (id: string, body: { note: string; files?: File[] }) => {
    const form = new FormData();
    form.append('note', body.note);
    for (const f of body.files ?? []) form.append('file', f, f.name);
    return rawFetch(`/approvals/${id}/execute/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form }).then(
      async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, data);
        return data as ApprovalRequest;
      },
    );
  },
  /** «تعذّر التنفيذ» بالسبب — يبقى الطلب معتمدًا بانتظار التنفيذ. */
  /** «للتدقيق»: ما وصلني لأدققه، بالمرحلة. */
  auditList: (stage: AuditStage | '') => apiFetch<ApprovalRequest[]>(`/approvals/?box=auditor${stage ? `&stage=${stage}` : ''}`),
  auditSummary: () =>
    apiFetch<{ is_auditor: boolean; total: number; counts: Record<AuditStage, number> }>('/approvals/audit-summary/'),
  /** المدقق: «سليم» أو «ملاحظة تدقيق» (بملاحظة إلزامية) فيعود للمنفّذ. */
  audit: (id: string, result: 'passed' | 'flagged', note: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/audit/`, { method: 'POST', body: { result, note } }),
  /** المنفّذ بعد ملاحظة التدقيق: رد و/أو إيصال جديد، ويعود للمدقق. */
  resendAudit: (id: string, body: { note: string; files?: File[] }) => {
    const form = new FormData();
    form.append('note', body.note);
    for (const f of body.files ?? []) form.append('file', f, f.name);
    return rawFetch(`/approvals/${id}/audit-resend/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form }).then(
      async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, data);
        return data as ApprovalRequest;
      },
    );
  },
  notExecuted: (id: string, note: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/not-executed/`, { method: 'POST', body: { note } }),
  /** رافع الإيصال قبل الاطلاع: استبداله بملف جديد. */
  replaceReceipt: (id: string, files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append('file', f, f.name);
    return rawFetch(`/approvals/${id}/execution-receipt/replace/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form }).then(
      async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, data);
        return data as ApprovalRequest;
      },
    );
  },
  /** رافع الإيصال قبل الاطلاع: حذفه (يُحفظ في السجل دون فقدانه). */
  deleteReceipt: (id: string) => apiFetch<ApprovalRequest>(`/approvals/${id}/execution-receipt/delete/`, { method: 'POST' }),
  /** رافع الإيصال المقفل: طلب تصحيح (سبب + الإيصال الجديد). */
  requestReceiptCorrection: (id: string, body: { reason: string; files: File[] }) => {
    const form = new FormData();
    form.append('reason', body.reason);
    for (const f of body.files) form.append('file', f, f.name);
    return rawFetch(`/approvals/${id}/receipt-corrections/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form }).then(
      async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, data);
        return data as ApprovalRequest;
      },
    );
  },
  /** المدقق أو المدير التنفيذي: اعتماد/رفض طلب التصحيح (أول قرار يحسم). */
  decideReceiptCorrection: (id: string, correctionId: string, decision: 'approve' | 'reject', note: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/receipt-corrections/${correctionId}/${decision}/`, {
      method: 'POST',
      body: { note },
    }),
  /** مدير مركزي: «تدقيق تلقائي» يعود «لم يدقق» بمهلة جديدة كاملة للمدقق. */
  reopenAudit: (id: string) => apiFetch<ApprovalRequest>(`/approvals/${id}/audit-reopen/`, { method: 'POST' }),
  /** مقدّم الطلب المرفوض: يطلب من المدير التنفيذي إعادة فتحه، بالسبب. */
  requestReopen: (id: string, reason: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/reopen/`, { method: 'POST', body: { reason } }),
  /** المدير التنفيذي: موافقة على إعادة الفتح أو رفضها. */
  decideReopen: (id: string, approve: boolean, note: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/reopen/decide/`, { method: 'POST', body: { approve, note } }),
  forCorrespondence: (correspondenceId: string) =>
    apiFetch<ApprovalRequest[]>(`/approvals/?box=correspondence&correspondence_id=${correspondenceId}`),
  get: (id: string) => apiFetch<ApprovalRequest>(`/approvals/${id}/`),
  create: (body: { correspondence_id: string; steps?: StepSpec[]; workflow_id?: string }) =>
    apiFetch<ApprovalRequest>('/approvals/', { method: 'POST', body }),
  decide: (
    id: string,
    decision: Decision,
    note: string,
    sign?: { password: string; page: number; x?: number; y?: number; files?: FilePlacement[] },
  ) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/decide/`, { method: 'POST', body: { decision, note, ...(sign ?? {}) } }),
  /** تأجيل: يبقى الطلب عندي وأقرر لاحقًا، ويُبلَّغ مقدّمه. */
  defer: (id: string, note: string) => apiFetch<ApprovalRequest>(`/approvals/${id}/defer/`, { method: 'POST', body: { note } }),
  /** تعديل وإعادة إرسال طلب معاد: ملف رئيسي جديد، أو إضافة/حذف مرفقات.
   * ملف «للتوقيع» جديد يبدأ جولة جديدة؛ تغييرات «للاطلاع» تبقي التوقيعات.
   * noteFiles: ملفات مع الملاحظة (أي طلب، حتى 5) — في سجل الطلب تحت «إعادة إرسال». */
  resubmit: (
    id: string,
    body: { note: string; file?: File | null; add?: Array<{ file: File; kind: FileKind }>; remove?: string[]; noteFiles?: File[] },
  ) => {
    const form = new FormData();
    form.append('note', body.note);
    if (body.file) form.append('file', body.file, body.file.name);
    for (const a of body.add ?? []) {
      form.append('files', a.file, a.file.name);
      form.append('kinds', a.kind);
    }
    for (const r of body.remove ?? []) form.append('remove', r);
    for (const f of body.noteFiles ?? []) form.append('note_files', f, f.name);
    return rawFetch(`/approvals/${id}/resubmit/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form }).then(
      async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, data);
        return data as ApprovalRequest;
      },
    );
  },
  removeApprover: (id: string, approverId: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/remove-approver/`, { method: 'POST', body: { approver_id: approverId } }),
  cancel: (id: string, note = '') => apiFetch<ApprovalRequest>(`/approvals/${id}/cancel/`, { method: 'POST', body: { note } }),
  complete: (id: string) => apiFetch<ApprovalRequest>(`/approvals/${id}/complete/`, { method: 'POST' }),
  delegations: () => apiFetch<{ given: Delegation[]; received: Delegation[] }>('/approvals/delegations/'),
  createDelegation: (body: { delegate_id: string; starts_at: string; ends_at: string }) =>
    apiFetch<Delegation>('/approvals/delegations/', { method: 'POST', body }),
  revokeDelegation: (id: string) =>
    apiFetch<Delegation>(`/approvals/delegations/${id}/revoke/`, { method: 'POST' }),
  workflows: () => apiFetch<WorkflowTemplate[]>('/approvals/workflows/'),
  /** أنواع الطلبات بتوقيع (للمسؤول): إنشاء وإيقاف. */
  signableTypes: () => apiFetch<WorkflowTemplate[]>('/approvals/workflows/?signable=1&all=1'),
  createType: (body: {
    name: string;
    signable: true;
    steps: Array<{ type: 'all' | 'any'; approver_selectors: Array<{ role: string; scope: SelectorScope } | { user: string }> }>;
    executor_id?: string | null;
    allow_presigned?: boolean;
    auditor_id?: string | null;
    audit_hours?: number | null;
    filer_roles?: FilerRole[];
  }) => apiFetch<WorkflowTemplate>('/approvals/workflows/', { method: 'POST', body }),
  /** «لم أوقّعه»: الموقّع المذكور لطلب رُفع موقّعًا مسبقًا. */
  dispute: (id: string, note: string) =>
    apiFetch<ApprovalRequest>(`/approvals/${id}/dispute/`, { method: 'POST', body: { note } }),
  withdraw: (id: string) => apiFetch<ApprovalRequest>(`/approvals/${id}/withdraw/`, { method: 'POST', body: {} }),
  /** تعليق على الطلب، أو رد على ملاحظة في سجله — ومعه حتى 5 ملفات (الملف وحده تعليق). */
  comment: async (id: string, text: string, replyTo?: string | null, files: File[] = []): Promise<ApprovalRequest> => {
    if (!files.length) {
      return apiFetch<ApprovalRequest>(`/approvals/${id}/comment/`, { method: 'POST', body: { text, reply_to: replyTo ?? null } });
    }
    const form = new FormData();
    form.append('text', text);
    if (replyTo) form.append('reply_to', replyTo);
    for (const f of files) form.append('files', f, f.name);
    const res = await rawFetch(`/approvals/${id}/comment/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data);
    return data as ApprovalRequest;
  },
  remind: (id: string) => apiFetch<ApprovalRequest & { reminded: number }>(`/approvals/${id}/remind/`, { method: 'POST' }),
  /** «إخفاء» / «إظهار»: المخفي لا يظهر في «طلب جديد»، وطلباته القائمة تكمل. */
  setTypeVisible: (id: string, visible: boolean) =>
    apiFetch<WorkflowTemplate>(`/approvals/workflows/${id}/`, { method: 'PATCH', body: { is_active: visible } }),
  /** تعديل الاسم والخطوات: الطلبات المقدّمة تبقى بخطواتها، والجديدة تأخذ المعدَّلة. */
  updateType: (
    id: string,
    body: {
      name: string;
      steps: Array<{ type: 'all' | 'any'; approver_selectors: Array<{ role: string; scope: SelectorScope } | { user: string }> }>;
      executor_id?: string | null;
      allow_presigned?: boolean;
      auditor_id?: string | null;
      audit_hours?: number | null;
      filer_roles?: FilerRole[];
    },
  ) => apiFetch<WorkflowTemplate>(`/approvals/workflows/${id}/`, { method: 'PATCH', body }),
  /** الأنواع التي يستطيع المستخدم تقديمها من «طلب جديد». */
  requestTypes: () => apiFetch<WorkflowTemplate[]>('/approvals/request-types/'),
  /** «مطّلعون على كل الطلبات» (مثل المدير التنفيذي): يضيفهم كل طلب نسخة للعلم. */
  observers: () => apiFetch<{ items: UserRef[]; can_edit: boolean }>('/approvals/observers/'),
  setObservers: (ids: string[]) =>
    apiFetch<{ items: UserRef[]; can_edit: boolean }>('/approvals/observers/', { method: 'PUT', body: { ids } }),
  fileRequest: (body: {
    workflow_id: string;
    title: string;
    note: string;
    /** ملف واحد أو أكثر؛ لكل ملف «للتوقيع» أو «للاطلاع». */
    files: Array<{ file: File; kind: FileKind; title?: string }>;
    /** «كل ملف طلب منفصل»: طلب لكل ملف (لكل منه عنوانه). */
    split?: boolean;
    deliver_to?: string[];
    deliver_cc?: string[];
    watchers?: string[];
    /** موقّع مسبقًا من هذا المعتمد: يذهب للمنفّذ مباشرة. */
    presigned_by?: string | null;
  }) => {
    const form = new FormData();
    form.append('workflow_id', body.workflow_id);
    form.append('title', body.title);
    form.append('note', body.note);
    for (const id of body.deliver_to ?? []) form.append('deliver_to', id);
    for (const id of body.deliver_cc ?? []) form.append('deliver_cc', id);
    for (const id of body.watchers ?? []) form.append('watchers', id);
    if (body.presigned_by) form.append('presigned_by', body.presigned_by);
    if (body.split) form.append('mode', 'split');
    for (const f of body.files) {
      form.append('files', f.file, f.file.name);
      form.append('kinds', f.kind);
      if (body.split) form.append('titles', f.title ?? '');
    }
    return rawFetch('/approvals/file-request/', { method: 'POST', headers: { Accept: 'application/json' }, body: form }).then(
      (res) => formResult<ApprovalRequest | { requests: ApprovalRequest[] }>(res),
    );
  },
  /** توقيعي المحفوظ (PNG base64). */
  signature: () => apiFetch<{ has_signature: boolean; image: string | null }>('/approvals/signature/'),
  saveSignature: (dataUrl: string) =>
    apiFetch<{ has_signature: boolean; image: string | null }>('/approvals/signature/', { method: 'PUT', body: { image: dataUrl } }),
  verify: (code: string) => apiFetch<VerifyResult>(`/approvals/verify/?code=${encodeURIComponent(code.trim())}`),
  deleteSignature: () => apiFetch<null>('/approvals/signature/', { method: 'DELETE' }),
};

export const ROLE_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'branch_manager', label: 'مدير الفرع' },
  { code: 'regional_manager', label: 'المدير الإقليمي' },
  { code: 'executive', label: 'المدير التنفيذي' },
  { code: 'sys_admin', label: 'مدير النظام' },
];

/** النطاق الوحيد الذي يجد أحدًا لكل دور (الخادم يرفض غيره). */
export const ROLE_SCOPE: Record<string, SelectorScope> = {
  branch_manager: 'sender_branch',
  regional_manager: 'sender_branch',
  executive: 'central',
  sys_admin: 'central',
};

export const SCOPE_OPTIONS: Array<{ code: SelectorScope; label: string }> = [
  { code: 'sender_branch', label: 'في فرع مقدّم الطلب' },
  { code: 'sender_institute', label: 'في معهد مقدّم الطلب' },
  { code: 'central', label: 'على مستوى النظام كله' },
];

export const STATUS_LABELS: Record<RequestStatus, string> = {
  pending: 'قيد الاعتماد',
  approved: 'معتمد',
  rejected: 'مرفوض',
  returned: 'معاد للمراجعة',
  completed: 'مكتمل',
  cancelled: 'ملغى',
};

export const DECISION_LABELS: Record<Decision, string> = {
  approved: 'اعتماد',
  rejected: 'رفض',
  returned: 'إعادة للمراجعة',
};

export const EVENT_LABELS: Record<EventKind, string> = {
  approved: 'اعتمد',
  rejected: 'رفض',
  returned: 'أعاده للمراجعة',
  deferred: 'أجّل البتّ',
  resubmitted: 'أعاد إرساله',
  resubmitted_file: 'أعاد إرساله بملف جديد',
  skipped: 'تخطّى هذه الخطوة وقرر مباشرة',
  carried: 'اعتمد هذه الخطوة أيضًا (باعتماده السابق، بلا توقيع ثانٍ)',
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
  audit_reopened: 'أُعيد فتح التدقيق — فرصة جديدة للمدقق',
  receipt_replaced: 'استبدل إيصال التنفيذ',
  receipt_removed: 'حذف إيصال التنفيذ',
  receipt_correction_requested: 'طلب تصحيح إيصال التنفيذ',
  receipt_correction_approved: 'اعتمد تصحيح إيصال التنفيذ',
  receipt_correction_rejected: 'رفض تصحيح إيصال التنفيذ',
  reopen_requested: 'طلب إعادة فتح الطلب المرفوض',
  reopen_approved: 'وافق على إعادة فتح الطلب — يبدأ من أول خطوة بعد إعادة الإرسال',
  reopen_refused: 'رفض إعادة فتح الطلب',
};
