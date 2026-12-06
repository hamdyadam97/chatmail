/** الموافقات: بانتظار قراري / للتنفيذ (المنفّذ) / طلباتي / وصلتني، وزر «طلب جديد». */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '@/components/Text';

import { StatusChip } from '@/components/approvals';
import { Avatar, Empty, Header, Loading, T, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import {
  approvalsApi,
  requestTitle,
  type ApprovalRequest,
  type AuditStage,
  type Box,
  type ExecutorStage,
  type ExecutorSummary,
} from '@/lib/approvals';
import { shortDate } from '@/lib/format';
import { colors, font, row, textRight } from '@/lib/theme';

const BOXES: { key: Box; label: string }[] = [
  { key: 'pending_mine', label: 'بانتظار قراري' },
  { key: 'requested_by_me', label: 'طلباتي' },
  { key: 'received', label: 'وصلتني' },
  { key: 'watching', label: 'للعلم' },
];

type ExecFilter = 'all' | 'waiting' | 'done';

/** أين الطلب الآن (للمنفّذ) — الخادم يحدده ويصفّي به. */
const STAGES: [ExecutorStage, string][] = [
  ['mine', 'في خطوتي'],
  ['approvers', 'عند المعتمدين'],
  ['waiting', 'بانتظار التنفيذ'],
  ['done', 'منفَّذ'],
  ['closed', 'مرفوض / معاد'],
];
function waitingOn(r: ApprovalRequest): string {
  const step = r.steps.find((s) => s.status === 'active');
  return (step?.approvers ?? []).filter((a) => !a.decision).map((a) => a.user.full_name).join(' أو ');
}

export default function ApprovalsScreen() {
  const [box, setBox] = useState<Box>('pending_mine');
  const [items, setItems] = useState<ApprovalRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // المنفّذ (مثل المحاسب): تبويب «للتنفيذ» بفلتر المرحلة ومقدّم الطلب والبحث.
  const [summary, setSummary] = useState<ExecutorSummary | null>(null);
  const [execFilter, setExecFilter] = useState<ExecFilter>('all');
  const [stage, setStage] = useState<ExecutorStage | 'all' | null>(null);
  const [requester, setRequester] = useState<{ id: string; full_name: string } | null>(null);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(false);
  const activeStage = stage ?? (summary && summary.counts.waiting > 0 ? 'waiting' : 'all');
  // المدقق: تبويب «للتدقيق» بمراحله.
  const [audit, setAudit] = useState<{ is_auditor: boolean; total: number; counts: Record<AuditStage, number> } | null>(null);
  const [auditStage, setAuditStage] = useState<AuditStage>('waiting');

  const load = useCallback(
    async (which: Box) => {
      let s = summary;
      try {
        s = await approvalsApi.executorSummary();
        setSummary(s);
      } catch {
        /* التبويب اختياري */
      }
      approvalsApi.auditSummary().then(setAudit).catch(() => undefined);
      try {
        if (which === 'auditor') {
          setItems(await approvalsApi.auditList(auditStage));
        } else if (which === 'executor') {
          const st = stage ?? (s && s.counts.waiting > 0 ? 'waiting' : 'all');
          const res = await approvalsApi.executorList({ stage: st === 'all' ? '' : st, requester: requester?.id ?? '', q: query });
          setItems(res.results);
        } else {
          setItems(await approvalsApi.list(which));
        }
        setError(null);
      } catch (err) {
        setError(errorText(err));
        setItems((p) => p ?? []);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stage, requester, query, auditStage],
  );

  useFocusEffect(
    useCallback(() => {
      void load(box);
    }, [load, box]),
  );

  const isExecutor = (summary?.total ?? 0) > 0;
  const toExecute = summary?.counts.waiting ?? 0;
  const isAuditor = !!audit && (audit.is_auditor || audit.total > 0);
  const toAudit = audit?.counts.waiting ?? 0;
  const boxes: { key: Box; label: string }[] = [
    BOXES[0],
    ...(isExecutor ? [{ key: 'executor' as Box, label: toExecute ? `للتنفيذ (${toExecute})` : 'للتنفيذ' }] : []),
    ...(isAuditor ? [{ key: 'auditor' as Box, label: toAudit ? `للتدقيق (${toAudit})` : 'للتدقيق' }] : []),
    ...BOXES.slice(1),
  ];
  const filterable = (box === 'requested_by_me' || box === 'received') && (items ?? []).some((r) => r.executor);
  const shown =
    box === 'executor' || !filterable || execFilter === 'all'
      ? items
      : (items ?? []).filter((r) => r.executor && (execFilter === 'done' ? r.status === 'completed' : r.status === 'approved'));

  const segments = boxes.map((b) => {
    const active = b.key === box;
    return (
      <Pressable
        key={b.key}
        onPress={() => {
          tap();
          setItems(null);
          setExecFilter('all');
          setBox(b.key);
        }}
        style={[styles.segItem, boxes.length > 3 && styles.segItemScroll, active && styles.segActive]}
      >
        <Text style={[styles.segText, active && { color: colors.navy, fontWeight: '700' }]}>{b.label}</Text>
      </Pressable>
    );
  });

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="الموافقات" />
      {boxes.length > 3 ? (
        <View style={{ flexGrow: 0 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.segment, { flexDirection: row }]}>
            {segments}
          </ScrollView>
        </View>
      ) : (
        <View style={[styles.segment, { flexDirection: row }]}>{segments}</View>
      )}
      {box === 'executor' && summary && (
        <View style={{ gap: 8, paddingBottom: 8 }}>
          <View style={{ flexGrow: 0 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: row, gap: 6, paddingHorizontal: 16 }}>
              {([['all', 'الكل'] as const, ...STAGES]).map(([k, label]) => {
                const n = k === 'all' ? summary.total : summary.counts[k];
                if (k !== 'all' && n === 0) return null;
                return (
                  <Pressable
                    key={k}
                    onPress={() => {
                      setItems(null);
                      setStage(k);
                    }}
                    style={[styles.filter, activeStage === k && { backgroundColor: colors.navyFill }]}
                  >
                    <Text style={[styles.filterText, activeStage === k && { color: '#fff' }]}>{label} ({n})</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
          <View style={{ flexDirection: row, gap: 8, marginHorizontal: 16 }}>
            <View style={[styles.search, { flexDirection: row }]}>
              <Ionicons name="search" size={16} color={colors.textMuted} />
              <TextInput
                value={q}
                onChangeText={setQ}
                onSubmitEditing={() => {
                  setItems(null);
                  setQuery(q.trim());
                }}
                returnKeyType="search"
                placeholder="بحث بالعنوان أو الرقم"
                placeholderTextColor={colors.textMuted}
                style={[{ flex: 1, fontSize: font.small, color: colors.text, paddingVertical: 0 }, textRight]}
              />
            </View>
            <Pressable onPress={() => setPicking(true)} style={[styles.search, { flexDirection: row, flex: 0, maxWidth: 170 }]}>
              <Ionicons name="person-outline" size={16} color={requester ? colors.navy : colors.textMuted} />
              <Text numberOfLines={1} style={{ fontSize: font.small, color: requester ? colors.navy : colors.textMuted, fontWeight: requester ? '700' : '400' }}>
                {requester ? requester.full_name : 'مقدّم الطلب'}
              </Text>
            </Pressable>
          </View>
        </View>
      )}
      {box === 'auditor' && audit && (
        <View style={{ flexDirection: row, gap: 6, marginHorizontal: 16, marginBottom: 8 }}>
          {([['waiting', 'بانتظار التدقيق'], ['flagged', 'عليها ملاحظة'], ['passed', 'مدقَّقة']] as const).map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => {
                setItems(null);
                setAuditStage(k);
              }}
              style={[styles.filter, auditStage === k && { backgroundColor: colors.navyFill }]}
            >
              <Text style={[styles.filterText, auditStage === k && { color: '#fff' }]}>
                {label} ({audit.counts[k]})
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {filterable && (
        <View style={{ flexDirection: row, gap: 6, marginHorizontal: 16, marginBottom: 8 }}>
          {([['all', 'الكل'], ['waiting', 'بانتظار التنفيذ'], ['done', 'منفَّذ']] as const).map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => setExecFilter(k)}
              style={[styles.filter, execFilter === k && { backgroundColor: colors.navyFill }]}
            >
              <Text style={[styles.filterText, execFilter === k && { color: '#fff' }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      )}

      <Modal visible={picking} transparent animationType="slide" onRequestClose={() => setPicking(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' }} onPress={() => setPicking(false)} />
        <View style={styles.sheet}>
          <T style={{ fontWeight: '800', fontSize: font.body }}>مقدّم الطلب</T>
          <ScrollView style={{ maxHeight: 420 }}>
            {[{ id: '', full_name: 'الكل', count: summary?.total ?? 0 }, ...(summary?.requesters ?? [])].map((p) => (
              <Pressable
                key={p.id || 'all'}
                onPress={() => {
                  setPicking(false);
                  setItems(null);
                  setRequester(p.id ? { id: p.id, full_name: p.full_name } : null);
                }}
                style={({ pressed }) => [styles.pickRow, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}
              >
                <T style={{ flex: 1, fontSize: font.body, fontWeight: (requester?.id ?? '') === p.id ? '700' : '400' }}>{p.full_name}</T>
                <Text style={{ fontSize: font.tiny, color: colors.textMuted }}>{p.count}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Modal>

      {items === null ? (
        <Loading />
      ) : (
        <FlatList
          data={shown ?? []}
          keyExtractor={(r) => r.id}
          contentContainerStyle={{ paddingTop: 6, paddingBottom: 110, flexGrow: 1 }}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load(box);
                setRefreshing(false);
              }}
              tintColor={colors.navy}
              colors={[colors.navy]}
            />
          }
          ListEmptyComponent={
            error ? (
              <Empty icon="cloud-offline-outline" title="تعذر التحميل" hint={error} />
            ) : (
              <Empty
                icon="checkmark-done-circle-outline"
                title={box === 'pending_mine' ? 'لا طلبات بانتظارك' : box === 'executor' ? 'لا طلبات بهذه الفلاتر' : 'لا طلبات'}
                hint={box === 'requested_by_me' ? 'قدّم طلب إجازة أو صرف من زر «طلب جديد».' : undefined}
              />
            )
          }
          renderItem={({ item: r }) => (
            <Pressable
              onPress={() => router.push(`/approvals/${r.id}`)}
              disabled={r.status === 'cancelled'}
              style={({ pressed }) => [styles.row, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }, r.status === 'cancelled' && { opacity: 0.5 }]}
            >
              <Avatar name={r.requested_by.full_name} size={42} />
              <View style={{ flex: 1, gap: 3 }}>
                <View style={{ flexDirection: row, alignItems: 'center', gap: 6 }}>
                  <T style={styles.name} numberOfLines={1}>
                    {box === 'requested_by_me' ? r.workflow_name ?? 'طلب اعتماد' : r.requested_by.full_name}
                  </T>
                  <Text style={styles.date}>{shortDate(r.created_at)}</Text>
                </View>
                <T style={styles.title} numberOfLines={1}>
                  {box !== 'requested_by_me' && r.workflow_name ? `${r.workflow_name} — ` : ''}
                  {requestTitle(r)}
                </T>
                <View style={{ flexDirection: row, gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                  <StatusChip status={r.status} request={r} />
                  {r.my_early_step != null && <Chip text="بانتظار المدير المباشر" color="#8A5A00" bg="#FFF4DC" />}
                  {r.status === 'pending' && <Chip text={`الخطوة ${r.current_step_order} من ${r.steps.length}`} />}
                  {box === 'executor' && r.status === 'pending' && !!waitingOn(r) && <Chip text={`عند: ${waitingOn(r)}`} />}
                </View>
              </View>
            </Pressable>
          )}
        />
      )}

      <Pressable
        onPress={() => {
          tap();
          router.push('/approvals/new');
        }}
        style={({ pressed }) => [styles.fab, pressed && { transform: [{ scale: 0.95 }] }]}
      >
        <Ionicons name="add" size={26} color="#fff" />
        <Text style={styles.fabText}>طلب جديد</Text>
      </Pressable>
    </View>
  );
}

function Chip({ text, color = colors.textSoft, bg = colors.bg }: { text: string; color?: string; bg?: string }) {
  return <Text style={[styles.chip, { color, backgroundColor: bg }]}>{text}</Text>;
}

const styles = StyleSheet.create({
  segment: { marginHorizontal: 16, marginBottom: 10, backgroundColor: colors.chip, borderRadius: 10, padding: 3 },
  segItem: { flex: 1, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  segActive: { backgroundColor: colors.card, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  segItemScroll: { flex: 0, paddingHorizontal: 14 },
  segText: { fontSize: font.small, color: colors.textSoft, fontWeight: '600' },
  filter: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: colors.chip },
  filterText: { fontSize: font.tiny, fontWeight: '600', color: colors.textSoft },
  search: { flex: 1, alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 12, borderRadius: 19, backgroundColor: colors.card },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 20, gap: 10, paddingBottom: 36 },
  pickRow: { alignItems: 'center', gap: 8, paddingVertical: 12, paddingHorizontal: 6, borderRadius: 10 },
  row: { gap: 12, paddingHorizontal: 14, paddingVertical: 13, backgroundColor: colors.card, marginHorizontal: 14, borderRadius: 18 },
  sep: { height: 8 },
  name: { flex: 1, fontWeight: '700', fontSize: font.body },
  date: { fontSize: font.tiny, color: colors.textMuted },
  title: { fontSize: 15, color: colors.textSoft },
  chip: { fontSize: 11, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
  fab: {
    position: 'absolute',
    bottom: 20,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.navyFill,
    paddingHorizontal: 22,
    height: 52,
    borderRadius: 26,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  fabText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
