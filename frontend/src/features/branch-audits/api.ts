/** `/api/v1/branch-audits/*` — «طلبات التدقيق» للفروع: يرسلها موظف محدد لفرع واحد (مديره ومحاسبه)، بمهلة وإنذار وقرار المدير التنفيذي. */
import { ApiError, apiFetch, rawFetch } from '../../shared/api';
import type { UserRef } from '../approvals/api';
import type { AttachmentMeta } from '../correspondence/api';

export type AuditStatus = 'open' | 'answered' | 'closed';
export type AuditDecision = 'notice' | 'attention' | 'warning' | 'deduction' | 'extension';
export type AuditEventKind = 'filed' | 'answered' | 'returned' | 'closed' | 'overdue' | 'decision';

export interface BranchRef {
  id: string;
  name: string;
  institute: string;
}

export interface BranchAuditEvent {
  id: string;
  kind: AuditEventKind;
  /** null = النظام (انتهت المهلة). */
  actor: UserRef | null;
  decision: AuditDecision | '';
  amount: number | null;
  note: string;
  files: AttachmentMeta[];
  created_at: string;
}

export interface BranchAudit {
  id: string;
  reference_number: string | null;
  correspondence_id: string;
  title: string;
  branch: BranchRef;
  requested_by: UserRef;
  status: AuditStatus;
  overdue: boolean;
  due_at: string | null;
  warnings: number;
  created_at: string;
  answered_at: string | null;
  closed_at: string | null;
  is_mine: boolean;
  // التفاصيل فقط:
  note?: string;
  attachments?: AttachmentMeta[];
  recipients?: UserRef[];
  events?: BranchAuditEvent[];
  can_answer?: boolean;
  can_close?: boolean;
  can_return?: boolean;
  can_decide?: boolean;
}

export interface BranchAuditMeta {
  can_file: boolean;
  is_executive: boolean;
  can_manage: boolean;
  can_report: boolean;
  has_any: boolean;
  hours: number;
  branches: Array<BranchRef & { has_manager: boolean; has_accountant: boolean }>;
}

export interface BranchAuditSettings {
  hours: number;
  filers: UserRef[];
  branches: Array<BranchRef & { accountant: UserRef | null; managers: UserRef[] }>;
}

export interface ReportRow {
  branch: BranchRef;
  sent: number;
  open: number;
  answered: number;
  closed: number;
  warnings: number;
  decisions: Record<AuditDecision, number>;
  deduction_days: number;
}

export const STATUS_LABEL: Record<AuditStatus, string> = {
  open: 'عند الفرع',
  answered: 'تم الرد — بانتظار المراجعة',
  closed: 'مُغلق',
};

export const DECISION_LABEL: Record<AuditDecision, string> = {
  notice: 'تنبيه بالإنهاء',
  attention: 'لفت نظر',
  warning: 'إنذار كتابي',
  deduction: 'خصم',
  extension: 'مهلة إضافية',
};

export const EVENT_LABEL: Record<AuditEventKind, string> = {
  filed: 'أُرسل طلب التدقيق',
  answered: 'رد الفرع',
  returned: 'أُعيد للفرع بملاحظة',
  closed: 'أُغلق الطلب',
  overdue: 'إنذار — انتهت المهلة دون رد',
  decision: 'قرار المدير التنفيذي',
};

export function decisionText(e: Pick<BranchAuditEvent, 'decision' | 'amount'>): string {
  if (!e.decision) return '';
  const base = DECISION_LABEL[e.decision];
  if (e.decision === 'deduction' && e.amount) return `${base} ${e.amount === 1 ? 'يوم' : e.amount === 2 ? 'يومين' : `${e.amount} أيام`}`;
  if (e.decision === 'extension' && e.amount) return `${base} ${e.amount} ساعة`;
  return base;
}

async function postForm(path: string, form: FormData): Promise<BranchAudit> {
  const res = await rawFetch(path, { method: 'POST', headers: { Accept: 'application/json' }, body: form });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as BranchAudit;
}

export const branchAuditsApi = {
  meta: () => apiFetch<BranchAuditMeta>('/branch-audits/meta/'),
  list: (status = '') => apiFetch<BranchAudit[]>(`/branch-audits/${status ? `?status=${status}` : ''}`),
  get: (id: string) => apiFetch<BranchAudit>(`/branch-audits/${id}/`),
  create: (body: { branch_id: string; title: string; note: string; files: File[] }) => {
    const form = new FormData();
    form.append('branch_id', body.branch_id);
    form.append('title', body.title);
    form.append('note', body.note);
    for (const f of body.files) form.append('files', f, f.name);
    return postForm('/branch-audits/', form);
  },
  answer: (id: string, note: string, files: File[]) => {
    const form = new FormData();
    form.append('note', note);
    for (const f of files) form.append('files', f, f.name);
    return postForm(`/branch-audits/${id}/answer/`, form);
  },
  close: (id: string, note: string) =>
    apiFetch<BranchAudit>(`/branch-audits/${id}/close/`, { method: 'POST', body: { note } }),
  sendBack: (id: string, note: string) =>
    apiFetch<BranchAudit>(`/branch-audits/${id}/return/`, { method: 'POST', body: { note } }),
  decide: (id: string, body: { decision: AuditDecision; amount: number | null; note: string }) =>
    apiFetch<BranchAudit>(`/branch-audits/${id}/decide/`, { method: 'POST', body }),
  settings: () => apiFetch<BranchAuditSettings>('/branch-audits/settings/'),
  saveSettings: (body: { hours?: number; filer_ids?: string[]; accountants?: Record<string, string | null> }) =>
    apiFetch<BranchAuditSettings>('/branch-audits/settings/', { method: 'PUT', body }),
  report: (month: string) => apiFetch<{ month: string; rows: ReportRow[] }>(`/branch-audits/report/?month=${month}`),
};
