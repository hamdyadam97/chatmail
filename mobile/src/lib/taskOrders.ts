/** «إنشاء مهمة»: مدير يكلّف موظفًا بإنشاء مهمة على برنامج المهام بخصوص محادثة أو طلب. */
import { api, API_BASE, ApiError, authHeaders, refreshSession } from './api';
import type { AttachmentMeta } from './types';
import type { LocalFile } from './upload';

export interface TaskOrderUserRef {
  id: string;
  full_name: string;
  username: string;
}

export type TaskOrderStatus = 'open' | 'created' | 'replaced';
export type TaskDecision = 'guidance' | 'warning' | 'deduction' | 'extension';
export type TaskEventKind = 'ordered' | 'late' | 'decision' | 'created' | 'replaced' | 'comment' | 'question';
/** «النقاش» بين صاحب التكليف والمكلَّف فقط. */
export const DISCUSSION_KINDS: TaskEventKind[] = ['comment', 'question'];

export interface TaskOrderEvent {
  id: string;
  kind: TaskEventKind;
  /** null = النظام (انتهى الوقت). */
  actor: TaskOrderUserRef | null;
  decision: TaskDecision | '';
  amount: number | null;
  note: string;
  created_at: string;
  /** ملفات رسالة النقاش — تتنزل للطرفين بس. */
  files?: AttachmentMeta[];
}

/** رسالة النقاش بملفات (multipart، المفتاح files). */
async function commentWithFiles(id: string, text: string, question: boolean, files: LocalFile[]): Promise<TaskOrder> {
  const send = async () => {
    const form = new FormData();
    form.append('text', text);
    form.append('question', question ? 'true' : 'false');
    for (const f of files) form.append('files', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
    return fetch(`${API_BASE}/task-orders/${id}/comment/`, { method: 'POST', headers: await authHeaders(), body: form });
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
  return data as TaskOrder;
}

export interface TaskOrder {
  id: string;
  ordered_by: TaskOrderUserRef;
  /** من ينشئ المهمة. */
  assignee: TaskOrderUserRef;
  /** لمن المهمة؛ null = يحدده من ينشئها. */
  performer: TaskOrderUserRef | null;
  status: TaskOrderStatus;
  created_at: string;
  done_at: string | null;
  is_party: boolean;
  // لصاحب التكليف والمكلَّف فقط:
  title?: string;
  source_id?: string | null;
  approval_id?: string | null;
  /** تكليف على توصية الاجتماع اليومي: المحضر لمن هو عضو فيه. */
  meeting_id?: string | null;
  late?: boolean;
  due_at?: string;
  can_confirm?: boolean;
  can_decide?: boolean;
  can_reassign?: boolean;
  can_comment?: boolean;
  /** استفسار لم يُرد عليه: me = بانتظار ردي، other = بانتظار رد الطرف الآخر. */
  question_waiting?: 'me' | 'other' | null;
  // التفاصيل فقط:
  comments?: number;
  note?: string;
  events?: TaskOrderEvent[];
}

export interface TaskOrderMeta {
  can_order: boolean;
  can_manage: boolean;
  has_any: boolean;
  waiting: number;
}

export const DECISION_LABEL: Record<TaskDecision, string> = {
  guidance: 'توجيه',
  warning: 'تحذير',
  deduction: 'خصم',
  extension: 'مهلة إضافية',
};

export const EVENT_LABEL: Record<TaskEventKind, string> = {
  ordered: 'كُلّف بإنشاء المهمة',
  late: 'انتهى الوقت دون إنشاء المهمة',
  decision: 'قرار صاحب التكليف',
  created: 'تم إنشاء المهمة',
  replaced: 'نُقل التكليف لموظف آخر',
  comment: 'تعليق',
  question: 'استفسار',
};

export function decisionText(e: Pick<TaskOrderEvent, 'decision' | 'amount'>): string {
  if (!e.decision) return '';
  const base = DECISION_LABEL[e.decision];
  if (e.decision === 'deduction' && e.amount) return `${base} ${e.amount === 1 ? 'يوم' : e.amount === 2 ? 'يومين' : `${e.amount} أيام`}`;
  if (e.decision === 'extension' && e.amount) return `${base} ${e.amount} ساعة عمل`;
  return base;
}

export const taskOrdersApi = {
  meta: () => api<TaskOrderMeta>('/task-orders/meta/'),
  list: (status = '') => api<TaskOrder[]>(`/task-orders/${status ? `?status=${status}` : ''}`),
  forConversation: (id: string) => api<TaskOrder[]>(`/task-orders/?conversation=${id}`),
  get: (id: string) => api<TaskOrder>(`/task-orders/${id}/`),
  create: (body: { source_id: string; approval_id?: string; assignee_id: string; performer_id: string | null; note: string }) =>
    api<TaskOrder>('/task-orders/', { method: 'POST', body }),
  created: (id: string) => api<TaskOrder>(`/task-orders/${id}/created/`, { method: 'POST' }),
  decide: (id: string, body: { decision: TaskDecision; amount: number | null; note: string }) =>
    api<TaskOrder>(`/task-orders/${id}/decide/`, { method: 'POST', body }),
  comment: (id: string, text: string, question: boolean, files: LocalFile[] = []) =>
    files.length
      ? commentWithFiles(id, text, question, files)
      : api<TaskOrder>(`/task-orders/${id}/comment/`, { method: 'POST', body: { text, question } }),
  reassign: (id: string, assigneeId: string) =>
    api<TaskOrder>(`/task-orders/${id}/reassign/`, { method: 'POST', body: { assignee_id: assigneeId } }),
};
