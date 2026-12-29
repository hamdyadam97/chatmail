/**
 * صفحة الطلب: الملف، الخطوات، السجل، والقرار (اعتماد بتوقيع، رفض، إعادة، تأجيل).
 * المدير التنفيذي قبل وصول دوره: «اعتماد مباشر» أو «رفض» فقط.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '@/components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusChip } from '@/components/approvals';
import { NoteBanner, pendingNote, RequestLog } from '@/components/RequestLog';
import { SignaturePad } from '@/components/SignaturePad';
import { TaskOrderButton, TaskOrderSheet, TaskOrderStrips } from '@/components/taskOrders';
import { Avatar, Button, Empty, ErrorBox, Field, Header, Loading, T, success, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import {
  approvalsApi,
  executeRequest,
  requestTitle,
  resendAudit,
  resubmitRequest,
  STEP_LABELS,
  type ApprovalRequest,
  type Decision,
  type FileKind,
  type FileMeta,
} from '@/lib/approvals';
import { useAuth } from '@/lib/auth';
import { openAttachment } from '@/lib/files';
import { fullDate, shortDate } from '@/lib/format';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import { pickFile, type LocalFile } from '@/lib/upload';

type Action = Decision | 'deferred';

const ACTION_TITLES: Record<Action, string> = {
  approved: 'اعتماد الطلب',
  rejected: 'رفض الطلب',
  returned: 'إعادة للمراجعة',
  deferred: 'تأجيل',
};

export default function ApprovalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [req, setReq] = useState<ApprovalRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [logY, setLogY] = useState(0);
  const [ordering, setOrdering] = useState(false);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const load = useCallback(async () => {
    try {
      setReq(await approvalsApi.get(id));
    } catch (err) {
      setError(errorText(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error || !req) {
    return (
      <View style={{ flex: 1 }}>
        <Header title="" back />
        {error ? <Empty icon="alert-circle-outline" title="تعذر فتح الطلب" hint={error} /> : <Loading />}
      </View>
    );
  }

  const early = !req.my_slot && req.my_early_step != null;
  const canDecide = !!req.my_slot || early;
  const mine = req.requested_by.id === user?.id;
  const note = pendingNote(req, user?.id);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="" back />
      <ScrollView ref={scrollRef} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: canDecide ? 140 : 40 }}>
        {note && (
          <NoteBanner
            note={note}
            onReply={() => {
              setReplyTo(note.id);
              scrollRef.current?.scrollTo({ y: logY, animated: true });
            }}
          />
        )}
        <View style={{ gap: 6 }}>
          {!!req.workflow_name && <T style={{ color: colors.gold, fontWeight: '700' }}>{req.workflow_name}</T>}
          <T style={styles.title}>{requestTitle(req)}</T>
          <View style={{ flexDirection: row, gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <StatusChip status={req.status} request={req} />
            <Text style={styles.meta}>
              {req.requested_by.full_name} — {shortDate(req.created_at)}
            </Text>
          </View>
          <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
            <TaskOrderButton onPress={() => setOrdering(true)} />
          </View>
          <TaskOrderStrips sourceId={req.correspondence.id} />
          <TaskOrderSheet sourceId={req.correspondence.id} approvalId={req.id} visible={ordering} onClose={() => setOrdering(false)} />
        </View>

        {early && (
          <View style={[styles.notice, { flexDirection: row }]}>
            <Ionicons name="hourglass-outline" size={22} color="#8A5A00" />
            <T style={{ flex: 1, fontSize: font.small, lineHeight: 22, color: colors.goldText }}>
              الطلب بانتظار موافقة المدير المباشر. يمكنك الانتظار، أو اعتماده أو إعادته لمقدّمه أو رفضه مباشرة الآن — تُتخطى الخطوات السابقة ويُبلَّغ أصحابها، والمُعاد يرجع إليك بعد تعديله.
            </T>
          </View>
        )}
        {early && (
          <Button
            title="تذكير بالتوقيع"
            icon="notifications-outline"
            variant="secondary"
            onPress={() =>
              approvalsApi
                .remind(req.id)
                .then((r) => {
                  setReq(r);
                  success();
                  Alert.alert('أُرسل التذكير', `وصل إشعار إلى ${r.reminded} ممن لم يوقّع بعد.`);
                })
                .catch((err) => Alert.alert('تعذر إرسال التذكير', errorText(err)))
            }
          />
        )}
        {early && !!req.reminded_at && <T style={styles.meta}>آخر تذكير {fullDate(req.reminded_at)} — مرة كل ساعة</T>}

        {req.can_withdraw && (
          <Button
            title="سحب اعتمادي"
            icon="arrow-undo-outline"
            variant="secondary"
            onPress={() =>
              Alert.alert(
                'سحب اعتمادك؟',
                req.signable
                  ? 'يُزال توقيعك ويعود الطلب لأوله على الملف الأصلي لتعتمده من جديد (مثلًا بعد تغيير توقيعك).'
                  : 'يعود الطلب لأوله لتعتمده من جديد.',
                [
                  { text: 'تراجع', style: 'cancel' },
                  {
                    text: 'سحب',
                    style: 'destructive',
                    onPress: () =>
                      approvalsApi
                        .withdraw(req.id)
                        .then((r) => {
                          setReq(r);
                          success();
                        })
                        .catch((err) => Alert.alert('تعذر سحب الاعتماد', errorText(err))),
                  },
                ],
              )
            }
          />
        )}

        {(req.watchers?.length ?? 0) > 0 && (
          <T style={{ fontSize: font.small, color: colors.textSoft, lineHeight: 22 }}>
            نسخة للعلم: {req.watchers!.map((u) => u.full_name).join('، ')}
          </T>
        )}

        {(req.deliver_to?.length ?? 0) > 0 && (
          <Pressable
            disabled={!req.delivered_correspondence}
            onPress={() => req.delivered_correspondence && router.push(`/mail/${req.delivered_correspondence.id}`)}
            style={[styles.notice, { flexDirection: row, backgroundColor: colors.navySoft }]}
          >
            <Ionicons name={req.delivered_correspondence ? 'paper-plane' : 'paper-plane-outline'} size={20} color="#0B5E86" />
            <T style={{ flex: 1, fontSize: font.small, lineHeight: 22, color: '#0B4A6B' }}>
              {req.delivered_correspondence ? 'أُرسل الخطاب المعتمد إلى: ' : 'بعد الاعتماد يُرسل إلى: '}
              {req.deliver_to!.map((u) => u.full_name).join('، ')}
              {req.deliver_cc?.length ? ` — نسخة: ${req.deliver_cc.map((u) => u.full_name).join('، ')}` : ''}
            </T>
          </Pressable>
        )}

        {req.presigned_by && <PresignedBox request={req} onDone={(r) => setReq(r)} />}

        {req.executor && (req.status === 'approved' || req.status === 'completed') && (
          <View style={[styles.notice, { flexDirection: row, backgroundColor: req.status === 'completed' ? colors.successSoft : colors.navySoft }]}>
            <Ionicons
              name={req.status === 'completed' ? 'checkmark-done-circle' : 'cash-outline'}
              size={22}
              color={req.status === 'completed' ? colors.successText : colors.info}
            />
            <T style={{ flex: 1, fontSize: font.small, lineHeight: 22, color: req.status === 'completed' ? colors.successText : colors.info }}>
              {req.status === 'completed'
                ? `نفّذه ${req.executor.full_name}${req.completed_at ? ` — ${fullDate(req.completed_at)}` : ''}`
                : req.execution_blocked_at
                  ? `تعذّر على ${req.executor.full_name} تنفيذه — السبب في سجل الطلب. ما زال بانتظار التنفيذ.`
                  : `معتمد — بانتظار التنفيذ من ${req.executor.full_name}`}
            </T>
          </View>
        )}
        {req.execution_file && (
          <View style={styles.card}>
            <FileRow file={req.execution_file} label="إيصال التنفيذ" />
          </View>
        )}
        {req.can_execute && <ExecutePanel request={req} onDone={(r) => setReq(r)} />}
        {req.can_audit && <AuditPanel request={req} onDone={(r) => setReq(r)} />}
        {req.can_resend_audit && <ResendAuditPanel request={req} onDone={(r) => setReq(r)} />}
        {req.status === 'completed' && req.audit_state === 'flagged' && !req.can_resend_audit && <AuditNoteCard request={req} />}

        {req.status === 'rejected' && <ReopenBox request={req} mine={mine} onDone={(r) => setReq(r)} />}
        {req.can_resubmit && <ResubmitPanel request={req} onDone={(r) => setReq(r)} />}

        {(req.source_file || req.signed_file) && (
          <View style={styles.card}>
            {req.signed_file && <FileRow file={req.signed_file} label={`النسخة الموقّعة (${req.signature_count} توقيع)`} primary />}
            {req.source_file && <FileRow file={req.source_file} label="الملف الأصلي" />}
            {(req.files ?? []).map((f) => (
              <View key={f.id} style={{ gap: 6 }}>
                {f.signed_file && <FileRow file={f.signed_file} label={`${f.source_file.name} — موقّع (${f.signature_count})`} primary />}
                <FileRow file={f.source_file} label={`${f.kind === 'sign' ? 'للتوقيع' : 'للاطلاع'}: ${f.source_file.name}`} />
              </View>
            ))}
          </View>
        )}

        <View style={styles.card}>
          <T style={styles.section}>خطوات الاعتماد</T>
          {req.steps.map((s) => (
            <View key={s.step_order} style={[styles.step, s.status === 'active' && { borderColor: '#F0C36D', backgroundColor: colors.goldSoft }]}>
              <View style={{ flexDirection: row, justifyContent: 'space-between' }}>
                <T style={{ fontWeight: '700', fontSize: font.small }}>الخطوة {s.step_order}</T>
                <Text style={styles.meta}>{STEP_LABELS[s.status]}</Text>
              </View>
              {s.approvers.map((a) => (
                <View key={a.user.id} style={{ flexDirection: row, alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <Avatar name={a.user.full_name} size={30} />
                  <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
                    {a.user.full_name}
                  </T>
                  {a.decision ? (
                    <DecisionMark decision={a.decision.decision} />
                  ) : a.deferred_at && req.status === 'pending' ? (
                    <Text style={[styles.meta, { color: colors.info }]}>مؤجَّل</Text>
                  ) : null}
                </View>
              ))}
            </View>
          ))}
        </View>

        <View onLayout={(ev) => setLogY(ev.nativeEvent.layout.y)}>
          <RequestLog req={req} onUpdated={setReq} replyTo={replyTo} setReplyTo={setReplyTo} />
        </View>

        {req.status === 'approved' && req.can_cancel && <CancelApprovedPanel request={req} onDone={setReq} />}

        {mine && req.status === 'pending' && req.can_cancel !== false && (
          <Button
            title="إلغاء الطلب"
            variant="secondary"
            onPress={() =>
              Alert.alert('إلغاء الطلب؟', 'لن يستطيع أحد اعتماده بعد الإلغاء.', [
                { text: 'تراجع', style: 'cancel' },
                {
                  text: 'إلغاء الطلب',
                  style: 'destructive',
                  onPress: () => approvalsApi.cancel(req.id).then(setReq).catch((err) => Alert.alert('تعذر الإلغاء', errorText(err))),
                },
              ])
            }
          />
        )}
      </ScrollView>

      {canDecide && (
        <View style={[styles.bar, { paddingBottom: insets.bottom + 10 }]}>
          <View style={{ flexDirection: row, gap: 10 }}>
            <Button title={early ? 'اعتماد مباشر' : 'اعتماد'} icon="checkmark" style={{ flex: 1 }} onPress={() => setAction('approved')} />
            <Button title="رفض" variant="danger" style={{ flex: 1 }} onPress={() => setAction('rejected')} />
          </View>
          <View style={{ flexDirection: row, gap: 10 }}>
            <Button title="إعادة للمراجعة" variant="secondary" style={{ flex: 1 }} onPress={() => setAction('returned')} />
            {!early && <Button title="تأجيل" variant="secondary" icon="time-outline" style={{ flex: 1 }} onPress={() => setAction('deferred')} />}
          </View>
        </View>
      )}

      <DecisionSheet
        request={req}
        action={action}
        early={early}
        onClose={() => setAction(null)}
        onDone={(updated) => {
          setAction(null);
          setReq(updated);
          success();
        }}
      />
    </View>
  );
}

/** «طلب إعادة فتح» للطلب المرفوض (قرار 2026-12-29): مقدّمه يطلب بالسبب خلال 30 يومًا،
 *  والمدير التنفيذي يوافق (يرجع لمقدّمه ويبدأ من أول خطوة) أو يرفض (نهائي). */
