/** رسالة جديدة (اختيار المستلمين من دليل الموظفين) أو رد داخل المحادثة. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, AppState, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '@/components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ReplyIsNotDecision } from '@/components/approvals';
import { Avatar, T, success, tap } from '@/components/ui';
import { api, errorText, retryTransient } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import type { AttachmentMeta, DirectoryUser, MailDetail } from '@/lib/types';
import type { Mark } from '@/lib/richtext';

interface ReplyDraft {
  subject: string;
  body: string;
  marks: Mark[];
  to_user_ids: string[];
  cc_user_ids: string[];
  history_user_ids: string[];
  priority: string;
  attachments: AttachmentMeta[];
}
import { pickFile, uploadAttachment } from '@/lib/upload';
import { countLabel, MAX_SHOWN, searchPeople } from '@/lib/peopleSearch';
import { FormatBar, richChildren } from '@/components/RichText';
import { shiftMarks, toggleMark, type Rich } from '@/lib/richtext';

/** مرفق في المحرر: بلا meta = يُرفع الآن. */
interface Attached {
  key: string;
  name: string;
  meta?: AttachmentMeta;
}

function clientRef(): string {
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
}

function messagesCount(n: number): string {
  return n === 1 ? 'رسالة واحدة' : n === 2 ? 'رسالتان' : n <= 10 ? `${n} رسائل` : `${n} رسالة`;
}

const unit = (u: DirectoryUser) =>
  [u.position, u.primary_membership?.branch || u.primary_membership?.institute].filter(Boolean).join(' · ');

