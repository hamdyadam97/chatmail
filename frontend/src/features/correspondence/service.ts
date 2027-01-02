/**
 * تنسيق المراسلات على العميل: رفع المرفقات ثم نداء واحد للإرسال أو الحفظ
 * كمسودة (المسودات على الخادم فتظهر من أي جهاز).
 */
import {
  correspondenceApi,
  type AttachmentMeta,
  type Classification,
  type CorrespondenceDetail,
  type Priority,
} from './api';
import type { Mark } from '../../shared/lib/richtext';
import { retryTransient } from '../../shared/api';

export interface ComposeInput {
  to: string[];
  cc: string[];
  priority: Priority;
  classification: Classification;
  dueDate: string | null;
  subject: string;
  body: string;
  marks: Mark[];
  /** مرفقات مرفوعة سابقًا (مسودة محفوظة). */
  attachments: AttachmentMeta[];
  /** ملفات جديدة تُرفع الآن. */
  files: File[];
}

export async function uploadAll(files: File[]): Promise<AttachmentMeta[]> {
  const out: AttachmentMeta[] = [];
  // إعادة الخادم تشغيله لحظة الإرسال (نشر تحديث) ما توقعش الرسالة: كل خطوة تتعاد لوحدها.
  for (const file of files) out.push(await retryTransient(() => correspondenceApi.upload(file)));
  return out;
}

async function bodyOf(input: ComposeInput) {
  const uploaded = await uploadAll(input.files);
  return {
    to_user_ids: input.to,
    cc_user_ids: input.cc,
    priority: input.priority,
    classification: input.classification,
    due_date: input.dueDate,
    subject: input.subject,
    body: input.body,
    marks: input.marks,
    attachment_ids: [...input.attachments, ...uploaded].map((a) => a.id),
  };
}

/** إرسال جديد، أو إحالة (forwardOfId)، أو حفظ مسودة (send=false). */
export async function sendCorrespondence(
  input: ComposeInput,
  { forwardOfId, send = true, clientRef = crypto.randomUUID() }: { forwardOfId?: string; send?: boolean; clientRef?: string } = {},
): Promise<CorrespondenceDetail> {
  const body = { ...(await bodyOf(input)), client_ref: clientRef, send };
  return retryTransient(() => (forwardOfId ? correspondenceApi.forward(forwardOfId, body) : correspondenceApi.compose(body)));
}

/** تحديث مسودة محفوظة، ثم إرسالها إن طُلب. */
export async function saveDraft(id: string, input: ComposeInput, send = false): Promise<CorrespondenceDetail> {
  const body = await bodyOf(input);
  const saved = await retryTransient(() => correspondenceApi.updateDraft(id, body));
  return send ? retryTransient(() => correspondenceApi.sendDraft(id)) : saved;
}

export interface ReplyInput {
  subject: string;
  body: string;
  marks: Mark[];
  priority: Priority;
  dueDate: string | null;
  files: File[];
  /** مرفقات اترفعت قبل كده (مع حفظ مسودة الرد). */
  attachments?: AttachmentMeta[];
  /** المستلمون بعد تعديل المستخدم (يحددهم الخادم إن غابت). */
  to?: string[];
  cc?: string[];
  /** من مستلمي الرد: يرى الرسائل السابقة أيضًا. */
  history?: string[];
}

export async function replyToCorrespondence(parent: CorrespondenceDetail, input: ReplyInput): Promise<CorrespondenceDetail> {
  const uploaded = await uploadAll(input.files);
  const body = {
    client_ref: crypto.randomUUID(), // نفس المعرّف في الإعادة: الرد ما يتكررش
    priority: input.priority,
    due_date: input.dueDate,
    subject: input.subject,
    body: input.body,
    marks: input.marks,
    attachment_ids: [...(input.attachments ?? []), ...uploaded].map((a) => a.id),
    ...(input.to ? { to_user_ids: input.to, cc_user_ids: input.cc ?? [] } : {}),
    ...(input.history?.length ? { history_user_ids: input.history } : {}),
  };
  return retryTransient(() => correspondenceApi.reply(parent.id, body));
}
