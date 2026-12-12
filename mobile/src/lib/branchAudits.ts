/** «طلبات التدقيق» للفروع: يرسلها موظف محدد لفرع واحد (مديره ومحاسبه)، بمهلة وإنذار وقرار المدير التنفيذي. */
import { api, API_BASE, ApiError, authHeaders, refreshSession } from './api';
import type { AttachmentMeta } from './types';
import type { LocalFile } from './upload';

export interface UserRef {
  id: string;
  full_name: string;
  username: string;
}

export type AuditStatus = 'open' | 'answered' | 'closed';
export type AuditDecision = 'notice' | 'attention' | 'warning' | 'deduction' | 'extension';
export type AuditEventKind = 'filed' | 'answered' | 'returned' | 'closed' | 'overdue' | 'decision';

export interface BranchAuditEvent {
  id: string;
  kind: AuditEventKind;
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
  title: string;
  branch: { id: string; name: string; institute: string };
  requested_by: UserRef;
  status: AuditStatus;
  overdue: boolean;
  due_at: string | null;
  warnings: number;
  created_at: string;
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
  can_report: boolean;
  has_any: boolean;
}

export const STATUS_LABEL: Record<AuditStatus, string> = {
  open: 'عند الفرع',
  answered: 'تم الرد',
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

/** الرد بملاحظة وملفات (multipart، المفتاح files). */
async function answerWithFiles(id: string, note: string, files: LocalFile[]): Promise<BranchAudit> {
  const send = async () => {
    const form = new FormData();
    form.append('note', note);
    for (const f of files) form.append('files', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
    return fetch(`${API_BASE}/branch-audits/${id}/answer/`, { method: 'POST', headers: await authHeaders(), body: form });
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
  return data as BranchAudit;
}

export const branchAuditsApi = {
  meta: () => api<BranchAuditMeta>('/branch-audits/meta/'),
  list: (status = '') => api<BranchAudit[]>(`/branch-audits/${status ? `?status=${status}` : ''}`),
  get: (id: string) => api<BranchAudit>(`/branch-audits/${id}/`),
  answer: answerWithFiles,
  close: (id: string, note: string) => api<BranchAudit>(`/branch-audits/${id}/close/`, { method: 'POST', body: { note } }),
  sendBack: (id: string, note: string) => api<BranchAudit>(`/branch-audits/${id}/return/`, { method: 'POST', body: { note } }),
  decide: (id: string, body: { decision: AuditDecision; amount: number | null; note: string }) =>
    api<BranchAudit>(`/branch-audits/${id}/decide/`, { method: 'POST', body }),
};
