/** «متابعة الفروع» — اليوم: بدء الاجتماع (مدير الفرع)، وتسجيل الحضور (رؤساء الأقسام والشاهد)، وحالة كل فرع. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { CheckInPanel, MeetingStatusChip, StartPanel } from '@/components/branchMeetings';
import { Text } from '@/components/Text';
import { Empty, Header, Loading, T, tap, type IconName } from '@/components/ui';
import { errorText } from '@/lib/api';
import { branchMeetingsApi, DEPT_LABEL, ROLE_LABEL, type TodayCard, weekdayOf } from '@/lib/branchMeetings';
import { colors, font, radius, row } from '@/lib/theme';
import { wkaApi } from '@/lib/wka';

/** اختصارات المتابعة اللي ليك عليها صلاحية: زيارات الفصول (التدريب) وأرقام المسوقين (التسويق). */
function Shortcuts({ classes, marketers }: { classes: boolean; marketers: boolean }) {
  const items: Array<[boolean, IconName, string, string]> = [
    [classes, 'school-outline', 'زيارات الفصول', '/branch-meetings/classes'],
    [marketers, 'megaphone-outline', 'أرقام المسوقين', '/branch-meetings/marketers'],
  ];
  const shown = items.filter(([on]) => on);
  if (!shown.length) return null;
  return (
    <View style={{ flexDirection: row, gap: 10 }}>
      {shown.map(([, icon, label, href]) => (
        <Pressable
          key={href}
          onPress={() => {
            tap();
            router.push(href as never);
          }}
          style={({ pressed }) => [styles.shortcut, { flexDirection: row }, pressed && { opacity: 0.85 }]}
        >
          <Ionicons name={icon} size={22} color={colors.navy} />
          <T style={{ fontWeight: '700', flex: 1 }}>{label}</T>
          <Ionicons name="chevron-back" size={16} color={colors.textMuted} />
        </Pressable>
      ))}
    </View>
  );
}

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
        <MeetingStatusChip status={card.status} startsOn={card.starts_on} />
      </View>
      {!!card.starts_on && card.status === 'not_started' && (
        <T style={styles.meta}>الفرع اتفعّل بعد ميعاد اجتماع النهارده — أول اجتماع يتحسب عليه يوم {weekdayOf(card.starts_on)}.</T>
      )}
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
  const [meta, setMeta] = useState({ can_wka: false, can_class_visits: false, can_marketers: false });
  const canWka = meta.can_wka;

  useEffect(() => {
    wkaApi
      .meta()
      .then(setMeta)
      .catch(() => undefined);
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
          <Shortcuts classes={meta.can_class_visits} marketers={meta.can_marketers} />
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
  shortcut: { flex: 1, alignItems: 'center', gap: 8, backgroundColor: colors.card, borderRadius: radius.lg, paddingHorizontal: 12, paddingVertical: 12 },
});
