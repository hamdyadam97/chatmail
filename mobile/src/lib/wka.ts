/** «معيار WKA» — تقييم الفرع الشهري: الأرقام والإثبات والتعهد لمدير الفرع، والمقارنة والتحليل للتنفيذي. */
import { api, API_BASE, ApiError, authHeaders, refreshSession } from './api';
import type { BranchRef, MeetingUserRef } from './branchMeetings';
import type { AttachmentMeta } from './types';
import type { LocalFile } from './upload';

export type WkaLineKind = 'target' | 'low' | 'std' | 'share' | 'score' | 'late' | 'auto' | 'count' | 'info';
export type WkaStatus = 'ok' | 'blank' | 'no_target' | 'none' | 'off' | 'info';
export type WkaSection = 'info' | 'fin' | 'trn' | 'mkt' | 'adm';

export interface WkaLine {
  key: string;
  label: string;
  kind: WkaLineKind;
  unit: string;
  value: number | null;
  target: number | null;
  std: number | null;
  pct: number | null;
  status: WkaStatus;
  formula: string;
  weight?: number;
  loss?: number | null;
}

export interface WkaNode {
  key: string;
  label: string;
  note: string;
  weight?: number;
  children: Array<WkaNode | WkaLine>;
  pct: number | null;
  status: WkaStatus;
  loss?: number | null;
  why?: { calc: string; top: Array<{ label: string; pct: number | null; loss: number }>; full: string[]; out: Array<{ label: string; reason: string }> };
}

export const isNode = (x: WkaNode | WkaLine): x is WkaNode => 'children' in x;

export interface WkaStep {
  key: string;
  label: string;
  calc: string;
  pct: number | null;
  loss: number | null;
}

export interface WkaVisit {
  id: string;
  scheduled_at: string;
  mode: 'in_person' | 'remote';
  link: string;
  status: 'scheduled' | 'recorded';
  minutes: string;
  score: number | null;
  recorded_by: MeetingUserRef | null;
  minutes_file: AttachmentMeta | null;
  on_behalf: boolean;
  response: '' | 'confirmed' | 'commented';
  response_text: string;
  can_record: boolean;
  can_respond: boolean;
  can_cancel: boolean;
}

export type WkaProof = AttachmentMeta & { proof_id: string };

export interface WkaScores {
  final: number | null;
  departments: number | null;
  visit: number | null;
  sections: Record<'fin' | 'trn' | 'mkt' | 'adm', number | null>;
}

export interface WkaMonth extends WkaScores {
  id: string;
  branch: BranchRef;
  month: string;
  trial: boolean;
  no_visit: boolean;
  explain: {
    steps: { sections: WkaStep[]; departments: WkaStep; visit: WkaStep; final: WkaStep; total_loss: number | null };
    reasons: Array<{ key: string; label: string; path: string; basis: string; pct: number | null; loss: number }>;
  };
  marketers: Record<string, number>;
  visits: WkaVisit[];
  can_schedule: boolean;
  can_reopen: boolean;
  submission: { version: number; file: AttachmentMeta; submitted_at: string; submitted_by: MeetingUserRef | null; reopen_reason: string } | null;
  locked: boolean;
  can_submit: boolean;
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
}

export interface WkaRow extends WkaScores {
  branch: BranchRef;
  wka_id: string;
  filled: number;
  expected: number;
  submitted: boolean;
}

export interface WkaAi {
  id: string;
  status: 'pending' | 'done' | 'failed';
  error: string;
  created_at: string;
  result: {
    summary: string;
    branches: Array<{ branch: string; headline: string; points: string[]; actions: string[] }>;
    recommendations: string[];
    watch: string[];
  } | null;
}

