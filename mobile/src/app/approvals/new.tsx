/** «طلب جديد» من الموبايل: النوع، العنوان، وملف الطلب أو أكثر (تصوير الورقة، صور، أو PDF).
 * أكثر من ملف: «طلب واحد بمرفقاته» (كل ملف للتوقيع أو للاطلاع) أو «كل ملف طلب منفصل». */
import Ionicons from '@expo/vector-icons/Ionicons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '@/components/Text';

import { Button, ErrorBox, Field, Header, Loading, T, success, tap, type IconName } from '@/components/ui';
import { errorText } from '@/lib/api';
import { approvalsApi, fileRequest, type FileKind, type RequestType } from '@/lib/approvals';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import type { DirectoryUser } from '@/lib/types';
import { PeoplePicker } from '@/components/PeoplePicker';

interface Picked {
  key: number;
  uri: string;
  name: string;
  mime: string;
  image: boolean;
  kind: FileKind;
  title: string;
}

const MAX_FILES = 10;
let pickedKey = 0;

export default function NewRequestScreen() {
  const [types, setTypes] = useState<RequestType[] | null>(null);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<Picked[]>([]);
  const [split, setSplit] = useState(false);
  const [deliverTo, setDeliverTo] = useState<DirectoryUser[]>([]);
  const [watchers, setWatchers] = useState<DirectoryUser[]>([]);
  // «معتمد وموقّع مسبقًا»: من وقّعه — يذهب للمنفّذ مباشرة.
  const [presigned, setPresigned] = useState(false);
  const [signer, setSigner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    approvalsApi
      .types()
      .then((t) => {
        setTypes(t);
        if (t.length === 1) setTypeId(t[0].id);
      })
      .catch((err) => {
        setTypes([]);
        setError(errorText(err));
      });
  }, []);

  const add = (picked: Omit<Picked, 'key' | 'kind' | 'title'>[]) =>
    setFiles((xs) => [...xs, ...picked.map((p) => ({ ...p, key: ++pickedKey, kind: 'sign' as FileKind, title: '' }))].slice(0, MAX_FILES));
  const fromImage = (asset: ImagePicker.ImagePickerAsset) => ({
    uri: asset.uri,
    name: asset.fileName || 'طلب.jpg',
    mime: asset.mimeType || 'image/jpeg',
    image: true,
  });

  const camera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return setError('اسمح للتطبيق باستخدام الكاميرا من إعدادات الهاتف.');
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: 'images', quality: 0.7 });
    if (!r.canceled && r.assets[0]) add([fromImage(r.assets[0])]);
  };
  const gallery = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: 'images',
      quality: 0.7,
      allowsMultipleSelection: true,
      selectionLimit: MAX_FILES - files.length,
    });
    if (!r.canceled) add(r.assets.map(fromImage));
  };
  const pdf = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true, multiple: true });
    if (!r.canceled) {
      add(r.assets.map((a) => ({ uri: a.uri, name: a.name || 'طلب.pdf', mime: a.mimeType || 'application/pdf', image: false })));
    }
  };
  const setOne = (key: number, patch: Partial<Picked>) => setFiles((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const chosen = types?.find((t) => t.id === typeId);
  const signers = chosen?.presigned_signers ?? [];
  const isPresigned = presigned && signers.length > 0;
  const many = files.length > 1;
  const splitting = many && split;
  const noSignFile = many && !splitting && !isPresigned && !files.some((f) => f.kind === 'sign');

  const submit = async () => {
    if (!typeId || !files.length || noSignFile || (isPresigned && !signer)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fileRequest({
        workflowId: typeId,
        title: title.trim(),
        note: note.trim(),
        files: files.map((f) => ({ file: f, kind: splitting ? 'sign' : f.kind, title: f.title.trim() })),
        split: splitting,
        watchers: watchers.map((u) => String(u.id)),
        ...(isPresigned ? { presignedBy: signer } : { deliverTo: deliverTo.map((u) => String(u.id)) }),
      });
      success();
      // «كل ملف طلب منفصل»: الطلبات كلها في قائمة الموافقات.
      if ('requests' in res) router.back();
      else router.replace(`/approvals/${res.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (types === null) {
    return (
      <View style={{ flex: 1 }}>
        <Header title="طلب جديد" back />
        <Loading />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title="طلب جديد" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <T style={styles.label}>نوع الطلب</T>
        {types.length === 0 ? (
          <ErrorBox message="لا توجد أنواع طلبات متاحة لك — راجع مدير النظام." />
        ) : (
          <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
            {types.map((t) => (
              <Pressable
                key={t.id}
                onPress={() => {
                  tap();
                  setTypeId(t.id);
                  setSigner(null);
                }}
                style={[styles.type, typeId === t.id && styles.typeActive]}
              >
                <Text style={[styles.typeText, typeId === t.id && { color: '#fff' }]}>{t.name}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {signers.length > 0 && (
          <>
            <T style={styles.label}>حالة الطلب</T>
            <View style={{ gap: 8 }}>
              <Choice active={!presigned} label="يحتاج اعتماد — يوقّع المعتمدون على الملف" onPress={() => setPresigned(false)} />
              <Choice
                active={presigned}
                label={`معتمد وموقّع مسبقًا — يذهب إلى ${chosen?.executor?.full_name ?? 'المنفّذ'} مباشرة`}
                onPress={() => setPresigned(true)}
              />
            </View>
            {presigned && (
              <>
                <T style={styles.label}>من وقّعه؟</T>
                <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
                  {signers.map((u) => (
                    <Pressable
                      key={u.id}
                      onPress={() => {
                        tap();
                        setSigner(u.id);
                      }}
                      style={[styles.type, signer === u.id && styles.typeActive]}
                    >
                      <Text style={[styles.typeText, signer === u.id && { color: '#fff' }]}>{u.full_name}</Text>
                    </Pressable>
                  ))}
                </View>
                <T style={{ fontSize: font.tiny + 1, color: colors.goldText, lineHeight: 19 }}>
                  يصله إشعار بأن الطلب رُفع على أنه موقّع منه، ويستطيع أن يرد «لم أوقّعه» فيتوقف الطلب. صوّر الورقة والتوقيع ظاهر.
                </T>
              </>
            )}
          </>
        )}

        {chosen && !isPresigned && <ChainBox type={chosen} />}

        <T style={styles.label}>عنوان الطلب</T>
        <Field placeholder="مثال: إجازة اضطرارية يومين" value={title} onChangeText={setTitle} maxLength={200} />

        <T style={styles.label}>{files.length ? `ملفات الطلب (${files.length})` : 'ملف الطلب'}</T>
        {files.map((file, i) => (
          <View key={file.key} style={[styles.picked, { gap: 8 }]}>
            <View style={{ flexDirection: row, alignItems: 'center', gap: 12 }}>
              {file.image ? (
                <Image source={{ uri: file.uri }} style={styles.thumb} />
              ) : (
                <View style={[styles.thumb, { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.navySoft }]}>
                  <Ionicons name="document-text" size={30} color={colors.navy} />
                </View>
              )}
              <T style={{ flex: 1, fontSize: font.small }} numberOfLines={2}>
                {file.name}
              </T>
              <Pressable hitSlop={10} onPress={() => setFiles((xs) => xs.filter((x) => x.key !== file.key))}>
                <Ionicons name="close-circle" size={24} color={colors.textMuted} />
              </Pressable>
            </View>
            {many && !splitting && !isPresigned && (
              <View style={{ flexDirection: row, gap: 8 }}>
                <Toggle active={file.kind === 'sign'} label="للتوقيع" onPress={() => setOne(file.key, { kind: 'sign' })} />
                <Toggle active={file.kind === 'view'} label="للاطلاع فقط" onPress={() => setOne(file.key, { kind: 'view' })} />
              </View>
            )}
            {splitting && (
              <Field
                placeholder={title.trim() || `عنوان الطلب ${i + 1}`}
                value={file.title}
                onChangeText={(t) => setOne(file.key, { title: t })}
                maxLength={200}
              />
            )}
          </View>
        ))}
        {files.length < MAX_FILES && (
          <View style={{ flexDirection: row, gap: 10 }}>
            <Source icon="camera-outline" label={files.length ? 'تصوير آخر' : 'تصوير الورقة'} onPress={camera} />
            <Source icon="images-outline" label="من الصور" onPress={gallery} />
            <Source icon="document-outline" label="ملف PDF" onPress={pdf} />
          </View>
        )}
        {many && (
          <>
            <T style={styles.label}>{files.length} ملفات — كيف تُقدَّم؟</T>
            <View style={{ gap: 8 }}>
              <Choice active={!split} label="طلب واحد بمرفقاته — قرار واحد على الكل، وتحدد كل ملف للتوقيع أو للاطلاع" onPress={() => setSplit(false)} />
              <Choice active={split} label="كل ملف طلب منفصل — طلب لكل ملف بنفس الضغطة، وكل طلب يأخذ قراره وحده" onPress={() => setSplit(true)} />
            </View>
          </>
        )}
        {noSignFile && <ErrorBox message="حدّد ملفًا واحدًا على الأقل «للتوقيع»." />}

        <T style={styles.label}>نسخة للعلم (اختياري)</T>
        <T style={{ fontSize: font.tiny + 1, color: colors.textMuted, lineHeight: 19 }}>
          يصلهم الطلب من الآن ويتابعون أين وصل، ويُبلَّغون بالنتيجة. لا يعتمدون ولا يرفضون.
        </T>
        <PeoplePicker value={watchers} onChange={setWatchers} />

        {!isPresigned && (
          <>
            <T style={styles.label}>يُرسل بعد الاعتماد إلى (اختياري)</T>
            <T style={{ fontSize: font.tiny + 1, color: colors.textMuted, lineHeight: 19 }}>
              لخطاب موجّه لأشخاص: بعد اعتماده يصلهم الملف الموقّع باسم آخر معتمد، وأنت نسخة. لا يُرسل إن رُفض.
            </T>
            <PeoplePicker value={deliverTo} onChange={setDeliverTo} />
          </>
        )}

        <T style={styles.label}>ملاحظة (اختياري)</T>
        <TextInput value={note} onChangeText={setNote} multiline maxLength={1000} style={[styles.note, textRight]} textAlignVertical="top" />

        <ErrorBox message={error} />
        <Button
          title={splitting ? `تقديم ${files.length} طلبات` : isPresigned ? 'رفع للتنفيذ' : 'تقديم الطلب'}
          icon="paper-plane-outline"
          loading={busy}
          disabled={!typeId || !files.length || noSignFile || !title.trim() || (isPresigned && !signer) || (!isPresigned && !!chosen?.chain_error)}
          onPress={submit}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** «مسار الاعتماد»: من سيعتمد الطلب بالاسم وبالترتيب قبل رفعه، ومن ينفّذه ومن يصله للعلم. */
function ChainBox({ type }: { type: RequestType }) {
  if (type.chain_error) return <ErrorBox message={type.chain_error} />;
  const observers = type.observers ?? [];
  return (
    <View style={styles.chain}>
      <T style={{ fontSize: font.small, fontWeight: '700', color: colors.text }}>مسار الاعتماد — بهذا الترتيب</T>
      {(type.chain ?? []).map((step) => (
        <View key={step.step_order} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
          <View style={styles.chainNum}>
            <Text style={{ fontSize: font.tiny, fontWeight: '700', color: colors.navy }}>{step.step_order}</Text>
          </View>
          <T style={{ flex: 1, fontSize: font.small }}>
            {step.people.map((p) => p.full_name).join(step.type === 'all' ? ' و' : ' أو ')}
            {step.people.length > 1 ? (step.type === 'all' ? ' (يوقّعون جميعًا)' : ' (يكفي أحدهم)') : ''}
          </T>
        </View>
      ))}
      {!!type.executor && (
        <T style={{ fontSize: font.tiny + 1, color: colors.textMuted }}>ينفّذه بعد الاعتماد: {type.executor.full_name}</T>
      )}
      {observers.length > 0 && (
        <T style={{ fontSize: font.tiny + 1, color: colors.textMuted }}>
          للعلم تلقائيًا: {observers.map((p) => p.full_name).join('، ')}
        </T>
      )}
    </View>
  );
}

function Choice({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        tap();
        onPress();
      }}
      style={[styles.choice, { flexDirection: row }, active && { borderColor: colors.navy, backgroundColor: colors.navySoft }]}
    >
      <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={20} color={active ? colors.navy : colors.textMuted} />
      <T style={{ flex: 1, fontSize: font.small }}>{label}</T>
    </Pressable>
  );
}

function Toggle({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        tap();
        onPress();
      }}
      style={[styles.toggle, active && styles.typeActive]}
    >
      <Text style={[styles.toggleText, active && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

function Source({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        tap();
        onPress();
      }}
      style={({ pressed }) => [styles.source, pressed && { backgroundColor: colors.navySoft }]}
    >
      <Ionicons name={icon} size={28} color={colors.navy} />
      <Text style={styles.sourceText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: font.small, color: colors.textSoft, fontWeight: '700', marginBottom: -4 },
  type: { paddingHorizontal: 16, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, justifyContent: 'center' },
  typeActive: { backgroundColor: colors.navyFill, borderColor: colors.navy },
  typeText: { fontSize: font.small, fontWeight: '700', color: colors.text },
  source: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
    paddingVertical: 18,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.navy,
    backgroundColor: colors.card,
  },
  chain: { gap: 8, padding: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  chainNum: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center' },
  choice: { alignItems: 'center', gap: 10, padding: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  sourceText: { fontSize: font.tiny + 1, fontWeight: '700', color: colors.navy },
  picked: { backgroundColor: colors.card, borderRadius: radius.md, padding: 10 },
  toggle: { paddingHorizontal: 14, height: 34, borderRadius: 17, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, justifyContent: 'center' },
  toggleText: { fontSize: font.tiny + 1, fontWeight: '700', color: colors.text },
  thumb: { width: 56, height: 72, borderRadius: 8 },
  note: { minHeight: 90, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: 12, fontSize: font.body, color: colors.text },
});
