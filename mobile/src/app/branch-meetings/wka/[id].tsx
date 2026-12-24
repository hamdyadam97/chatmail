/**
 * تقييم شهر لفرع (معيار WKA): «لماذا X؟»، وكل قسم ببنوده — مدير الفرع يدخل
 * الأرقام ويصوّر كشف الإثبات، والتنفيذي يحدد المتوقع — والزيارات الإشرافية
 * (التنفيذي أو مكتبه يحدد الزيارة ويسجّل محضرها، ومدير الفرع يرد)، و«لا ينطبق»
 * للتنفيذي، وتوقيع التعهد بكلمة المرور وإعادة الفتح.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Text, TextInput } from '@/components/Text';
import { Button, ErrorBox, Field, Header, Loading, T } from '@/components/ui';
import { Choice, lossText, ScoreTile, toneOf, TrialChip } from '@/components/wka';
import { errorText } from '@/lib/api';
import { openAttachment } from '@/lib/files';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import { pickFile, type LocalFile } from '@/lib/upload';
import { isNode, monthLabel, pctText, wkaApi, type WkaLine, type WkaMonth, type WkaNode, type WkaSection, type WkaVisit } from '@/lib/wka';

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const HINT: Partial<Record<WkaLine['kind'], (l: WkaLine) => string>> = {
  target: () => 'الفعلي',
  low: () => 'الفعلي',
  std: (l) => `الفعلي · المعيار ${NUM.format(l.std ?? 0)}`,
  share: () => 'العدد',
  score: (l) => `الدرجة من ${NUM.format(l.std ?? 0)}`,
  late: () => 'أيام التأخير',
  count: () => 'العدد',
  info: () => 'العدد',
};

type Drafts = { values: Record<string, string>; targets: Record<string, string> };

/** «لا ينطبق»: التنفيذي يطلّع بند من حساب الفرع ده الشهر ده بس. */
const OffCtx = createContext<{ on: boolean; busy: boolean; toggle: (k: string) => void }>({ on: false, busy: false, toggle: () => undefined });

function OffToggle({ k, off }: { k: string; off: boolean }) {
  const ctl = useContext(OffCtx);
  if (!ctl.on) return null;
  return (
    <Pressable disabled={ctl.busy} hitSlop={6} onPress={() => ctl.toggle(k)} style={[styles.off, off && { backgroundColor: colors.chip }]}>
      <Text style={{ fontSize: font.tiny, color: off ? colors.text : colors.textMuted }}>{off ? 'رجّعه للحساب' : 'لا ينطبق'}</Text>
    </Pressable>
  );
}

function shown(v: number | null): string {
  return v === null ? '—' : NUM.format(v);
}

function Num({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <TextInput
      accessibilityLabel={label}
      value={value}
      onChangeText={onChange}
      keyboardType="decimal-pad"
      placeholder="—"
      placeholderTextColor={colors.textMuted}
      style={styles.num}
    />
  );
}

