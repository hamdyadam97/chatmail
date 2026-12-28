/** `/api/v1/task-orders/*` — «إنشاء مهمة»: مدير يكلّف موظفًا بإنشاء مهمة على برنامج المهام بخصوص محادثة أو طلب. */
import { ApiError, apiFetch, rawFetch } from '../../shared/api';
import type { UserRef } from '../approvals/api';
import type { AttachmentMeta } from '../correspondence/api';

export type TaskOrderStatus = 'open' | 'created' | 'replaced';
export type TaskDecision = 'guidance' | 'warning' | 'deduction' | 'extension';
export type TaskEventKind = 'ordered' | 'late' | 'decision' | 'created' | 'replaced' | 'comment' | 'question';
/** «النقاش» بين صاحب التكليف والمكلَّف فقط. */
export const DISCUSSION_KINDS: TaskEventKind[] = ['comment', 'question'];

export interface TaskOrderEvent {
  id: string;
  kind: TaskEventKind;
  /** null = النظام (انتهى الوقت). */
  actor: UserRef | null;
  decision: TaskDecision | '';
  amount: number | null;
  note: string;
  created_at: string;
  /** ملفات رسالة النقاش — تتنزل للطرفين بس. */
  files?: AttachmentMeta[];
}

export interface TaskOrder {
  id: string;
  ordered_by: UserRef;
  /** من ينشئ المهمة. */
  assignee: UserRef;
  /** لمن المهمة؛ null = يحدده من ينشئها. */
  performer: UserRef | null;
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

export interface TaskOrderSettings {
  remind_hours: number;
  escalate_hours: number;
  work_start: number;
  work_end: number;
  /** 0 = الاثنين … 6 = الأحد. */
  off_days: number[];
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

const post = <T>(path: string, body?: unknown) => apiFetch<T>(`/task-orders/${path}`, { method: 'POST', body });

export const taskOrdersApi = {
  meta: () => apiFetch<TaskOrderMeta>('/task-orders/meta/'),
  list: (status = '') => apiFetch<TaskOrder[]>(`/task-orders/${status ? `?status=${status}` : ''}`),
  forConversation: (id: string) => apiFetch<TaskOrder[]>(`/task-orders/?conversation=${id}`),
  get: (id: string) => apiFetch<TaskOrder>(`/task-orders/${id}/`),
  create: (body: { source_id: string; approval_id?: string; assignee_id: string; performer_id: string | null; note: string }) =>
    post<TaskOrder>('', body),
  created: (id: string) => post<TaskOrder>(`${id}/created/`),
  decide: (id: string, body: { decision: TaskDecision; amount: number | null; note: string }) => post<TaskOrder>(`${id}/decide/`, body),
  comment: async (id: string, text: string, question: boolean, files: File[] = []): Promise<TaskOrder> => {
    if (!files.length) return post<TaskOrder>(`${id}/comment/`, { text, question });
    const form = new FormData();
    form.append('text', text);
    form.append('question', question ? 'true' : 'false');
    for (const f of files) form.append('files', f, f.name);
    const res = await rawFetch(`/task-orders/${id}/comment/`, { method: 'POST', headers: { Accept: 'application/json' }, body: form });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data);
    return data as TaskOrder;
  },
  reassign: (id: string, assigneeId: string) => post<TaskOrder>(`${id}/reassign/`, { assignee_id: assigneeId }),
  settings: () => apiFetch<TaskOrderSettings>('/task-orders/settings/'),
  saveSettings: (body: TaskOrderSettings) => apiFetch<TaskOrderSettings>('/task-orders/settings/', { method: 'PUT', body }),
};
