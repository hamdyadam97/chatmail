/** «إرفاق ملف» في خانة تقرير القسم (2026-12-29): الملف بيترفع مختوم وبيتربط بالخانة لما التقرير يتحفظ. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { T, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { openAttachment } from '@/lib/files';
import { colors, font, radius, row } from '@/lib/theme';
import type { AttachmentMeta } from '@/lib/types';
import { pickFile, uploadAttachment } from '@/lib/upload';

export type AttachMode = 'none' | 'optional' | 'required';
export const MAX_BOX_FILES = 5;

/** ملف بيتفتح بالضغط، ومعاه زرار شيل وهو بيتكتب. */
export function BoxFileRow({ meta, onRemove }: { meta: AttachmentMeta; onRemove?: () => void }) {
  return (
    <View style={[styles.file, { flexDirection: row }]}>
      <Pressable
        onPress={() => {
          tap();
          void openAttachment(meta).catch((err) => Alert.alert('تعذر فتح الملف', errorText(err)));
        }}
        style={{ flex: 1, flexDirection: row, alignItems: 'center', gap: 8 }}
      >
        <Ionicons name="document-attach-outline" size={18} color={colors.navy} />
        <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
          {meta.name}
        </T>
      </Pressable>
      {onRemove && (
        <Pressable accessibilityLabel={`شيل ${meta.name}`} onPress={onRemove} hitSlop={8}>
          <Ionicons name="close" size={18} color={colors.textMuted} />
        </Pressable>
      )}
    </View>
  );
}

/** ملفات خانة وهي بتتكتب: المحفوظة والجديدة، و«إرفاق ملف أو صورة». */
export function BoxFilesEditor({
  attach,
  files,
  onChange,
  onBusy,
}: {
  attach: AttachMode;
  files: AttachmentMeta[];
  onChange: (files: AttachmentMeta[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [uploading, setUploading] = useState(false);
  if (attach === 'none' && !files.length) return null;
  const add = () =>
    pickFile(async (f) => {
      setUploading(true);
      onBusy(true);
      try {
        onChange([...files, await uploadAttachment(f)]);
      } catch (err) {
        Alert.alert('تعذر رفع الملف', errorText(err));
      } finally {
        setUploading(false);
        onBusy(false);
      }
    });
  return (
    <View style={{ gap: 6 }}>
      {files.map((m) => (
        <BoxFileRow key={m.id} meta={m} onRemove={() => onChange(files.filter((x) => x.id !== m.id))} />
      ))}
      {attach !== 'none' && files.length < MAX_BOX_FILES && (
        <Pressable onPress={add} disabled={uploading} style={[styles.add, { flexDirection: row }]}>
          {uploading ? <ActivityIndicator size="small" color={colors.navy} /> : <Ionicons name="attach-outline" size={18} color={colors.navy} />}
          <T style={{ color: colors.navy, fontSize: font.small, fontWeight: '700' }}>
            {uploading ? 'بيترفع…' : 'إرفاق ملف أو صورة'}
            {attach === 'required' && !files.length ? ' (مطلوب)' : ''}
          </T>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  file: { alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: colors.card },
  add: { alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 4 },
});