function LineRow({ line, w, drafts, setDraft }: { line: WkaLine; w: WkaMonth; drafts: Drafts; setDraft: (kind: keyof Drafts, k: string, v: string) => void }) {
  const input = w.can_edit && line.kind !== 'auto';
  const hasTarget = line.kind === 'target' || line.kind === 'low';
  const scored = !['count', 'info'].includes(line.kind);
  const value = drafts.values[line.key] ?? (line.value === null ? '' : String(line.value));
  const target = drafts.targets[line.key] ?? (line.target === null ? '' : String(line.target));
  return (
    <View style={[styles.line, line.status === 'off' && { opacity: 0.55 }]}>
      <View style={{ flexDirection: row, alignItems: 'flex-start', gap: 8 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <T style={{ fontSize: font.small }}>
            {line.label}
            {line.unit ? ` (${line.unit})` : ''}
          </T>
          {!!line.formula && <T style={[styles.tiny, line.status === 'blank' && { color: colors.danger }]}>{line.formula}</T>}
          {w.marketers?.[line.key] !== undefined && <T style={[styles.tiny, { color: colors.navy }]}>مجموع المسوقين الشهر ده: {NUM.format(w.marketers[line.key])}</T>}
        </View>
        {scored && (
          <View style={{ alignItems: 'center', minWidth: 54, gap: 2 }}>
            <T style={{ fontWeight: '700', color: toneOf(line.pct) }}>{pctText(line.pct)}</T>
            {!!lossText(line.loss) && <T style={[styles.tiny, { color: colors.danger }]}>{lossText(line.loss)}</T>}
            <OffToggle k={line.key} off={line.status === 'off'} />
          </View>
        )}
      </View>
      {line.status !== 'off' && (input || (hasTarget && (w.can_target || line.target !== null)) || (!input && line.kind !== 'auto')) && (
        <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          {line.kind !== 'auto' &&
            (input ? (
              <View style={styles.inputWrap}>
                <T style={styles.tiny}>{HINT[line.kind]?.(line)}</T>
                <Num value={value} onChange={(v) => setDraft('values', line.key, v)} label={`${line.label} — الفعلي`} />
              </View>
            ) : (
              <T style={styles.tiny}>
                {HINT[line.kind]?.(line)}: {shown(line.value)}
              </T>
            ))}
          {hasTarget &&
            (w.can_target ? (
              <View style={styles.inputWrap}>
                <T style={styles.tiny}>المتوقع</T>
                <Num value={target} onChange={(v) => setDraft('targets', line.key, v)} label={`${line.label} — المتوقع`} />
              </View>
            ) : (
              <T style={styles.tiny}>المتوقع: {shown(line.target)}</T>
            ))}
        </View>
      )}
    </View>
  );
}

function NodeBody({ node, w, drafts, setDraft, depth = 0 }: { node: WkaNode; w: WkaMonth; drafts: Drafts; setDraft: (kind: keyof Drafts, k: string, v: string) => void; depth?: number }) {
  return (
    <View style={{ gap: 2 }}>
      {node.children.map((c) =>
        isNode(c) ? (
          <View key={c.key} style={[styles.group, depth > 0 && { marginStart: 6 }, c.status === 'off' && { opacity: 0.6 }]}>
            <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
              <T style={{ flex: 1, fontWeight: '700', fontSize: font.small }}>{c.label}</T>
              {(c.weight ?? 0) > 0 && <OffToggle k={c.key} off={c.status === 'off'} />}
              <T style={{ fontWeight: '700', color: toneOf(c.pct) }}>{pctText(c.pct)}</T>
            </View>
            {!!c.note && <T style={styles.tiny}>{c.note}</T>}
            {c.status !== 'off' && <NodeBody node={c} w={w} drafts={drafts} setDraft={setDraft} depth={depth + 1} />}
          </View>
        ) : (
          <LineRow key={c.key} line={c} w={w} drafts={drafts} setDraft={setDraft} />
        ),
      )}
    </View>
  );
}

function Proofs({ w, section, onDone }: { w: WkaMonth; section: WkaSection; onDone: (next: WkaMonth) => void }) {
  const [busy, setBusy] = useState(false);
  const list = w.proofs[section] ?? [];
  const add = () =>
    pickFile(async (f) => {
      setBusy(true);
      try {
        onDone(await wkaApi.addProofs(w.id, section, [f]));
      } catch (err) {
        Alert.alert('تعذر الرفع', errorText(err));
      } finally {
        setBusy(false);
      }
    });
  const remove = (proofId: string, name: string) =>
    Alert.alert('حذف الملف', name, [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'حذف',
        style: 'destructive',
        onPress: async () => {
          try {
            onDone(await wkaApi.removeProof(w.id, proofId));
          } catch (err) {
            Alert.alert('تعذر الحذف', errorText(err));
          }
        },
      },
    ]);
  if (!list.length && !w.can_edit) return null;
  return (
    <View style={styles.proofs}>
      <T style={{ fontWeight: '700', fontSize: font.small }}>كشف الإثبات</T>
      {list.map((p) => (
        <View key={p.proof_id} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
          <Pressable style={{ flex: 1, flexDirection: row, alignItems: 'center', gap: 6 }} onPress={() => openAttachment(p).catch((e) => Alert.alert('تعذر الفتح', errorText(e)))}>
            <Ionicons name="document-attach-outline" size={18} color={colors.navy} />
            <Text style={{ color: colors.navy, flex: 1 }} numberOfLines={1}>
              {p.name}
            </Text>
          </Pressable>
          {w.can_edit && (
            <Pressable hitSlop={8} accessibilityLabel="حذف الملف" onPress={() => remove(p.proof_id, p.name)}>
              <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
            </Pressable>
          )}
        </View>
      ))}
      {w.can_edit && <Button title="صوّر أو ارفع كشف" icon="camera-outline" variant="secondary" onPress={add} loading={busy} />}
    </View>
  );
}

function SectionCard({ node, section, w, drafts, setDraft, onDone }: {
  node: WkaNode;
  section: WkaSection;
  w: WkaMonth;
  drafts: Drafts;
  setDraft: (kind: keyof Drafts, k: string, v: string) => void;
  onDone: (next: WkaMonth) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.card}>
      <Pressable onPress={() => setOpen((o) => !o)} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <Ionicons name={open ? 'chevron-down' : 'chevron-back'} size={18} color={colors.textMuted} />
        <T style={{ flex: 1, fontWeight: '800', fontSize: font.body }}>{node.label}</T>
        {section !== 'info' && (
          <View style={{ alignItems: 'center' }}>
            <T style={{ fontWeight: '800', color: toneOf(node.pct) }}>{pctText(node.pct)}</T>
            {!!lossText(node.loss) && <T style={[styles.tiny, { color: colors.danger }]}>{lossText(node.loss)}</T>}
          </View>
        )}
      </Pressable>
      {open && (
        <>
          {node.why && (
            <View style={styles.why}>
              <T style={{ fontWeight: '700', fontSize: font.small }}>لماذا {pctText(node.pct)}؟</T>
              <T style={styles.tiny}>{node.why.calc}</T>
              {node.why.top.length > 0 && <T style={styles.tiny}>أكثر ما خفضه: {node.why.top.map((t) => `${t.label} (${pctText(t.pct)})`).join('، ')}</T>}
            </View>
          )}
          <NodeBody node={node} w={w} drafts={drafts} setDraft={setDraft} />
          <Proofs w={w} section={section} onDone={onDone} />
        </>
      )}
    </View>
  );
}

