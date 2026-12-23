/** «متابعة الفروع» — اليوم: بدء الاجتماع (مدير الفرع)، وتسجيل الحضور (رؤساء الأقسام والشاهد)، وحالة كل فرع. */
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { CheckInPanel, MeetingStatusChip, StartPanel } from '@/components/branchMeetings';
import { Text } from '@/components/Text';
import { Empty, Header, Loading, T } from '@/components/ui';
import { errorText } from '@/lib/api';
import { branchMeetingsApi, DEPT_LABEL, ROLE_LABEL, type TodayCard } from '@/lib/branchMeetings';
import { colors, font, radius, row } from '@/lib/theme';
import { wkaApi } from '@/lib/wka';

function Card({ card, reload }: { card: TodayCard; reload: () => void }) {
  return (
    <View style={styles.card}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <T style={{ fontWeight: '800', fontSize: font.body }}>{card.branch.name}</T>
          <T style={styles.meta}>
            {ROLE_LABEL[card.role]}
            {card.departments.length > 0 && ` · ${card.departments.map((d) => DEPT_LABEL[d]).join('، ')}`}
          </T>
        </View>
        <MeetingStatusChip status={card.status} />
      </View>
      {card.manager_on_leave && card.status === 'not_started' && <T style={styles.meta}>المدير في إجازة اليوم — اليوم معفى.</T>}
      {card.can_start && <StartPanel card={card} onStarted={(id) => router.push(`/branch-meetings/${id}`)} />}
      {card.can_check_in && card.check_in_id && (
        <CheckInPanel
          meetingId={card.check_in_id}
          canRemote={card.role !== 'witness'}
          onDone={() => {
            reload();
            router.push(`/branch-meetings/${card.check_in_id}`);
          }}
        />
      )}
      {!!card.attended && (
        <Text style={{ color: colors.successText, fontSize: font.small }}>
          سجّلت حضورك {card.attended === 'remote' ? 'عن بُعد' : 'من داخل الفرع'}.
        </Text>
      )}
      {card.meeting_id && (
        <Pressable onPress={() => router.push(`/branch-meetings/${card.meeting_id}`)} hitSlop={8}>
          <Text style={{ color: colors.navy, fontWeight: '700' }}>فتح المحضر</Text>
        </Pressable>
      )}
    </View>
  );
}

export default function BranchMeetings() {
  const [data, setData] = useState<{ working_day: boolean; cards: TodayCard[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [canWka, setCanWka] = useState(false);

  useEffect(() => {
    wkaApi
      .meta()
      .then((m) => setCanWka(m.can_wka))
      .catch(() => setCanWka(false));
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await branchMeetingsApi.today());
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
      const t = setInterval(() => void load(), 30_000);
      return () => clearInterval(t);
    }, [load]),
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header
        title="الاجتماع اليومي"
        back
        right={
          canWka ? (
            <Pressable hitSlop={10} onPress={() => router.push('/branch-meetings/wka')}>
              <Text style={{ color: colors.navy, fontWeight: '700' }}>معيار WKA</Text>
            </Pressable>
          ) : null
        }
      />
      {data === null && !error ? (
        <Loading />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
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
          {data && !data.working_day && <T style={styles.meta}>اليوم ليس يوم عمل.</T>}
          {!data?.cards.length ? (
            <Empty icon="people-outline" title={error ?? 'لا فروع مفعّل لها الاجتماع اليومي'} />
          ) : (
            data.cards.map((c) => <Card key={c.branch.id} card={c} reload={() => void load()} />)
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
});