export default function ComposeScreen() {
  const { replyTo, subject: replySubject, draftId } = useLocalSearchParams<{ replyTo?: string; subject?: string; draftId?: string }>();
  const isReply = !!replyTo;
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [to, setTo] = useState<DirectoryUser[]>([]);
  const [cc, setCc] = useState<DirectoryUser[]>([]);
  const [field, setField] = useState<'to' | 'cc'>('to');
  const [showCc, setShowCc] = useState(false);
  const [query, setQuery] = useState('');
  const [subject, setSubject] = useState(isReply ? `رد: ${(replySubject ?? '').replace(/^(رد:\s*)+/, '')}` : '');
  // النص وتنسيقه (نطاقات بجانبه)، وتحديد المستخدم داخل الخانة.
  const [rich, setRich] = useState<Rich>({ text: '', marks: [] });
  const body = rich.text;
  const [sel, setSel] = useState({ start: 0, end: 0 });
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<Attached[]>([]);
  const uploading = files.some((f) => !f.meta);
  // الرد: من المستلمين من لم تصله رسائل أسبق — يختار المرسل لكل واحد هل يراها.
  const [thread, setThread] = useState<MailDetail['thread_items']>([]);
  const [history, setHistory] = useState<string[]>([]);
  // الحفظ التلقائي في «المسودات» (رسالة جديدة فقط، مش رد): بعد ثانيتين من آخر تعديل، وعند الخروج من
  // الشاشة أو من التطبيق. المسودة تتعمل مرة واحدة (نفس client_ref) وبعدها تتحدّث.
  const draftRef = useRef<string | null>(draftId ?? null);
  const ref = useRef(clientRef());
  const kept = useRef<{ priority: string; classification: string; due_date: string | null }>({
    priority: 'normal', classification: 'normal', due_date: null,
  });
  const [loaded, setLoaded] = useState(!draftId && !replyTo);
  // الرد: مسودته منفصلة على الخادم (/reply-draft/)، مش مراسلة.
  const hasReplyDraft = useRef(false);
  const [autoSaved, setAutoSaved] = useState<'saving' | 'saved' | 'failed' | null>(null);
  const lastSig = useRef<string | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const createdHere = useRef(false);
  const busy = useRef(false);
  const closed = useRef(false);
  const newcomers = [...to, ...cc]
    .map((u) => ({ u, id: String(u.id), missing: thread.filter((it) => it.reader_ids && !it.reader_ids.includes(String(u.id))).length }))
    .filter((n) => n.missing > 0);

  useEffect(() => {
    api<DirectoryUser[] | { results: DirectoryUser[] }>('/users/')
      .then((d) => setUsers(Array.isArray(d) ? d : d.results ?? []))
      .catch(() => undefined);
  }, []);

  // الرد: المستلمون كما يختارهم الخادم (المرسل في «إلى» والباقون نسخة، أو نفس
  // «إلى»/«نسخة» لمتابعة رسالتي)، ثم يضيف المستخدم أو يحذف.
  useEffect(() => {
    if (!replyTo) return;
    api<MailDetail>(`/correspondences/${replyTo}/`)
      .then((d) => {
        setThread(d.thread_items);
        const me = String(user?.id ?? '');
        const ref = (p: { id: string; full_name: string; username: string }) => ({ id: p.id, full_name: p.full_name, username: p.username });
        const people = d.participants.filter((p) => (p.kind === 'to' || p.kind === 'cc') && String(p.user.id) !== me);
        let toList, ccList;
        if (String(d.sender.id) !== me) {
          toList = [ref(d.sender)];
          ccList = people.filter((p) => String(p.user.id) !== String(d.sender.id)).map((p) => ref(p.user));
        } else {
          toList = people.filter((p) => p.kind === 'to').map((p) => ref(p.user));
          ccList = people.filter((p) => p.kind === 'cc').map((p) => ref(p.user));
        }
        setTo(toList);
        setCc(ccList);
        setShowCc(ccList.length > 0);
        // مسودة رد محفوظة (من الموبايل أو الويب): الشاشة تفتح عليها.
        return api<{ draft: ReplyDraft | null }>(`/correspondences/${replyTo}/reply-draft/`).then(({ draft }) => {
          if (!draft) return;
          hasReplyDraft.current = true;
          const byId = new Map([...toList, ...ccList].map((u) => [String(u.id), u]));
          const person = (id: string) => byId.get(id) ?? { id, full_name: '', username: '' };
          setTo(draft.to_user_ids.map(person));
          setCc(draft.cc_user_ids.map(person));
          setShowCc(draft.cc_user_ids.length > 0);
          setHistory(draft.history_user_ids);
          if (draft.subject) setSubject(draft.subject);
          setRich({ text: draft.body, marks: draft.marks ?? [] });
          setFiles(draft.attachments.map((meta) => ({ key: meta.id, name: meta.name, meta })));
          kept.current = { ...kept.current, priority: draft.priority ?? 'normal' };
          setAutoSaved('saved');
        });
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, [replyTo, user]);

  // من أُرشف حسابه لا يبقى مستلمًا (الخادم يرفض المعطّل).
  // ومن اتضاف في مسودة الرد ياخد اسمه من الدليل.
  useEffect(() => {
    if (!isReply || !users.length) return;
    const byId = new Map(users.map((u) => [String(u.id), u]));
    const fix = (v: DirectoryUser[]) =>
      v.filter((u) => byId.has(String(u.id))).map((u) => (u.full_name ? u : byId.get(String(u.id)) ?? u));
    setTo(fix);
    setCc(fix);
  }, [isReply, users, loaded]);

  // فتح مسودة محفوظة: المستلمون والموضوع والنص ومرفقاتها.
  useEffect(() => {
    if (!draftId) return;
    api<MailDetail>(`/correspondences/${draftId}/`)
      .then((d) => {
        const people = (kind: 'to' | 'cc') =>
          d.participants.filter((p) => p.kind === kind).map((p) => ({ id: p.user.id, full_name: p.user.full_name, username: p.user.username }));
        setTo(people('to'));
        const ccList = people('cc');
        setCc(ccList);
        setShowCc(ccList.length > 0);
        setSubject(d.content?.subject ?? d.subject ?? '');
        setRich({ text: d.content?.body ?? '', marks: d.content?.marks ?? [] });
        setFiles((d.content?.attachments ?? []).map((meta) => ({ key: meta.id, name: meta.name, meta })));
        kept.current = { priority: d.priority ?? 'normal', classification: d.classification ?? 'normal', due_date: d.due_date ?? null };
        setLoaded(true);
      })
      .catch((err) => Alert.alert('تعذر فتح المسودة', errorText(err)));
  }, [draftId]);

  const attach = () =>
    pickFile((f) => {
      const key = `${Date.now()}-${Math.random()}`;
      setFiles((prev) => [...prev, { key, name: f.name }]);
      uploadAttachment(f)
        .then((meta) => setFiles((prev) => prev.map((x) => (x.key === key ? { ...x, meta } : x))))
        .catch((err) => {
          setFiles((prev) => prev.filter((x) => x.key !== key));
          Alert.alert('تعذر إرفاق الملف', errorText(err));
        });
    });

  const attachmentIds = files.filter((f) => f.meta).map((f) => f.meta!.id);

  const draftBody = () => ({
    to_user_ids: to.map((u) => String(u.id)),
    cc_user_ids: cc.map((u) => String(u.id)),
    ...kept.current,
    subject: subject.trim(),
    body,
    marks: rich.marks,
    attachment_ids: attachmentIds,
  });

  const sig = JSON.stringify([to.map((u) => String(u.id)), cc.map((u) => String(u.id)), subject, rich.text, rich.marks, attachmentIds, history]);
  // الرد: المستلمون والموضوع جايين جاهزين، فالمحتوى هو النص والمرفقات.
  const hasContent = isReply
    ? Boolean(body.trim() || attachmentIds.length)
    : Boolean(subject.trim() || body.trim() || to.length || cc.length || attachmentIds.length);
  const latest = useRef({ sig, hasContent, body: draftBody(), history });
  latest.current = { sig, hasContent, body: draftBody(), history };

  /** يحفظ آخر حالة لو اتغيرت (حفظ واحد في كل مرة). يرمي الخطأ للي طالبه. */
  const persist = (): Promise<void> => {
    const run = async () => {
      const { sig: s, hasContent: any, body: b, history: chosen } = latest.current;
      if (closed.current || busy.current || lastSig.current === null || s === lastSig.current) return;
      if (isReply) {
        const url = `/correspondences/${replyTo}/reply-draft/`;
        if (!any) {
          // اتمسح كل اللي اتكتب: المسودة تتمسح.
          if (hasReplyDraft.current) await api(url, { method: 'DELETE' });
          hasReplyDraft.current = false;
          lastSig.current = s;
          setAutoSaved(null);
          return;
        }
        setAutoSaved('saving');
        try {
          await api(url, {
            method: 'PUT',
            body: { ...b, history_user_ids: chosen },
          });
          hasReplyDraft.current = true;
          lastSig.current = s;
          setAutoSaved('saved');
        } catch (err) {
          setAutoSaved('failed');
          throw err;
        }
        return;
      }
      if (!draftRef.current && !any) return;
      setAutoSaved('saving');
      try {
        if (draftRef.current) await api(`/correspondences/${draftRef.current}/`, { method: 'PATCH', body: b });
        else {
          const d = await api<{ id: string }>('/correspondences/', { method: 'POST', body: { ...b, client_ref: ref.current, send: false } });
          draftRef.current = d.id;
          createdHere.current = true;
        }
        lastSig.current = s;
        setAutoSaved('saved');
      } catch (err) {
        // أول حفظ فشل: لو الخادم عمل المسودة فعلًا، الإرسال بنفس client_ref هيبعت نسختها القديمة.
        if (!draftRef.current) ref.current = clientRef();
        setAutoSaved('failed');
        throw err;
      }
    };
    const next = chain.current.then(run);
    chain.current = next.catch(() => undefined);
    return next;
  };

  useEffect(() => {
    if (!loaded || closed.current) return;
    if (lastSig.current === null) {
      lastSig.current = sig;
      return;
    }
    if (sig === lastSig.current || uploading) return;
    const timer = setTimeout(() => void persist().catch(() => undefined), 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, loaded, uploading]);

  // الخروج من الشاشة بأي طريقة (زرار الرجوع أو السحب) أو من التطبيق: يتحفظ فورًا.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') void persist().catch(() => undefined);
    });
    return () => {
      sub.remove();
      void persist().catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveDraft = async () => {
    setSending(true);
    try {
      await persist();
      success();
      closed.current = true;
      router.back();
    } catch (err) {
      Alert.alert('تعذر حفظ المسودة', errorText(err));
    } finally {
      setSending(false);
    }
  };

  // «تجاهل»: المسودة اللي اتعملت تلقائيًا من الشاشة دي تتمسح.
  const discard = async () => {
    closed.current = true;
    await chain.current;
    if (isReply && hasReplyDraft.current) {
      await api(`/correspondences/${replyTo}/reply-draft/`, { method: 'DELETE' }).catch(() => undefined);
    } else if (!isReply && createdHere.current && draftRef.current) {
      await api(`/correspondences/${draftRef.current}/`, { method: 'DELETE' }).catch(() => undefined);
    }
    router.back();
  };

  const chosen = useMemo(() => new Set([...to, ...cc].map((u) => String(u.id)).concat(String(user?.id))), [to, cc, user]);
  // كل المطابقين (الصفحة نفسها بتتسكرل)، والأقرب أولًا، وبحث يفهم احمد = أحمد.
  const found = useMemo(
    () => (query.trim() ? searchPeople(users.filter((u) => !chosen.has(String(u.id))), query, (u) => u.full_name || u.username, (u) => [u.username, unit(u)]) : []),
    [users, query, chosen],
  );
  const matches = found.slice(0, MAX_SHOWN);

  const pick = (u: DirectoryUser) => {
    tap();
    (field === 'to' ? setTo : setCc)((prev) => [...prev, u]);
    setQuery('');
  };

  const canSend = !sending && !uploading && body.trim().length > 0 && to.length > 0 && (isReply || subject.trim().length > 0);

  const send = async () => {
    setSending(true);
    busy.current = true;
    await chain.current; // حفظ تلقائي جارٍ يخلص الأول
    const draftId = draftRef.current;
    try {
      if (isReply) {
        await retryTransient(() => api(`/correspondences/${replyTo}/reply/`, {
          method: 'POST',
          body: {
            client_ref: ref.current,
            priority: 'normal',
            due_date: null,
            subject: subject.trim(),
            body,
            marks: rich.marks,
            attachment_ids: attachmentIds,
            to_user_ids: to.map((u) => String(u.id)),
            cc_user_ids: cc.map((u) => String(u.id)),
            history_user_ids: newcomers.map((n) => n.id).filter((id) => history.includes(id)),
          },
        }));
      } else if (draftId) {
        const b = draftBody();
        await retryTransient(() => api(`/correspondences/${draftId}/`, { method: 'PATCH', body: b }));
        await retryTransient(() => api(`/correspondences/${draftId}/send/`, { method: 'POST' }));
      } else {
        const b = { ...draftBody(), client_ref: ref.current, send: true };
        await retryTransient(() => api('/correspondences/', { method: 'POST', body: b }));
      }
      closed.current = true;
      success();
      router.back();
    } catch (err) {
      Alert.alert('لم تُرسل الرسالة', errorText(err));
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const cancel = () => {
    if (!body.trim() && (isReply || !to.length) && !files.length) return void discard();
    if (isReply) {
      return Alert.alert('حفظ الرد؟', 'يفضل محفوظ وتكمّله لما تفتح الرسالة تاني، من أي جهاز.', [
        { text: 'حفظ', onPress: () => void saveDraft() },
        { text: 'تجاهل', style: 'destructive', onPress: () => void discard() },
        { text: 'متابعة الكتابة', style: 'cancel' },
      ]);
    }
    Alert.alert('حفظ كمسودة؟', 'تجدها في «المسودات» وتكملها من أي جهاز.', [
      { text: 'حفظ كمسودة', onPress: () => void saveDraft() },
      { text: 'تجاهل', style: 'destructive', onPress: () => void discard() },
      { text: 'متابعة الكتابة', style: 'cancel' },
    ]);
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.card }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.bar, { paddingTop: Platform.OS === 'ios' ? 14 : insets.top + 10, flexDirection: row }]}>
        <Pressable hitSlop={10} onPress={cancel}>
          <Text style={styles.cancel}>إلغاء</Text>
        </Pressable>
        <View style={{ alignItems: 'center' }}>
          <Text style={styles.barTitle}>{isReply ? 'رد' : 'رسالة جديدة'}</Text>
          {autoSaved && (
            <Text style={styles.autoSaved}>
              {autoSaved === 'saving' ? 'جارٍ الحفظ…' : autoSaved === 'saved' ? 'محفوظة في المسودات' : 'تعذر الحفظ التلقائي'}
            </Text>
          )}
        </View>
        <Pressable hitSlop={10} disabled={!canSend} onPress={send} style={[styles.sendBtn, !canSend && { opacity: 0.4 }]}>
          {sending ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />}
        </Pressable>
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>
        {(
          <>
            {isReply && <ReplyIsNotDecision correspondenceId={replyTo} />}
            <Recipients
              label="إلى"
              people={to}
              active={field === 'to'}
              onFocus={() => setField('to')}
              onRemove={(id) => setTo((p) => p.filter((u) => String(u.id) !== id))}
              query={field === 'to' ? query : ''}
              onQuery={(q) => {
                setField('to');
                setQuery(q);
              }}
              trailing={
                !showCc && (
                  <Pressable hitSlop={8} onPress={() => setShowCc(true)}>
                    <Text style={styles.ccToggle}>نسخة</Text>
                  </Pressable>
                )
              }
            />
            {showCc && (
              <Recipients
                label="نسخة"
                people={cc}
                active={field === 'cc'}
                onFocus={() => setField('cc')}
                onRemove={(id) => setCc((p) => p.filter((u) => String(u.id) !== id))}
                query={field === 'cc' ? query : ''}
                onQuery={(q) => {
                  setField('cc');
                  setQuery(q);
                }}
              />
            )}
            {found.length > 0 && <T style={styles.count}>{countLabel(found.length)}</T>}
            {matches.length > 0 && (
              <View style={styles.suggestions}>
                {matches.map((u) => (
                  <Pressable key={String(u.id)} onPress={() => pick(u)} style={({ pressed }) => [styles.suggestion, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}>
                    <Avatar name={u.full_name} size={36} />
                    <View style={{ flex: 1 }}>
                      <T style={{ fontWeight: '600' }}>{u.full_name || u.username}</T>
                      {!!unit(u) && <T style={{ fontSize: font.tiny, color: colors.textMuted }}>{unit(u)}</T>}
                    </View>
                  </Pressable>
                ))}
              </View>
            )}
            {isReply && newcomers.length === 0 && (
              <Text style={styles.hint}>من تضيفه يرى هذا الرد وما بعده فقط، إلا إذا اخترت أن يرى الرسائل السابقة.</Text>
            )}
            {isReply && newcomers.length > 0 && (
              <View style={styles.history}>
                <T style={{ fontSize: font.tiny, color: colors.textMuted }}>يرى هذا الرد وما بعده فقط، إلا إذا اخترت له:</T>
                {newcomers.map((n) => {
                  const on = history.includes(n.id);
                  return (
                    <Pressable
                      key={n.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      onPress={() => {
                        tap();
                        setHistory((v) => (on ? v.filter((x) => x !== n.id) : [...v, n.id]));
                      }}
                      style={{ flexDirection: row, alignItems: 'center', gap: 8, paddingVertical: 4 }}
                    >
                      <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={colors.navy} />
                      <T style={{ flex: 1, fontSize: font.small }}>
                        {n.u.full_name || n.u.username} يرى الرسائل السابقة أيضًا ({messagesCount(n.missing)})
                      </T>
                    </Pressable>
                  );
                })}
                {newcomers.some((n) => history.includes(n.id)) && (
                  <T style={{ fontSize: font.tiny, color: colors.goldText }}>
                    سيقرأ ما سبق مما تقرؤه أنت، بمرفقاته وأي طلب اعتماد عليه وملاحظاته، ولا يمكن التراجع بعد الإرسال.
                  </T>
                )}
              </View>
            )}
          </>
        )}

        <View style={[styles.line, { flexDirection: row }]}>
          <Text style={styles.label}>الموضوع</Text>
          <TextInput value={subject} onChangeText={setSubject} style={[styles.input, textRight]} placeholder="" maxLength={300} />
          <Pressable hitSlop={10} onPress={attach} accessibilityLabel="إرفاق">
            <Ionicons name="attach" size={24} color={colors.navy} />
          </Pressable>
        </View>
        {files.length > 0 && (
          <View style={[styles.files, { flexDirection: row }]}>
            {files.map((f) => (
              <View key={f.key} style={[styles.file, { flexDirection: row }]}>
                {f.meta ? <Ionicons name="document-attach-outline" size={16} color={colors.navy} /> : <ActivityIndicator size="small" color={colors.navy} />}
                <Text style={styles.fileName} numberOfLines={1}>
                  {f.name}
                </Text>
                {f.meta && (
                  <Pressable hitSlop={8} onPress={() => setFiles((prev) => prev.filter((x) => x.key !== f.key))}>
                    <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                  </Pressable>
                )}
              </View>
            ))}
          </View>
        )}
        <FormatBar
          hasSelection={sel.end > sel.start}
          onApply={(kind) => {
            const [s, e] = [Math.min(sel.start, sel.end), Math.max(sel.start, sel.end)];
            if (s < e) setRich((prev) => toggleMark(prev, s, e, kind));
          }}
        />
        <TextInput
          onChangeText={(t) => setRich((prev) => shiftMarks(prev, t))}
          onSelectionChange={(e) => setSel(e.nativeEvent.selection)}
          placeholder="اكتب رسالتك…"
          placeholderTextColor={colors.textMuted}
          multiline
          autoFocus={isReply}
          style={[styles.body, textRight]}
          textAlignVertical="top"
        >
          {richChildren(rich.text, rich.marks)}
        </TextInput>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Recipients({
  label,
  people,
  active,
  onFocus,
  onRemove,
  query,
  onQuery,
  trailing,
}: {
  label: string;
  people: DirectoryUser[];
  active: boolean;
  onFocus: () => void;
  onRemove: (id: string) => void;
  query: string;
  onQuery: (q: string) => void;
  trailing?: ReactNode;
}) {
  return (
    <View style={[styles.line, { flexDirection: row, flexWrap: 'wrap' }]}>
      <Text style={styles.label}>{label}</Text>
      {people.map((u) => (
        <Pressable key={String(u.id)} onPress={() => onRemove(String(u.id))} style={[styles.pill, { flexDirection: row }]}>
          <Text style={styles.pillText}>{u.full_name || u.username}</Text>
          <Ionicons name="close" size={14} color={colors.navy} />
        </Pressable>
      ))}
      <TextInput
        value={active ? query : ''}
        onFocus={onFocus}
        onChangeText={onQuery}
        placeholder={people.length ? '' : 'اكتب اسم الموظف'}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, { minWidth: 120 }, textRight]}
        autoCorrect={false}
      />
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  cancel: { fontSize: 17, color: colors.navy },
  barTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  autoSaved: { fontSize: 11, color: colors.textMuted, marginTop: 1 },
  sendBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.navyFill, alignItems: 'center', justifyContent: 'center' },
  line: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    minHeight: 50,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  label: { fontSize: font.body, color: colors.textMuted },
  input: { flex: 1, fontSize: font.body, color: colors.text, paddingVertical: 6 },
  history: { marginHorizontal: 12, marginVertical: 8, padding: 12, gap: 4, borderRadius: radius.md, backgroundColor: colors.bg },
  hint: { fontSize: font.tiny, color: colors.textMuted, paddingHorizontal: 16, paddingVertical: 6 },
  ccToggle: { color: colors.navy, fontSize: font.small, fontWeight: '600' },
  pill: { alignItems: 'center', gap: 4, backgroundColor: colors.navySoft, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  pillText: { color: colors.navy, fontSize: font.small, fontWeight: '600' },
  count: { fontSize: font.tiny, color: colors.textMuted, paddingHorizontal: 16, paddingTop: 6 },
  suggestions: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, backgroundColor: colors.bg },
  suggestion: { alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
  files: { flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  file: { alignItems: 'center', gap: 6, backgroundColor: colors.navySoft, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6, maxWidth: '100%' },
  fileName: { fontSize: font.small, color: colors.navy, maxWidth: 200 },
  body: { minHeight: 300, fontSize: 17, lineHeight: 26, color: colors.text, padding: 16 },
});