export interface WkaAnalysis {
  month: string;
  trial: boolean;
  totals: { branches: number; final: number | null; departments: number | null; up: number; down: number; no_visit: number; submitted: number };
  rows: Array<WkaScores & {
    branch: BranchRef;
    wka_id: string;
    delta: { final: number | null; departments: number | null };
    rank: number | null;
    prev_rank: number | null;
    no_visit_months: number;
    drops: Array<{ key: string; label: string; pct: number; prev_pct: number }>;
    weak: Array<{ key: string; label: string }>;
  }>;
  ai_enabled: boolean;
  analyses: WkaAi[];
}

/** POST multipart يرجّع الشهر (كشوف الإثبات، ومحضر الزيارة): المفتاح files يتكرر. */
async function postFiles(path: string, fields: Record<string, string>, files: LocalFile[]): Promise<WkaMonth> {
  const send = async () => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    for (const f of files) form.append('files', { uri: f.uri, name: f.name, type: f.mime } as unknown as Blob);
    return fetch(`${API_BASE}${path}`, { method: 'POST', headers: await authHeaders(), body: form });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
  } catch {
    throw new ApiError(0, null, 'تعذر رفع الملف — تأكد من الإنترنت');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as WkaMonth;
}

const addProofs = (id: string, section: WkaSection, files: LocalFile[]) => postFiles(`/branch-meetings/wka/${id}/proofs/`, { section }, files);

export const wkaApi = {
  meta: () => api<{ can_wka: boolean; can_wka_analysis: boolean; can_class_visits: boolean; can_marketers: boolean }>('/branch-meetings/meta/'),
  overview: (month: string) => api<{ month: string; trial: boolean; rows: WkaRow[] }>(`/branch-meetings/wka/overview/?month=${month}`),
  get: (id: string) => api<WkaMonth>(`/branch-meetings/wka/${id}/`),
  save: (id: string, action: 'values' | 'targets', data: Record<string, string | null>) =>
    api<WkaMonth>(`/branch-meetings/wka/${id}/${action}/`, { method: 'PUT', body: { [action]: data } }),
  addProofs,
  removeProof: (id: string, proofId: string) => api<WkaMonth>(`/branch-meetings/wka/${id}/proofs/${proofId}/`, { method: 'DELETE' }),
  respondVisit: (visitId: string, comment: string) =>
    api<WkaMonth>(`/branch-meetings/wka/visits/${visitId}/respond/`, { method: 'POST', body: { comment } }),
  scheduleVisit: (id: string, body: { at: string; mode: WkaVisit['mode']; link: string }) =>
    api<WkaMonth>(`/branch-meetings/wka/${id}/visits/`, { method: 'POST', body }),
  recordVisit: (visitId: string, minutes: string, score: string, files: LocalFile[]) =>
    postFiles(`/branch-meetings/wka/visits/${visitId}/record/`, { minutes, score }, files),
  cancelVisit: (visitId: string) => api<WkaMonth>(`/branch-meetings/wka/visits/${visitId}/cancel/`, { method: 'POST', body: {} }),
  setOff: (id: string, keys: string[]) => api<WkaMonth>(`/branch-meetings/wka/${id}/off/`, { method: 'PUT', body: { off: keys } }),
  reopen: (id: string, reason: string) => api<WkaMonth>(`/branch-meetings/wka/${id}/reopen/`, { method: 'POST', body: { reason } }),
  submit: (id: string, password: string) => api<WkaMonth>(`/branch-meetings/wka/${id}/submit/`, { method: 'POST', body: { password } }),
  analysis: (month: string) => api<WkaAnalysis>(`/branch-meetings/wka/analysis/?month=${month}`),
  startAi: (month: string) => api<WkaAi>('/branch-meetings/wka/analysis/ai/', { method: 'POST', body: { month } }),
  getAi: (id: string) => api<WkaAi>(`/branch-meetings/wka/analysis/ai/${id}/`),
};

export function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 15));
}

export function pctText(v: number | null | undefined): string {
  if (v == null) return '—';
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

export const SECTION_LABEL: Record<'fin' | 'trn' | 'mkt' | 'adm', string> = {
  fin: 'المالي',
  trn: 'التدريب',
  mkt: 'التسويق',
  adm: 'الإداري',
};