function WhyCard({ w }: { w: WkaMonth }) {
  const s = w.explain.steps;
  const rows = [...s.sections, s.departments, s.visit, s.final];
  return (
    <View style={styles.card}>
      <T style={{ fontWeight: '800', fontSize: font.body }}>لماذا {pctText(w.final)}؟</T>
      {rows.map((r) => (
        <View key={r.key} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
          <T style={{ flex: 1, fontSize: font.small, fontWeight: r.key === 'final' ? '800' : '400' }}>{r.label}</T>
          <T style={{ fontWeight: '700', color: toneOf(r.pct) }}>{pctText(r.pct)}</T>
          <T style={[styles.tiny, { minWidth: 46, color: colors.danger }]}>{lossText(r.loss)}</T>
        </View>
      ))}
      {w.explain.reasons.length > 0 && (
        <View style={{ gap: 2, marginTop: 4 }}>
          <T style={{ fontWeight: '700', fontSize: font.small }}>أكثر الأسباب اللي نزّلت التقييم</T>
          {w.explain.reasons.slice(0, 5).map((r) => (
            <T key={r.key} style={styles.tiny}>
              • {r.label} ({r.path}) — {pctText(r.pct)}، خصم {r.loss.toFixed(2)}
            </T>
          ))}
        </View>
      )}
    </View>
  );
}

const WHEN = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' });
const HOURS = [9, 10, 11, 12, 13, 14, 15, 16];

function pad(n: number) {
  return String(n).padStart(2, '0');
}

