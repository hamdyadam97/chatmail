/** «متابعة الفروع»: شارة الحالة، اختيار سبب «عن بُعد»، بدء الاجتماع، وتسجيل الحضور بالكود والموقع. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Text } from '@/components/Text';
import { Button, ErrorBox, T, success, tap, type IconName } from '@/components/ui';
import { errorText } from '@/lib/api';
import {
  branchMeetingsApi,
  REASON_LABEL,
  STATUS_LABEL,
  type CardStatus,
  type RemoteReason,
  type TodayCard,
  weekdayOf,
} from '@/lib/branchMeetings';
import { currentPosition, LocationError } from '@/lib/location';
import { wkaApi } from '@/lib/wka';
import { colors, font, radius, row, textRight } from '@/lib/theme';

/** «يبدأ الأحد» بدل «لم يبدأ بعد» لفرع اتفعّل بعد ميعاد النهارده (startsOn). */
export function MeetingStatusChip({ status, startsOn }: { status: CardStatus; startsOn?: string | null }) {
  const [bg, fg] =
    status === 'held'
      ? [colors.successSoft, colors.successText]
      : status === 'open'
        ? [colors.navySoft, colors.navy]
        : status === 'partial' || status === 'weak'
          ? [colors.goldSoft, colors.goldText]
          : status === 'missed'
            ? [colors.dangerSoft, colors.danger]
            : [colors.chip, colors.textSoft];
  return (
    <View style={[styles.chip, { backgroundColor: bg }]}>
      <Text style={{ color: fg, fontSize: font.tiny, fontWeight: '700' }}>
        {startsOn && status === 'not_started' ? `يبدأ ${weekdayOf(startsOn)}` : STATUS_LABEL[status]}
      </Text>
    </View>
  );
}

