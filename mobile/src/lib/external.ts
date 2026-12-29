/** البريد الخارجي (الإنترنت) — نفس عقد الموقع `/external-mail/*`. */

import { API_BASE, ApiError, api, authHeaders, refreshSession } from './api';
import type { AttachmentMeta, Page } from './types';
import type { LocalFile } from './upload';

export interface MailboxInfo {
  address: string | null;
  sending_enabled: boolean;
  sending_configured: boolean;
  receiving_configured: boolean;
  unread: number;
}

export interface Address {
  name: string;
  address: string;
}

export interface ExternalSummary {
  id: string;
  subject: string;
  preview: string;
  from_name: string;
  direction: 'in' | 'out';
  from: string;
  recipients: string[];
  auth: 'pass' | 'fail' | 'none';
  attachment_count: number;
  thread_id?: string;
  thread_count?: number;
  thread_unread?: number;
  created_at: string;
  read_at: string | null;
}

export interface ExternalContent {
  direction: 'in' | 'out';
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  body: string;
  auth: 'pass' | 'fail' | 'none';
  attachments: AttachmentMeta[];
  removed_infected: string[];
}

export interface ExternalDetail extends ExternalSummary {
  content: ExternalContent | null;
  thread?: ExternalSummary[];
}

export interface ExternalContact {
  address: string;
  name: string;
}

export const externalApi = {
  me: () => api<MailboxInfo>('/external-mail/me/'),
  /** صف لكل محادثة (أحدث رسالة + عدد رسائلها وغير المقروء). */
  list: (page = 1, q = '') =>
    api<Page<ExternalSummary>>(`/external-mail/messages/?threads=1&page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  get: (id: string) => api<ExternalDetail>(`/external-mail/messages/${id}/`),
  read: (id: string) => api(`/external-mail/messages/${id}/read/`, { method: 'POST' }),
  contacts: () => api<ExternalContact[]>('/external-mail/contacts/'),
  /** multipart: الملفات من مسارها المحلي (مش base64 جوه JSON — حد JSON على الخادم 4 م.ب). */
  send: (body: {
    to: string[];
    cc: string[];
    subject: string;
    body: string;
    files: LocalFile[];
    reply_to_id: string | null;
    names?: Record<string, string>;
  }) => sendMultipart(body),
};

/** المرفقات الحقيقية (بلا نسخة .eml الأصلية المحفوظة للأرشفة). */
export function realAttachments(c: ExternalContent): AttachmentMeta[] {
  return c.attachments.filter((a) => a.name !== 'original.eml' || a.mime !== 'message/rfc822');
}

export function addressLine(a: Address): string {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

const EMAIL_RE = /^[^@\s<>"']{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

/** «a@b.com, الاسم <c@d.com>» ← عناوين صالحة + ما لم يُفهم. */
export function parseAddresses(text: string): { ok: Address[]; bad: string[] } {
  const ok: Address[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[,;،\n]+/)) {
    const t = raw.trim();
    if (!t) continue;
    const m = t.match(/^(.*?)\s*<\s*([^<>\s]+)\s*>$/);
    const address = (m ? m[2] : t).trim();
    if (EMAIL_RE.test(address)) ok.push({ address, name: m ? m[1].replace(/^["']|["']$/g, '').trim() : '' });
    else bad.push(t);
  }
  return { ok, bad };
}

/** ملف من الهاتف ← {name, mime, data(base64)} لإرساله في JSON. */
/** حد مرفقات البريد الخارجي في الرسالة (EXTERNAL_MAIL_MAX_SEND_BYTES على الخادم). */
export const EXTERNAL_MAX_BYTES = 10 * 1024 * 1024;

async function sendMultipart({ files, ...payload }: { files: LocalFile[] } & Record<string, unknown>): Promise<ExternalSummary> {
  const send = async () => {
    const form = new FormData();
    form.append('payload', JSON.stringify(payload));
    // React Native: {uri, name, type} يرفع الملف من مساره المحلي.
    for (const f of files) form.append('files', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
    return fetch(`${API_BASE}/external-mail/send/`, { method: 'POST', headers: await authHeaders(), body: form });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, null, 'تعذر الإرسال — تأكد من الإنترنت');
  }
  const data = await res.json().catch(() => null);
  if (res.status === 413) throw new ApiError(413, null, 'مرفقات البريد الخارجي حتى 10 م.ب في الرسالة.');
  if (!res.ok) throw new ApiError(res.status, data);
  return data as ExternalSummary;
}