/** يوم الزيارة جوه شهر التقييم: النهارده لو في الشهر، وإلا أول يوم فيه. */
function firstDay(month: string): number {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}` === month ? now.getDate() : 1;
}

function ScheduleVisit({ w, onDone }: { w: WkaMonth; onDone: (next: WkaMonth) => void }) {
  const [y, m] = w.month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(() => firstDay(w.month));
  const [hour, setHour] = useState(10);
  const [mode, setMode] = useState<WkaVisit['mode']>('in_person');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return <Button title="تحديد زيارة" icon="calendar-outline" variant="secondary" onPress={() => setOpen(true)} />;
  const when = new Date(y, m - 1, day, hour, 0);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await wkaApi.scheduleVisit(w.id, { at: when.toISOString(), mode, link: mode === 'remote' ? link.trim() : '' }));
      setOpen(false);
      setLink('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.panel}>
      <T style={{ fontWeight: '700' }}>زيارة جديدة</T>
      <View style={{ flexDirection: row, alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <Pressable hitSlop={10} accessibilityLabel="اليوم السابق" disabled={day <= 1} onPress={() => setDay((d) => d - 1)}>
          <Ionicons name="chevron-forward" size={22} color={day <= 1 ? colors.border : colors.navy} />
        </Pressable>
        <T style={{ fontWeight: '700', minWidth: 150, textAlign: 'center' }}>
          {new Intl.DateTimeFormat('ar', { weekday: 'long', day: 'numeric', month: 'long' }).format(when)}
        </T>
        <Pressable hitSlop={10} accessibilityLabel="اليوم التالي" disabled={day >= last} onPress={() => setDay((d) => d + 1)}>
          <Ionicons name="chevron-back" size={22} color={day >= last ? colors.border : colors.navy} />
        </Pressable>
      </View>
      <View style={styles.wrap}>
        {HOURS.map((h) => (
          <Choice key={h} label={new Intl.DateTimeFormat('ar', { hour: 'numeric' }).format(new Date(y, m - 1, day, h))} on={hour === h} onPress={() => setHour(h)} />
        ))}
      </View>
      <View style={styles.wrap}>
        <Choice label="حضوري في الفرع" on={mode === 'in_person'} onPress={() => setMode('in_person')} />
        <Choice label="عن بُعد" on={mode === 'remote'} onPress={() => setMode('remote')} />
      </View>
      {mode === 'remote' && (
        <Field placeholder="رابط الاجتماع https://… (اختياري)" value={link} onChangeText={setLink} autoCapitalize="none" keyboardType="url" maxLength={500} />
      )}
      <ErrorBox message={error} />
      <View style={{ flexDirection: row, gap: 8 }}>
        <Button title="حفظ وإبلاغ الفرع" onPress={save} loading={busy} style={{ flex: 1 }} />
        <Button title="إلغاء" variant="secondary" onPress={() => setOpen(false)} />
      </View>
    </View>
  );
}

function RecordVisit({ v, onDone, onClose }: { v: WkaVisit; onDone: (next: WkaMonth) => void; onClose: () => void }) {
  const [minutes, setMinutes] = useState(v.minutes);
  const [score, setScore] = useState(v.score === null ? '' : String(v.score));
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasMinutes = !!minutes.trim() || files.length > 0 || !!v.minutes_file;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await wkaApi.recordVisit(v.id, minutes.trim(), score.trim(), files));
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.panel}>
      <T style={{ fontWeight: '700' }}>{v.status === 'recorded' ? 'تعديل المحضر' : 'تسجيل محضر الزيارة'}</T>
      <View style={styles.inputWrap}>
        <T style={styles.tiny}>تقييم الزيارة من 100</T>
        <Num value={score} onChange={setScore} label="تقييم الزيارة من 100" />
      </View>
      <Field placeholder="المحضر (أو ارفع صورته)" value={minutes} onChangeText={setMinutes} multiline maxLength={20000} style={{ minHeight: 90, textAlignVertical: 'top' }} />
      {files.map((f, i) => (
        <View key={`${f.uri}-${i}`} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
          <Ionicons name="document-attach-outline" size={18} color={colors.navy} />
          <T style={{ flex: 1 }} numberOfLines={1}>{f.name}</T>
          <Pressable hitSlop={8} accessibilityLabel="شيل الملف" onPress={() => setFiles((xs) => xs.filter((_, j) => j !== i))}>
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        </View>
      ))}
      {v.minutes_file && !files.length && <T style={styles.tiny}>الملف الحالي ({v.minutes_file.name}) بيفضل لو ما رفعتش جديد.</T>}
      <Button
        title={files.length ? 'صفحة كمان' : 'صوّر أو ارفع المحضر'}
        icon="camera-outline"
        variant="secondary"
        disabled={files.length >= 10}
        onPress={() => pickFile((f) => setFiles((xs) => [...xs, f]))}
      />
      {files.length > 1 && <T style={styles.tiny}>الصفحات هتتجمع في ملف PDF واحد.</T>}
      <ErrorBox message={error} />
      <View style={{ flexDirection: row, gap: 8 }}>
        <Button title="حفظ المحضر" icon="checkmark-circle-outline" disabled={!score.trim() || !hasMinutes} onPress={save} loading={busy} style={{ flex: 1 }} />
        <Button title="إلغاء" variant="secondary" onPress={onClose} />
      </View>
    </View>
  );
}

function VisitRow({ v, onDone }: { v: WkaVisit; onDone: (next: WkaMonth) => void }) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const respond = async (text: string) => {
    setBusy(true);
    try {
      onDone(await wkaApi.respondVisit(v.id, text));
      setComment('');
    } catch (err) {
      Alert.alert('تعذر الإرسال', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const cancel = () =>
    Alert.alert('إلغاء الزيارة', 'الفرع والإقليمي هيوصلهم إن الزيارة اتلغت.', [
      { text: 'رجوع', style: 'cancel' },
      {
        text: 'إلغاء الزيارة',
        style: 'destructive',
        onPress: () => wkaApi.cancelVisit(v.id).then(onDone).catch((err) => Alert.alert('تعذر الإلغاء', errorText(err))),
      },
    ]);
  const recorded = v.status === 'recorded';
  return (
    <View style={styles.visit}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <T style={{ fontSize: font.small, fontWeight: '700' }}>
            {WHEN.format(new Date(v.scheduled_at))} · {v.mode === 'remote' ? 'عن بُعد' : 'حضوري'}
          </T>
          <T style={styles.tiny}>
            {recorded
              ? `سجّل المحضر ${v.recorded_by?.full_name ?? ''}${v.on_behalf ? ' نيابةً عن المدير التنفيذي' : ''}`
              : 'مجدولة — لسه محضرها ما اتسجلش'}
          </T>
        </View>
        {recorded && <T style={{ fontSize: font.title, fontWeight: '800', color: toneOf(v.score) }}>{v.score ?? '—'}</T>}
      </View>
      {v.link.startsWith('https://') && (
        <Pressable onPress={() => Linking.openURL(v.link).catch(() => Alert.alert('تعذر فتح الرابط'))} style={{ flexDirection: row, alignItems: 'center', gap: 6 }}>
          <Ionicons name="videocam-outline" size={18} color={colors.navy} />
          <Text style={{ color: colors.navy }}>فتح رابط الاجتماع</Text>
        </Pressable>
      )}
      {recorded && (
        <>
          {!!v.minutes && <T style={styles.tiny}>{v.minutes}</T>}
          {v.minutes_file && (
            <Pressable onPress={() => openAttachment(v.minutes_file!).catch((e) => Alert.alert('تعذر الفتح', errorText(e)))}>
              <Text style={{ color: colors.navy }}>فتح المحضر ({v.minutes_file.name})</Text>
            </Pressable>
          )}
          {v.response === 'confirmed' && <T style={[styles.tiny, { color: colors.successText }]}>أكّد مدير الفرع المحضر.</T>}
          {v.response === 'commented' && <T style={styles.tiny}>تعليق مدير الفرع: {v.response_text}</T>}
        </>
      )}
      {recording ? (
        <RecordVisit v={v} onDone={onDone} onClose={() => setRecording(false)} />
      ) : (
        (v.can_record || v.can_cancel) && (
          <View style={{ flexDirection: row, gap: 8 }}>
            {v.can_record && (
              <Button title={recorded ? 'تعديل المحضر' : 'تسجيل المحضر'} icon="create-outline" onPress={() => setRecording(true)} style={{ flex: 1 }} />
            )}
            {v.can_cancel && <Button title="إلغاء الزيارة" variant="danger" onPress={cancel} />}
          </View>
        )
      )}
      {!recorded && !v.can_record && v.can_cancel && <T style={styles.tiny}>المحضر يتسجّل من يوم الزيارة.</T>}
      {v.can_respond && (
        <View style={{ gap: 8 }}>
          <Field placeholder="تعليق على المحضر (اختياري)" value={comment} onChangeText={setComment} multiline />
          <View style={{ flexDirection: row, gap: 8 }}>
            <Button title="تأكيد المحضر" onPress={() => respond('')} loading={busy} style={{ flex: 1 }} />
            <Button title="إرسال التعليق" variant="secondary" disabled={!comment.trim()} onPress={() => respond(comment.trim())} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </View>
  );
}

function Visits({ w, onDone }: { w: WkaMonth; onDone: (next: WkaMonth) => void }) {
  return (
    <View style={styles.card}>
      <T style={{ fontWeight: '800', fontSize: font.body }}>الزيارة الإشرافية</T>
      {!w.visits.length && <T style={styles.tiny}>لا زيارات هذا الشهر — النهائي = الأقسام وحدها.</T>}
      {w.visits.map((v) => (
        <VisitRow key={v.id} v={v} onDone={onDone} />
      ))}
      {w.can_schedule && <ScheduleVisit w={w} onDone={onDone} />}
    </View>
  );
}

function SubmitCard({ w, onDone, dirty }: { w: WkaMonth; onDone: (next: WkaMonth) => void; dirty: boolean }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState('');
  if (!w.submission && !w.can_submit && !w.submit_blockers.length) return null;
  const reopen = async () => {
    setBusy(true);
    try {
      onDone(await wkaApi.reopen(w.id, reason.trim()));
      setReopening(false);
      setReason('');
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    setBusy(true);
    try {
      onDone(await wkaApi.submit(w.id, password));
      setPassword('');
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.card}>
      <T style={{ fontWeight: '800', fontSize: font.body }}>التعهد وتسليم التقييم</T>
      {w.submission && (
        <>
          <T style={[styles.tiny, { color: w.locked ? colors.successText : colors.goldText }]}>
            {w.locked ? 'مسلَّم بالتعهد ومقفول' : `أعاد المدير التنفيذي فتحه: ${w.submission.reopen_reason}`}
          </T>
          <Button
            title={`فتح التقرير الموقّع${w.submission.version > 1 ? ` (نسخة ${w.submission.version})` : ''}`}
            icon="document-text-outline"
            variant="secondary"
            onPress={() => openAttachment(w.submission!.file).catch((e) => Alert.alert('تعذر الفتح', errorText(e)))}
          />
          {w.can_reopen &&
            (reopening ? (
              <View style={{ gap: 8 }}>
                <Field placeholder="سبب إعادة الفتح (مدير الفرع هيشوفه)" value={reason} onChangeText={setReason} multiline maxLength={2000} />
                <ErrorBox message={error} />
                <View style={{ flexDirection: row, gap: 8 }}>
                  <Button title="إعادة الفتح للتعديل" variant="danger" disabled={!reason.trim()} loading={busy} onPress={reopen} style={{ flex: 1 }} />
                  <Button title="رجوع" variant="secondary" onPress={() => setReopening(false)} />
                </View>
              </View>
            ) : (
              <Button title="إعادة فتح التقييم" icon="lock-open-outline" variant="plain" onPress={() => setReopening(true)} />
            ))}
        </>
      )}
      {w.can_submit ? (
        <View style={{ gap: 8 }}>
          <T style={[styles.tiny, { color: colors.text }]}>{w.pledge}</T>
          <Field placeholder="كلمة مرور حسابك" secure value={password} onChangeText={setPassword} autoCapitalize="none" />
          <ErrorBox message={dirty ? 'احفظ التعديلات الأول.' : error} />
          <Button title="توقيع التعهد وتسليم التقييم" icon="create-outline" disabled={!password || dirty} loading={busy} onPress={submit} />
          <T style={styles.tiny}>هيتعمل PDF بالتقييم والتعهد بتوقيعك، ويتبعت مراسلة للمدير التنفيذي ونسخة للإقليمي، والتقييم يتقفل.</T>
        </View>
      ) : (
        !w.locked && w.submit_blockers.map((b) => <T key={b} style={styles.tiny}>• {b}</T>)
      )}
    </View>
  );
}

export default function WkaMonthScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [w, setW] = useState<WkaMonth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({ values: {}, targets: {} });
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [offBusy, setOffBusy] = useState(false);
  const dirty = Object.keys(drafts.values).length + Object.keys(drafts.targets).length;

  const load = useCallback(async () => {
    try {
      setW(await wkaApi.get(id));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const setDraft = (kind: keyof Drafts, k: string, v: string) => setDrafts((d) => ({ ...d, [kind]: { ...d[kind], [k]: v } }));
  const clean = (d: Record<string, string>) =>
    Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.trim() === '' ? null : v.trim()]));
  const save = async () => {
    if (!w) return;
    setSaving(true);
    try {
      let next = w;
      if (Object.keys(drafts.values).length) next = await wkaApi.save(w.id, 'values', clean(drafts.values));
      if (Object.keys(drafts.targets).length) next = await wkaApi.save(w.id, 'targets', clean(drafts.targets));
      setW(next);
      setDrafts({ values: {}, targets: {} });
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setSaving(false);
    }
  };

  if (!w) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Header title="معيار WKA" back />
        {error ? <ErrorBox message={error} /> : <Loading />}
      </View>
    );
  }
  const offKeys: string[] = [];
  const walk = (n: WkaNode | WkaLine) => {
    if (n.status === 'off') offKeys.push(n.key);
    if (isNode(n)) n.children.forEach(walk);
  };
  walk(w.tree);
  const toggleOff = async (k: string) => {
    setOffBusy(true);
    try {
      setW(await wkaApi.setOff(w.id, offKeys.includes(k) ? offKeys.filter((x) => x !== k) : [...offKeys, k]));
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setOffBusy(false);
    }
  };
  const depts = w.tree.children.find((c) => c.key === 'depts');
  const sections = depts && isNode(depts) ? depts.children.filter(isNode) : [];
  return (
    <OffCtx.Provider value={{ on: w.can_target, busy: offBusy, toggle: (k) => void toggleOff(k) }}>
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title={`${w.branch.name} — ${monthLabel(w.month)}`} back large={false} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: dirty ? 100 : 32 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        {w.trial && <TrialChip />}
        <View style={{ flexDirection: row, gap: 8 }}>
          <ScoreTile label="النهائي" value={w.final} note={w.no_visit ? 'بدون زيارة' : undefined} />
          <ScoreTile label="الأقسام" value={w.departments} />
          <ScoreTile label="الزيارة" value={w.visit} />
        </View>
        {w.can_target && <T style={styles.tiny}>«لا ينطبق» بتطلّع البند من حساب الفرع ده الشهر ده بس.</T>}
        <T style={styles.tiny}>
          الأرقام المُدخلة {w.filled} من {w.expected}
          {w.can_edit ? ` · التعديل متاح لحد ${w.editable_until}` : w.locked ? ' · مقفول بالتعهد' : ''}
        </T>
        <WhyCard w={w} />
        <SectionCard node={w.info} section="info" w={w} drafts={drafts} setDraft={setDraft} onDone={setW} />
        {sections.map((n) => (
          <SectionCard key={n.key} node={n} section={n.key as WkaSection} w={w} drafts={drafts} setDraft={setDraft} onDone={setW} />
        ))}
        <Visits w={w} onDone={setW} />
        <SubmitCard w={w} onDone={setW} dirty={dirty > 0} />
      </ScrollView>
      {dirty > 0 && (
        <View style={styles.saveBar}>
          <Button title={`حفظ التعديلات (${dirty})`} icon="save-outline" onPress={save} loading={saving} style={{ flex: 1 }} />
          <Button title="تراجع" variant="secondary" onPress={() => setDrafts({ values: {}, targets: {} })} />
        </View>
      )}
    </KeyboardAvoidingView>
    </OffCtx.Provider>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 8 },
  tiny: { fontSize: font.tiny, color: colors.textMuted },
  line: { paddingVertical: 8, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  group: { marginTop: 8, padding: 10, gap: 4, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  why: { backgroundColor: colors.goldSoft, borderRadius: radius.md, padding: 10, gap: 4 },
  inputWrap: { flexDirection: row, alignItems: 'center', gap: 6 },
  num: {
    ...textRight,
    textAlign: 'center',
    minWidth: 96,
    height: 38,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    color: colors.text,
    backgroundColor: colors.bg,
  },
  proofs: { marginTop: 6, gap: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  panel: { gap: 8, padding: 10, borderRadius: radius.md, backgroundColor: colors.bg },
  wrap: { flexDirection: row, flexWrap: 'wrap', gap: 6 },
  off: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  visit: { gap: 4, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  saveBar: {
    position: 'absolute',
    start: 0,
    end: 0,
    bottom: 0,
    flexDirection: row,
    gap: 8,
    padding: 12,
    paddingBottom: 24,
    backgroundColor: colors.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
});