export function ReasonPicker({ value, onChange }: { value: RemoteReason | ''; onChange: (r: RemoteReason) => void }) {
  return (
    <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
      {(Object.keys(REASON_LABEL) as RemoteReason[]).map((k) => (
        <Pressable
          key={k}
          onPress={() => {
            tap();
            onChange(k);
          }}
          style={[styles.reason, value === k && { backgroundColor: colors.navyFill }]}
        >
          <Text style={[styles.reasonText, value === k && { color: '#fff' }]}>{REASON_LABEL[k]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function locationMessage(err: unknown): string {
  return err instanceof LocationError ? err.message : errorText(err, 'تعذر قراءة الموقع');
}

/** مدير الفرع: بدء الاجتماع من داخل الفرع (الموقع) أو عن بُعد بسبب. */
export function StartPanel({ card, onStarted }: { card: TodayCard; onStarted: (id: string) => void }) {
  const [remote, setRemote] = useState(false);
  const [reason, setReason] = useState<RemoteReason | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (mode: 'in_branch' | 'remote') => {
    setBusy(true);
    setError(null);
    try {
      const location = mode === 'in_branch' ? await currentPosition() : undefined;
      const m = await branchMeetingsApi.start({ branch_id: card.branch.id, mode, reason: mode === 'remote' ? (reason as RemoteReason) : undefined, location });
      success();
      onStarted(m.id);
    } catch (err) {
      setError(locationMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      <Button title="بدء الاجتماع من داخل الفرع" icon="location-outline" loading={busy && !remote} onPress={() => void start('in_branch')} />
      {!remote ? (
        <Button title="أنا بره الفرع — بدء عن بُعد" variant="secondary" onPress={() => setRemote(true)} />
      ) : (
        <View style={{ gap: 8 }}>
          <T style={styles.hint}>اختر السبب. رؤساء الأقسام يثبتون الاجتماع من داخل الفرع.</T>
          <ReasonPicker value={reason} onChange={setReason} />
          <Button title="بدء عن بُعد" variant="secondary" disabled={!reason} loading={busy && remote} onPress={() => void start('remote')} />
        </View>
      )}
      <ErrorBox message={error} />
    </View>
  );
}

/** رئيس القسم أو الشاهد: الكود الظاهر على شاشة المدير + الموقع. */
export function CheckInPanel({ meetingId, canRemote, onDone }: { meetingId: string; canRemote: boolean; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [remote, setRemote] = useState(false);
  const [reason, setReason] = useState<RemoteReason | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (remote) {
        await branchMeetingsApi.checkIn(meetingId, { code, mode: 'remote', reason: reason as RemoteReason });
      } else {
        const location = await currentPosition();
        await branchMeetingsApi.checkIn(meetingId, { code, mode: 'in_branch', location });
      }
      success();
      onDone();
    } catch (err) {
      setError(locationMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      <T style={styles.hint}>اكتب الكود الظاهر الآن على شاشة مدير الفرع (يتغير كل دقيقة).</T>
      <TextInput
        value={code}
        onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        maxLength={6}
        placeholder="------"
        placeholderTextColor={colors.textMuted}
        style={styles.code}
      />
      {canRemote && (
        <Pressable
          onPress={() => {
            tap();
            setRemote((r) => !r);
          }}
          style={{ flexDirection: row, alignItems: 'center', gap: 8 }}
        >
          <Ionicons name={remote ? 'checkbox' : 'square-outline'} size={22} color={colors.navy} />
          <Text style={{ color: colors.text }}>أنا بره الفرع — حضور عن بُعد</Text>
        </Pressable>
      )}
      {remote && <ReasonPicker value={reason} onChange={setReason} />}
      <Button
        title={remote ? 'تسجيل حضوري عن بُعد' : 'تسجيل حضوري من داخل الفرع'}
        icon={remote ? 'videocam-outline' : 'location-outline'}
        disabled={code.length !== 6 || (remote && !reason)}
        loading={busy}
        onPress={() => void submit()}
      />
      <ErrorBox message={error} />
    </View>
  );
}

/** في الرئيسية: سطر الاجتماع اليومي لمن له فرع مفعّل (يختفي لغيرهم). */
export function MeetingHomeCard() {
  const [card, setCard] = useState<TodayCard | null>(null);
  const [follow, setFollow] = useState<{ href: string; icon: IconName; title: string; hint: string } | null>(null);
  useFocusEffect(
    useCallback(() => {
      branchMeetingsApi
        .today()
        .then((t) => setCard(t.cards.find((c) => c.role === 'manager' || c.role === 'head') ?? t.cards.find((c) => c.can_check_in) ?? null))
        .catch(() => setCard(null));
      wkaApi
        .meta()
        .then((m) =>
          setFollow(
            m.can_wka
              ? { href: '/branch-meetings/wka', icon: 'bar-chart-outline', title: 'معيار WKA', hint: 'تقييم الفروع الشهري' }
              : m.can_class_visits
                ? { href: '/branch-meetings/classes', icon: 'school-outline', title: 'زيارات الفصول', hint: 'سجّل زيارة فصل وقيّم المدرب' }
                : m.can_marketers
                  ? { href: '/branch-meetings/marketers', icon: 'megaphone-outline', title: 'أرقام المسوقين', hint: 'أرقام الأسبوع لكل مسوّق' }
                  : null,
          ),
        )
        .catch(() => setFollow(null));
    }, []),
  );
  if (!card) {
    if (!follow) return null;
    return (
      <Pressable
        onPress={() => {
          tap();
          router.push(follow.href as never);
        }}
        style={({ pressed }) => [styles.home, { flexDirection: row }, pressed && { opacity: 0.85 }]}
      >
        <Ionicons name={follow.icon} size={24} color={colors.navy} />
        <View style={{ flex: 1, gap: 2 }}>
          <T style={{ fontWeight: '700', fontSize: font.body }}>{follow.title}</T>
          <T style={{ color: colors.textSoft, fontSize: font.small }}>{follow.hint}</T>
        </View>
        <Ionicons name="chevron-back" size={18} color={colors.textMuted} />
      </Pressable>
    );
  }
  const action = card.can_start ? 'ابدأ الاجتماع' : card.can_check_in ? 'سجّل حضورك بالكود' : '';
  return (
    <Pressable
      onPress={() => {
        tap();
        router.push('/branch-meetings');
      }}
      style={({ pressed }) => [styles.home, { flexDirection: row }, pressed && { opacity: 0.85 }]}
    >
      <Ionicons name="people-outline" size={24} color={colors.navy} />
      <View style={{ flex: 1, gap: 2 }}>
        <T style={{ fontWeight: '700', fontSize: font.body }}>الاجتماع اليومي — {card.branch.name}</T>
        {!!action && <T style={{ color: colors.textSoft, fontSize: font.small }}>{action}</T>}
      </View>
      <MeetingStatusChip status={card.status} startsOn={card.starts_on} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12 },
  reason: { paddingHorizontal: 14, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: colors.chip },
  reasonText: { fontSize: font.small, fontWeight: '700', color: colors.textSoft },
  hint: { fontSize: font.small, color: colors.textSoft },
  code: {
    ...textRight,
    textAlign: 'center',
    fontSize: 32,
    letterSpacing: 10,
    fontWeight: '700',
    color: colors.navy,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 12,
  },
  home: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 12, alignItems: 'center' },
});