function ReopenBox({ request, mine, onDone }: { request: ApprovalRequest; mine: boolean; onDone: (r: ApprovalRequest) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'ask' | 'yes' | 'no' | null>(null);
  const asked = [...request.events].reverse().find((e) => e.kind === 'reopen_requested');
  const refused = [...request.events].reverse().find((e) => e.kind === 'reopen_refused');
  const run = async (kind: 'ask' | 'yes' | 'no') => {
    setBusy(kind);
    try {
      const r =
        kind === 'ask'
          ? await approvalsApi.requestReopen(request.id, text.trim())
          : await approvalsApi.decideReopen(request.id, kind === 'yes', text.trim());
      success();
      setText('');
      onDone(r);
    } catch (err) {
      Alert.alert('تعذرت العملية', errorText(err));
    } finally {
      setBusy(null);
    }
  };
  if (request.can_decide_reopen) {
    return (
      <View style={[styles.card, { borderWidth: 1, borderColor: '#F0C36D' }]}>
        <T style={styles.section}>طلب {request.requested_by.full_name} إعادة فتح الطلب</T>
        {!!asked?.note && <T style={{ fontSize: font.small, lineHeight: 22 }}>«{asked.note}»</T>}
        <T style={styles.meta}>الموافقة ترجعه لمقدّمه يعدّله، ثم يبدأ من أول خطوة ويقرره الكل من جديد. الرفض نهائي.</T>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="ملاحظة لمقدّم الطلب (اختياري)"
          placeholderTextColor={colors.textMuted}
          multiline
          maxLength={1000}
          style={[styles.noteInput, textRight]}
        />
        <View style={{ flexDirection: row, gap: 10 }}>
          <Button title="موافقة على إعادة الفتح" icon="refresh" style={{ flex: 1 }} loading={busy === 'yes'} disabled={!!busy} onPress={() => run('yes')} />
          <Button title="رفض" variant="danger" style={{ flex: 1 }} loading={busy === 'no'} disabled={!!busy} onPress={() => run('no')} />
        </View>
      </View>
    );
  }
  if (request.reopen_state === 'pending') {
    return (
      <View style={[styles.notice, { flexDirection: row }]}>
        <Ionicons name="hourglass-outline" size={22} color="#8A5A00" />
        <T style={{ flex: 1, fontSize: font.small, lineHeight: 22, color: colors.goldText }}>
          {mine ? 'طلبت إعادة فتح الطلب' : `طلب ${request.requested_by.full_name} إعادة فتح الطلب`} — بانتظار قرار المدير التنفيذي.
        </T>
      </View>
    );
  }
  if (request.reopen_state === 'refused' && mine) {
    return (
      <View style={styles.card}>
        <T style={{ fontSize: font.small, color: colors.danger, lineHeight: 22 }}>
          رفض {refused?.actor.full_name ?? 'المدير التنفيذي'} إعادة فتح الطلب{refused?.note ? ` — «${refused.note}»` : ''}. لتكمل، قدّم طلبًا جديدًا.
        </T>
      </View>
    );
  }
  if (!request.can_request_reopen) return null;
  return (
    <View style={styles.card}>
      <T style={styles.section}>طلب إعادة فتح</T>
      <T style={{ fontSize: font.small, color: colors.textSoft, lineHeight: 22 }}>
        الطلب مرفوض، والتعليقات للاستفسار بس ولا ترجّعه للاعتماد. لو عندك سبب، اطلب من المدير التنفيذي إعادة فتحه
        {request.reopen_deadline ? ` (حتى ${shortDate(request.reopen_deadline)})` : ''}. لو وافق، تعدّله وترفع ملفًا جديدًا ويبدأ من أول خطوة.
      </T>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder="سبب طلب إعادة الفتح"
        placeholderTextColor={colors.textMuted}
        multiline
        maxLength={1000}
        style={[styles.noteInput, textRight]}
      />
      <Button title="طلب إعادة فتح" icon="refresh" variant="secondary" loading={busy === 'ask'} disabled={!text.trim()} onPress={() => run('ask')} />
    </View>
  );
}

/** «أُعيد إليك الطلب»: ملاحظة لمن أعاده، وملف جديد اختياريًا (للطلبات بتوقيع — يوقّع الجميع من جديد). */
function ResubmitPanel({ request, onDone }: { request: ApprovalRequest; onDone: (r: ApprovalRequest) => void }) {
  const [note, setNote] = useState('');
  const [file, setFile] = useState<LocalFile | null>(null);
  // المرفقات: إضافة (للاطلاع افتراضيًا، أو للتوقيع) وحذف.
  const [added, setAdded] = useState<{ file: LocalFile; kind: FileKind }[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  // طلب من غير ملف: ملفات مع الملاحظة (تظهر في سجل الطلب تحت «إعادة إرسال»).
  const [noteFiles, setNoteFiles] = useState<LocalFile[]>([]);
  const [busy, setBusy] = useState(false);
  const returned = [...request.events].reverse().find((e) => e.kind === 'returned');
  // أُعيد فتحه بعد الرفض: يبدأ من أول خطوة ويقرره الكل من جديد.
  const reopened = request.reopen_state === 'approved';
  const newRound = reopened || !!file || added.some((a) => a.kind === 'sign');
  const submit = async () => {
    setBusy(true);
    try {
      const r = await resubmitRequest(request.id, note.trim(), file, { add: added, remove: removed, noteFiles });
      success();
      setNote('');
      setFile(null);
      setAdded([]);
      setRemoved([]);
      setNoteFiles([]);
      onDone(r);
    } catch (err) {
      Alert.alert('تعذرت إعادة الإرسال', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: '#F0C36D' }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <Ionicons name="arrow-undo-circle" size={24} color="#A34A00" />
        <T style={[styles.section, { flex: 1 }]}>{reopened ? 'أُعيد فتح الطلب بموافقة المدير التنفيذي' : 'أُعيد إليك الطلب'}</T>
      </View>
      {reopened && (
        <T style={{ fontSize: font.small, color: colors.textSoft, lineHeight: 22 }}>
          عدّله وأعد إرساله: يبدأ من أول خطوة ويقرره كل المعتمدين من جديد، والدورة السابقة تبقى في السجل.
        </T>
      )}
      {!reopened && returned && (
        <T style={{ fontSize: font.small, color: colors.textSoft }}>
          أعاده {returned.actor.full_name}
          {returned.note ? `: «${returned.note}»` : ''}
        </T>
      )}
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder="ملاحظة لمن أعاده (ماذا عدّلت)…"
        placeholderTextColor={colors.textMuted}
        multiline
        maxLength={1000}
        style={[styles.noteInput, textRight]}
      />
      {request.signable && (
        <Pressable
          onPress={() => {
            tap();
            pickFile((f) => setFile(f));
          }}
          style={({ pressed }) => [styles.file, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}
        >
          <Ionicons name={file ? 'document-text' : 'cloud-upload-outline'} size={22} color={colors.navy} />
          <View style={{ flex: 1 }}>
            <T style={{ fontWeight: '700', fontSize: font.small }}>{file ? file.name : 'ملف جديد (اختياري)'}</T>
            <T style={styles.meta}>
              {newRound ? 'يبدأ التوقيع من الأول على الملف الجديد' : 'بدونه يعود الطلب لمن أعاده وتبقى التوقيعات السابقة'}
            </T>
          </View>
          {file && (
            <Pressable hitSlop={8} onPress={() => setFile(null)}>
              <Ionicons name="close-circle" size={20} color={colors.textMuted} />
            </Pressable>
          )}
        </Pressable>
      )}
      {request.signable &&
        (request.files ?? []).map((f) => {
          const gone = removed.includes(f.id);
          return (
            <View key={f.id} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
              <Ionicons name="attach" size={18} color={colors.textMuted} />
              <T style={[{ flex: 1, fontSize: font.small }, gone && { color: colors.textMuted, textDecorationLine: 'line-through' }]} numberOfLines={1}>
                {f.source_file.name} ({f.kind === 'sign' ? 'للتوقيع' : 'للاطلاع'})
              </T>
              <Pressable hitSlop={8} onPress={() => setRemoved((r) => (gone ? r.filter((x) => x !== f.id) : [...r, f.id]))}>
                <Text style={{ fontSize: font.small, color: colors.navy, fontWeight: '700' }}>{gone ? 'تراجع' : 'حذف'}</Text>
              </Pressable>
            </View>
          );
        })}
      {request.signable &&
        added.map((a, i) => (
          <View key={`${a.file.uri}-${i}`} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
            <Ionicons name="add-circle-outline" size={18} color={colors.navy} />
            <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
              {a.file.name}
            </T>
            <Pressable
              hitSlop={8}
              onPress={() => setAdded((xs) => xs.map((x, j) => (j === i ? { ...x, kind: x.kind === 'sign' ? 'view' : 'sign' } : x)))}
            >
              <Text style={{ fontSize: font.small, color: colors.navy, fontWeight: '700' }}>{a.kind === 'sign' ? 'للتوقيع' : 'للاطلاع'}</Text>
            </Pressable>
            <Pressable hitSlop={8} onPress={() => setAdded((xs) => xs.filter((_, j) => j !== i))}>
              <Ionicons name="close-circle" size={20} color={colors.textMuted} />
            </Pressable>
          </View>
        ))}
      {request.signable && (
        <Button
          title="إضافة مرفق"
          icon="attach"
          variant="secondary"
          onPress={() => {
            tap();
            pickFile((f) => setAdded((xs) => [...xs, { file: f, kind: 'view' }]));
          }}
        />
      )}
      {!request.signable &&
        noteFiles.map((f, i) => (
          <View key={`${f.uri}-${i}`} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
            <Ionicons name="document-outline" size={18} color={colors.textMuted} />
            <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
              {f.name}
            </T>
            <Pressable hitSlop={8} onPress={() => setNoteFiles((xs) => xs.filter((_, j) => j !== i))} accessibilityLabel={`شيل ${f.name}`}>
              <Ionicons name="close-circle" size={20} color={colors.textMuted} />
            </Pressable>
          </View>
        ))}
      {!request.signable && noteFiles.length < 5 && (
        <Button
          title="إرفاق ملف أو صورة"
          icon="attach"
          variant="secondary"
          onPress={() => {
            tap();
            pickFile((f) => setNoteFiles((xs) => [...xs, f].slice(0, 5)));
          }}
        />
      )}
      <Button title="إعادة الإرسال" icon="send" loading={busy} onPress={submit} />
    </View>
  );
}

/** المنفّذ (مثل المحاسب): «تم التنفيذ» بملاحظة وإيصال اختياريين، أو «تعذّر التنفيذ» بالسبب. */
/** رُفع «معتمدًا وموقّعًا مسبقًا»: من ذُكر أنه وقّعه، و«لم أوقّعه» له وحده. */
function PresignedBox({ request, onDone }: { request: ApprovalRequest; onDone: (r: ApprovalRequest) => void }) {
  const [busy, setBusy] = useState(false);
  const signer = request.presigned_by!.full_name;
  const dispute = () =>
    Alert.alert('لم أوقّعه', `سيتوقف الطلب ولا يُنفَّذ، ويُبلَّغ مقدّمه والمنفّذ.`, [
      { text: 'تراجع', style: 'cancel' },
      {
        text: 'لم أوقّعه',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            onDone(await approvalsApi.dispute(request.id, ''));
            success();
          } catch (err) {
            Alert.alert('تعذرت العملية', errorText(err));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  if (request.presigned_disputed_at) {
    return (
      <View style={[styles.notice, { flexDirection: row, backgroundColor: colors.dangerSoft }]}>
        <Ionicons name="alert-circle" size={22} color={colors.danger} />
        <T style={{ flex: 1, fontSize: font.small, lineHeight: 22, color: colors.danger }}>
          رُفع على أنه موقّع من {signer}، وأفاد أنه لم يوقّعه
          {request.status === 'completed' ? ' — وكان قد نُفّذ قبل ذلك.' : ' — أُوقف الطلب ولا يُنفَّذ.'}
        </T>
      </View>
    );
  }
  return (
    <View style={[styles.card, { backgroundColor: colors.navySoft }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <Ionicons name="create-outline" size={22} color={colors.navy} />
        <T style={{ flex: 1, fontSize: font.small, lineHeight: 22 }}>
          معتمد خارج النظام — موقّع من {signer} بحسب مقدّم الطلب. راجع التوقيع في الملف قبل التنفيذ.
        </T>
      </View>
      {request.can_dispute && (
        <Button title="لم أوقّعه" icon="close-circle-outline" variant="danger" loading={busy} onPress={dispute} />
      )}
    </View>
  );
}

const MAX_RECEIPT_FILES = 10;

/** إيصال التنفيذ: ملف أو أكتر (فواتير، تحويل…) — كل ضغطة تزود ملف، ويتجمعوا على الخادم في PDF واحد. */
function ReceiptPicker({ files, onChange, title, hint }: { files: LocalFile[]; onChange: (f: LocalFile[]) => void; title: string; hint: string }) {
  return (
    <View style={{ gap: 6 }}>
      {files.map((f, i) => (
        <View key={`${f.uri}-${i}`} style={[styles.file, { flexDirection: row }]}>
          <Ionicons name="document-text" size={20} color={colors.navy} />
          <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
            {f.name}
          </T>
          <Pressable hitSlop={8} onPress={() => onChange(files.filter((_, j) => j !== i))} accessibilityLabel={`إزالة ${f.name}`}>
            <Ionicons name="close-circle" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      ))}
      {files.length < MAX_RECEIPT_FILES && (
        <Pressable
          onPress={() => {
            tap();
            pickFile((f) => onChange([...files, f]));
          }}
          style={({ pressed }) => [styles.file, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}
        >
          <Ionicons name={files.length ? 'add-circle-outline' : 'camera-outline'} size={22} color={colors.navy} />
          <View style={{ flex: 1 }}>
            <T style={{ fontWeight: '700', fontSize: font.small }}>{files.length ? 'إضافة ملف آخر' : title}</T>
            <T style={styles.meta}>{files.length > 1 ? `${files.length} ملفات — هيتجمعوا في ملف PDF واحد` : hint}</T>
          </View>
        </Pressable>
      )}
    </View>
  );
}

const CANCEL_REASONS = ['تم السداد من حوالة أخرى', 'الاحتياج اتلغى'];

/** طلب معتمد لم يُنفَّذ بعد (مثل: اتدفع من حوالة تانية): يلغيه مقدّمه أو منفّذه أو المدير التنفيذي بالسبب — نهائي. */
function CancelApprovedPanel({ request, onDone }: { request: ApprovalRequest; onDone: (r: ApprovalRequest) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) return <Button title="إلغاء الطلب" variant="secondary" icon="close-circle-outline" onPress={() => setOpen(true)} />;
  const submit = async () => {
    setBusy(true);
    try {
      const r = await approvalsApi.cancel(request.id, note.trim());
      success();
      setOpen(false);
      onDone(r);
    } catch (err) {
      Alert.alert('تعذر الإلغاء', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.border }]}>
      <T style={styles.section}>إلغاء الطلب المعتمد قبل تنفيذه</T>
      <View style={{ flexDirection: row, gap: 8, flexWrap: 'wrap' }}>
        {CANCEL_REASONS.map((r) => (
          <Pressable
            key={r}
            onPress={() => {
              tap();
              setNote(r);
            }}
            style={[styles.modeChip, note === r && { backgroundColor: colors.goldSoft }]}
          >
            <Text style={[styles.modeText, note === r && { color: colors.goldText }]}>{r}</Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder="سبب الإلغاء (مطلوب) — يظهر لمقدّم الطلب والمعتمدين والمنفّذ"
        placeholderTextColor={colors.textMuted}
        multiline
        maxLength={1000}
        style={[styles.noteInput, textRight]}
      />
      <T style={styles.meta}>الإلغاء نهائي: يخرج من قائمة التنفيذ من غير إيصال ولا تدقيق، ويفضل في السجل باعتماده وسبب إلغائه.</T>
      <View style={{ flexDirection: row, gap: 10 }}>
        <Button title="رجوع" variant="secondary" style={{ flex: 1 }} onPress={() => setOpen(false)} />
        <Button title="تأكيد الإلغاء" variant="danger" style={{ flex: 1 }} loading={busy} disabled={!note.trim()} onPress={submit} />
      </View>
    </View>
  );
}

function ExecutePanel({ request, onDone }: { request: ApprovalRequest; onDone: (r: ApprovalRequest) => void }) {
  const [mode, setMode] = useState<'done' | 'blocked'>('done');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = mode === 'done'
        ? await executeRequest(request.id, note.trim(), files)
        : await approvalsApi.notExecuted(request.id, note.trim());
      success();
      setNote('');
      setFiles([]);
      onDone(r);
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.navy }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <Ionicons name="cash-outline" size={24} color={colors.navy} />
        <T style={[styles.section, { flex: 1 }]}>الطلب معتمد وبانتظار تنفيذك</T>
      </View>
      <View style={{ flexDirection: row, gap: 8 }}>
        {([['done', 'تم التنفيذ'], ['blocked', 'تعذّر التنفيذ']] as const).map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => {
              tap();
              setMode(k);
            }}
            style={[styles.modeChip, mode === k && { backgroundColor: k === 'done' ? colors.navyFill : colors.danger }]}
          >
            <Text style={[styles.modeText, mode === k && { color: '#fff' }]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder={mode === 'done' ? 'ملاحظة (اختياري) — مثل: حُوّل بتاريخ…' : 'سبب تعذّر التنفيذ (مطلوب)'}
        placeholderTextColor={colors.textMuted}
        multiline
        maxLength={1000}
        style={[styles.noteInput, textRight]}
      />
      {mode === 'done' && (
        <ReceiptPicker files={files} onChange={setFiles} title="إيصال التنفيذ (اختياري)" hint="صورة أو PDF، وتقدر تزود أكتر من ملف — يراه مقدّم الطلب والمعتمدون" />
      )}
      <Button
        title={mode === 'done' ? 'تم التنفيذ' : 'تعذّر التنفيذ'}
        icon={mode === 'done' ? 'checkmark-done' : 'close-circle-outline'}
        variant={mode === 'done' ? 'primary' : 'danger'}
        loading={busy}
        disabled={mode === 'blocked' && !note.trim()}
        onPress={submit}
      />
    </View>
  );
}

/** المدقق بعد التنفيذ: «سليم» يقفل الطلب، و«ملاحظة تدقيق» (بملاحظة) تعيده للمنفّذ. */
function AuditPanel({ request, onDone }: { request: ApprovalRequest; onDone: (r: ApprovalRequest) => void }) {
  const [mode, setMode] = useState<'passed' | 'flagged'>('passed');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await approvalsApi.audit(request.id, mode, note.trim());
      success();
      setNote('');
      onDone(r);
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.navy }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <Ionicons name="shield-checkmark-outline" size={24} color={colors.navy} />
        <T style={[styles.section, { flex: 1 }]}>نُفّذ الطلب وبانتظار تدقيقك</T>
      </View>
      {!!request.audit_due_at && (
        <T style={[styles.meta, { color: colors.goldText }]}>
          مهلة التدقيق حتى {fullDate(request.audit_due_at)} — بعدها يُغلق «تدقيق تلقائي» ولا يمكن تدقيقه.
        </T>
      )}
      <View style={{ flexDirection: row, gap: 8 }}>
        {([['passed', 'سليم'], ['flagged', 'ملاحظة تدقيق']] as const).map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => {
              tap();
              setMode(k);
            }}
            style={[styles.modeChip, mode === k && { backgroundColor: k === 'passed' ? colors.navyFill : colors.danger }]}
          >
            <Text style={[styles.modeText, mode === k && { color: '#fff' }]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder={mode === 'passed' ? 'ملاحظة (اختياري)' : 'ما الذي يلزم تصحيحه؟ (مطلوب — تصل للمنفّذ)'}
        placeholderTextColor={colors.textMuted}
        multiline
        maxLength={1000}
        style={[styles.noteInput, textRight]}
      />
      <T style={styles.meta}>
        {mode === 'passed'
          ? 'يصير الطلب «مدقَّق» ويُبلَّغ مقدّمه والمنفّذ.'
          : `يعود إلى ${request.executor?.full_name ?? 'المنفّذ'} ليصحّح ويرد، ثم يعود إليك.`}
      </T>
      <Button
        title={mode === 'passed' ? 'تم التدقيق — سليم' : 'إرسال الملاحظة للمنفّذ'}
        icon={mode === 'passed' ? 'shield-checkmark-outline' : 'alert-circle-outline'}
        variant={mode === 'passed' ? 'primary' : 'danger'}
        loading={busy}
        disabled={mode === 'flagged' && !note.trim()}
        onPress={submit}
      />
    </View>
  );
}

/** المنفّذ بعد ملاحظة التدقيق: يرد و/أو يرفق إيصالًا جديدًا، فيعود للمدقق. */
/** صاحب الطلب (وأي حد بيتابعه غير المنفّذ) يشوف ملاحظة التدقيق قدامه، من غير رد (قرار 2026-12-26). */
function AuditNoteCard({ request }: { request: ApprovalRequest }) {
  const flag = [...request.events].reverse().find((e) => e.kind === 'audit_flagged');
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.goldText }]}>
      <T style={styles.section}>ملاحظة تدقيق من {request.auditor?.full_name ?? 'المدقق'}</T>
      {!!flag?.note && <T style={{ fontSize: font.small, color: colors.goldText, lineHeight: 22 }}>«{flag.note}»</T>}
      <T style={{ fontSize: font.small, color: colors.textSoft }}>
        {request.executor ? `المنفّذ ${request.executor.full_name} بيصحّحها ويرجّع الطلب للمدقق.` : 'الطلب رجع للمنفّذ يصحّحها.'}
      </T>
    </View>
  );
}

function ResendAuditPanel({ request, onDone }: { request: ApprovalRequest; onDone: (r: ApprovalRequest) => void }) {
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [busy, setBusy] = useState(false);
  const flag = [...request.events].reverse().find((e) => e.kind === 'audit_flagged');
  const submit = async () => {
    setBusy(true);
    try {
      const r = await resendAudit(request.id, note.trim(), files);
      success();
      setNote('');
      setFiles([]);
      onDone(r);
    } catch (err) {
      Alert.alert('تعذر الإرسال', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.goldText }]}>
      <T style={styles.section}>ملاحظة تدقيق من {request.auditor?.full_name ?? 'المدقق'}</T>
      {!!flag?.note && <T style={{ fontSize: font.small, color: colors.goldText, lineHeight: 22 }}>«{flag.note}»</T>}
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder="ردك — ما الذي صحّحته"
        placeholderTextColor={colors.textMuted}
        multiline
        maxLength={1000}
        style={[styles.noteInput, textRight]}
      />
      <ReceiptPicker files={files} onChange={setFiles} title="إيصال جديد (اختياري)" hint="يحل محل الإيصال السابق — تقدر تزود أكتر من ملف" />
      <Button title="أُعيد للتدقيق" icon="send-outline" loading={busy} disabled={!note.trim() && !files.length} onPress={submit} />
    </View>
  );
}

function DecisionMark({ decision }: { decision: Decision }) {
  const map = {
    approved: { icon: 'checkmark-circle', color: colors.success, text: 'اعتمد' },
    rejected: { icon: 'close-circle', color: colors.danger, text: 'رفض' },
    returned: { icon: 'arrow-undo-circle', color: colors.goldText, text: 'أعاد' },
  } as const;
  const m = map[decision];
  return (
    <View style={{ flexDirection: row, alignItems: 'center', gap: 4 }}>
      <Ionicons name={m.icon} size={18} color={m.color} />
      <Text style={{ color: m.color, fontSize: font.tiny, fontWeight: '700' }}>{m.text}</Text>
    </View>
  );
}

function FileRow({ file, label, primary }: { file: FileMeta; label: string; primary?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <Pressable
      onPress={() => {
        tap();
        setBusy(true);
        openAttachment(file)
          .catch((err) => Alert.alert('تعذر فتح الملف', errorText(err)))
          .finally(() => setBusy(false));
      }}
      style={({ pressed }) => [styles.file, { flexDirection: row }, primary && { borderColor: colors.navy }, pressed && { backgroundColor: colors.navySoft }]}
    >
      {busy ? <ActivityIndicator color={colors.navy} /> : <Ionicons name="document-text-outline" size={24} color={colors.navy} />}
      <View style={{ flex: 1 }}>
        <T style={{ fontWeight: '700', fontSize: font.small }}>{label}</T>
        <T style={styles.meta} numberOfLines={1}>
          {file.name}
        </T>
      </View>
      <Ionicons name="open-outline" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

function DecisionSheet({
  request,
  action,
  early,
  onClose,
  onDone,
}: {
  request: ApprovalRequest;
  action: Action | null;
  early: boolean;
  onClose: () => void;
  onDone: (r: ApprovalRequest) => void;
}) {
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState('');
  const [password, setPassword] = useState('');
  const [page, setPage] = useState(1);
  // باقي ملفات «للتوقيع»: صفحة لكل ملف (الأخيرة افتراضيًا).
  const signFiles = (request.files ?? []).filter((f) => f.kind === 'sign');
  const [filePages, setFilePages] = useState<Record<string, number>>({});
  const [hasSignature, setHasSignature] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signing = action === 'approved' && request.signable;
  const pages = request.page_count ?? 1;

  useEffect(() => {
    if (!action) return;
    setNote('');
    setPassword('');
    setError(null);
    setPage(pages);
    setFilePages(Object.fromEntries((request.files ?? []).filter((f) => f.kind === 'sign').map((f) => [f.id, f.page_count || 1])));
    if (signing) approvalsApi.signature().then((s) => setHasSignature(s.has_signature)).catch(() => setHasSignature(null));
  }, [action, signing, pages]);

  if (!action) return null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated =
        action === 'deferred'
          ? await approvalsApi.defer(request.id, note)
          : await approvalsApi.decide(request.id, {
              decision: action,
              note,
              ...(signing
                ? { password, page, ...(signFiles.length ? { files: signFiles.map((f) => ({ id: f.id, page: filePages[f.id] ?? (f.page_count || 1) })) } : {}) }
                : {}),
            });
      onDone(updated);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const noteLabel =
    action === 'returned'
      ? 'ما المطلوب تعديله؟ (يظهر لمقدّم الطلب)'
      : action === 'rejected'
        ? 'سبب الرفض (اختياري)'
        : action === 'deferred'
          ? 'سبب التأجيل أو موعد البتّ (اختياري)'
          : 'ملاحظة (اختياري)';

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <Pressable style={{ flex: 1 }} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.grabber} />
          <T style={styles.sheetTitle}>{early && action !== 'deferred' ? `${ACTION_TITLES[action]} مباشرة` : ACTION_TITLES[action]}</T>
          {early && <T style={styles.meta}>دون انتظار المدير المباشر — تُتخطى خطوته.</T>}

          {signing && hasSignature === false && (
            <>
              <T style={styles.label}>ارسم توقيعك مرة واحدة — يُحفظ لحسابك ويُختم على الطلبات التي تعتمدها</T>
              <SignaturePad onSaved={() => setHasSignature(true)} />
            </>
          )}
          {signing && hasSignature !== false && (
            <>
              <T style={styles.label}>الصفحة التي يُختم عليها توقيعك</T>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, flexDirection: row }}>
                {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                  <Pressable key={n} onPress={() => setPage(n)} style={[styles.page, page === n && styles.pageActive]}>
                    <Text style={[styles.pageText, page === n && { color: '#fff' }]}>{n}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              {signFiles.map((f) => (
                <View key={f.id} style={{ gap: 6 }}>
                  <T style={styles.label} numberOfLines={1}>
                    الصفحة في «{f.source_file.name}»
                  </T>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, flexDirection: row }}>
                    {Array.from({ length: f.page_count || 1 }, (_, i) => i + 1).map((n) => {
                      const on = (filePages[f.id] ?? (f.page_count || 1)) === n;
                      return (
                        <Pressable key={n} onPress={() => setFilePages((m) => ({ ...m, [f.id]: n }))} style={[styles.page, on && styles.pageActive]}>
                          <Text style={[styles.pageText, on && { color: '#fff' }]}>{n}</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>
              ))}
              <Field icon="lock-closed-outline" placeholder="كلمة المرور للتأكيد" secure value={password} onChangeText={setPassword} />
            </>
          )}

          <T style={styles.label}>{noteLabel}</T>
          <TextInput
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={1000}
            style={[styles.noteInput, textRight]}
            placeholderTextColor={colors.textMuted}
            textAlignVertical="top"
          />
          <ErrorBox message={error} />
          <Button
            title={signing ? 'توقيع واعتماد' : action === 'deferred' ? 'تأجيل' : 'تأكيد'}
            variant={action === 'rejected' ? 'danger' : 'primary'}
            loading={busy}
            disabled={(signing && (!password || hasSignature === false)) || (action === 'returned' && !note.trim())}
            onPress={submit}
          />
          <Button title="تراجع" variant="plain" onPress={onClose} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 24, fontWeight: '800', lineHeight: 32 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  notice: { gap: 10, alignItems: 'center', backgroundColor: colors.goldSoft, padding: 14, borderRadius: radius.md },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  section: { fontWeight: '800', fontSize: font.body },
  step: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 12 },
  note: { fontSize: font.small, color: colors.textSoft, fontStyle: 'italic' },
  file: { alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 10,
    backgroundColor: 'rgba(255,255,255,0.97)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 20, gap: 12 },
  grabber: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: colors.border, marginBottom: 4 },
  sheetTitle: { fontSize: 20, fontWeight: '800' },
  label: { fontSize: font.small, color: colors.textSoft, fontWeight: '600' },
  page: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  pageActive: { backgroundColor: colors.navyFill, borderColor: colors.navy },
  pageText: { fontSize: 16, fontWeight: '700', color: colors.text },
  modeChip: { flex: 1, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.chip },
  modeText: { fontSize: font.small, fontWeight: '700', color: colors.textSoft },
  noteInput: {
    minHeight: 80,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 12,
    fontSize: font.body,
    color: colors.text,
  },
});
