import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { getUserTz, setUserTz, deviceTimezone } from '../../lib/userTz';
import {
  View, Text, ScrollView, Pressable, Modal,
  RefreshControl, ActivityIndicator, Image, Alert,
  TextInput, KeyboardAvoidingView, Platform, Share,
  ViewStyle, TextStyle, StyleSheet,
  NativeSyntheticEvent, NativeScrollEvent, Linking, AppState,
} from 'react-native';
import Animated, {
  useSharedValue, useAnimatedStyle, withTiming, withSequence, withRepeat, withDelay,
  Easing, runOnJS, FadeInDown, FadeOutUp, LinearTransition,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import {
  api, Entry, EntryCreate, EntryType, AppType, ExpenseCategory, Rollup, Goal,
  APP_LABELS, APP_COLORS, EXPENSE_EMOJIS, TimeframeType, parseServerDate,
  ReferralInfo, API_BASE, PRIVACY_URL, TERMS_URL, UserPlatform, UserEntryType, UserExpenseCategory, LabelOverride,
} from '@/lib/api';
import { applyOptimisticGoal, rollbackOptimisticGoal } from '@/lib/goalOptimistic';
import { useAuth } from '@/lib/authContext';
import * as Haptics from 'expo-haptics';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import { CalendarModal } from '../../components/CalendarModal';
import { WalkthroughOverlay, registerWalkthroughTarget, registerWalkthroughScroller, requestWalkthroughStart } from '../../components/Walkthrough';
import {
  AddEntryWalkthroughOverlay, registerAddEntryTarget, registerAddEntryController,
  registerAddEntryShowMore, registerAddEntryScroller, resetAddEntryWalkthrough,
  queueAddEntryWalkthroughReplay,
} from '../../components/AddEntryWalkthrough';
import { GettingStartedCard, markGettingStartedMilestone, restoreGettingStarted } from '../../components/GettingStarted';
import { TransactionDetailModal } from '../../components/TransactionDetailModal';
import GoalEditorSheet from '../../components/GoalEditorSheet';
import ReportProblemModal from '../../components/ReportProblemModal';
import { TwoFactorRow } from '../../components/TwoFactorRow';
import { ShareCard, shareCardImage } from '../../components/ShareCard';
import { EmailVerifyBanner } from '../../components/EmailVerifyBanner';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as DocumentPicker from 'expo-document-picker';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useTheme, useThemeControls, THEMES, ThemeName } from '@/lib/theme';
import { useSubscription, offeringTrialDays, restoreAlertCopy } from '@/lib/revenuecat';
import { useHiddenMode, MASK } from '@/lib/hiddenMode';
import { useStatCardsHidden } from '@/lib/statCardsPref';
import { syncNotifState, enableMotivation, disableMotivation, notifyEarningsChanged, refreshMotivationSchedule } from '@/lib/notifications';
import { instantToPickerDate, pickerDateToInstant, estWallToUTCms } from '@/lib/estRange';
import { getSoundEnabled, setSoundEnabled, playKaching } from '@/lib/sound';
import { getIntroEnabled, setIntroEnabled } from '@/lib/introPref';
import {
  customKey, isCustomKey, customNameFromKey, keyForEntry,
  entryAppLabel, entryAppColor, colorForCustomName, applyPlatformStyles, PRESET_COLORS, canHideBuiltin,
  readPlatformsMirror, writePlatformsMirror, findDuplicatePlatform, MAX_PLATFORM_NAME_LEN,
  applyLabelOverrides, platformLabel, typeLabel, headingLabel, MAX_HEADING_LEN, headingCharCount, clampHeading, readLabelsMirror, writeLabelsMirror,
  headingEmoji, firstGrapheme, DEFAULT_HEADING_EMOJI,
  customTypeKey, isCustomTypeKey, customTypeNameFromKey, typeKeyForEntry, entryTypeLabel,
  applyEntryTypeStyles, readEntryTypesMirror, writeEntryTypesMirror, findDuplicateEntryType,
  customCatKey, isCustomCatKey, customCatNameFromKey, entryCategoryLabel,
  readExpenseCatsMirror, writeExpenseCatsMirror, findDuplicateExpenseCat,
  readHiddenCatsMirror, writeHiddenCatsMirror,
  readHiddenPlatformsMirror, writeHiddenPlatformsMirror,
  readHiddenTypesMirror, writeHiddenTypesMirror,
} from '@/lib/platforms';
import { widgetSync } from '@/lib/widgetSync';
import { exportEntriesCsv, easternDateTime } from '@/lib/csvExport';
import { invalidateEntryData, cancelQueriesWithData } from '@/lib/queryInvalidation';
import { keyWindowContainsDate, applyOptimisticCreateRollup } from '@/lib/rollupWindow';
import {
  ChartBucket, isHourlyPeriod, buildHourlyBuckets, buildDailyBuckets,
  easternHourOfDay, easternWeekday, easternParts, dailySpan, easternDayKey,
} from '@/lib/chartBuckets';
import { useLocalSearchParams, router } from 'expo-router';
import * as Application from 'expo-application';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isDemoActive } from '@/lib/demoSession';

// Persists the platform the user most recently logged an ORDER against, so the
// Add Entry modal can default new orders to it (Expenses still default to OTHER).
const LAST_ORDER_APP_KEY = 'last_order_app';

// Safe haptics — silently ignored on simulators / devices without haptic engine
const hTap = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
const hTapMed = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
const hTapHeavy = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
const hNotifyOk = () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

// ─── Colors come from active Theme via useTheme() ────────────────────────────
// Each component below destructures the palette at the top, e.g.
//   const { BG, SURFACE, PRIMARY, ... } = useTheme();
// Hooks like useMilestoneGlow / DashedLine read theme themselves so callers
// don't need to forward palette values.

// ─── Neon glow helper (mirrors Tailwind shadow-[0_0_Npx_color]) ──────────────
const neonGlow = (color: string, radius: number = 16, opacity: number = 0.45): ViewStyle => ({
  shadowColor: color,
  shadowOffset: { width: 0, height: 0 },
  shadowOpacity: opacity,
  shadowRadius: radius,
  elevation: Math.round(radius / 2),
});

// ─── Chart overlay helpers (shared by ProfitChart / VBarChart) ───────────────
// Compact dollar hint for chart gridlines: "$840", "$1.2k".
const fmtMoneyShort = (v: number) => {
  const a = Math.abs(v);
  return a >= 1000 ? `$${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k` : `$${Math.round(a)}`;
};

// Reliable cross-platform dashed horizontal rule: RN dashed borders are flaky
// on 1px-tall views, so clip a dashed-bordered box down to a 1px strip.
function DashedRule({ color, opacity = 1 }: { color: string; opacity?: number }) {
  return (
    <View style={{ height: 1, overflow: 'hidden', opacity }}>
      <View style={{ height: 3, borderWidth: 1, borderColor: color, borderStyle: 'dashed', borderRadius: 0.001 }} />
    </View>
  );
}

// Faint max/mid gridlines with dollar hints so bar heights read at a glance.
// `sign` picks which half of the mirrored (zero-center-baseline) plot to mark.
function ChartGrid({ rowH, amp, sign, maxAbs, masked }: {
  rowH: number; amp: number; sign: 1 | -1; maxAbs: number; masked: boolean;
}) {
  const { LABEL, DIVIDER } = useTheme();
  return (
    <>
      {[maxAbs, maxAbs / 2].map((v, i) => {
        const top = rowH / 2 - sign * (v / maxAbs) * amp;
        return (
          <View key={i} pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top }}>
            <View style={{ height: 1, backgroundColor: DIVIDER, opacity: 0.55 }} />
            {!masked && (
              <Text style={{
                position: 'absolute', right: 0, top: sign > 0 ? 1 : -12,
                color: LABEL, fontSize: 10, fontWeight: '700', opacity: 0.95,
              }}>
                {fmtMoneyShort(v)}
              </Text>
            )}
          </View>
        );
      })}
    </>
  );
}

// Dashed horizontal overlay at a signed dollar value (goal / average lines).
function ChartValueLine({ rowH, amp, maxAbs, value, color, opacity = 0.7 }: {
  rowH: number; amp: number; maxAbs: number; value: number; color: string; opacity?: number;
}) {
  const top = rowH / 2 - (value / maxAbs) * amp;
  if (top < 0 || top > rowH) return null;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top }}>
      <DashedRule color={color} opacity={opacity} />
    </View>
  );
}

// Tap-a-bar tooltip bubble, pinned to the top of the chart and aligned toward
// the tapped bar's side so it never clips at the edges.
function ChartTooltip({ label, value, index, count }: {
  label: string; value: string; index: number; count: number;
}) {
  const { SURFACE, BORDER, TEXT, LABEL } = useTheme();
  const pct = (index + 0.5) / Math.max(1, count);
  const align = pct < 0.33 ? 'flex-start' : pct > 0.67 ? 'flex-end' : 'center';
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, alignItems: align, zIndex: 10 }}>
      <View style={[{
        backgroundColor: SURFACE, borderWidth: 1, borderColor: BORDER, borderRadius: 8,
        paddingVertical: 4, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 6,
      }, neonGlow('#000000', 6, 0.18)]}>
        <Text style={{ color: LABEL, fontSize: 9, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8 }}>{label}</Text>
        <Text style={{ color: TEXT, fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{value}</Text>
      </View>
    </View>
  );
}

// ─── Press-scale Pressable (mirrors web active:scale-95) ─────────────────────
function PressScale({
  children, onPress, onLongPress, scale = 0.96, style, hitSlop, disabled, accessibilityLabel,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  scale?: number;
  style?: ViewStyle | ViewStyle[];
  hitSlop?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  // Android: android_ripple wraps the view's background in a native
  // RippleDrawable that caches the mount-time backgroundColor — theme flips
  // re-render with new colors but the native layer keeps painting the old
  // one (seen: header icons / filter pills stuck in the previous theme).
  // Keying by theme forces a native remount so every PressScale everywhere
  // repaints correctly on a theme change.
  const { themeName } = useThemeControls();
  return (
    <Pressable
      key={`ps-${themeName}`}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      android_ripple={{ color: 'rgba(255,255,255,0.06)' }}
      style={({ pressed }) => [
        Array.isArray(style) ? Object.assign({}, ...style) : style,
        {
          opacity: pressed ? 0.9 : disabled ? 0.5 : 1,
          transform: [{ scale: pressed ? scale : 1 }],
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

// ─── AnimatedNumber: smooth count-up via requestAnimationFrame ───────────────
function AnimatedNumber({
  value, format, style, duration = 700, hideable = true,
}: {
  value: number;
  format: (n: number) => string;
  style?: TextStyle | TextStyle[];
  duration?: number;
  // Monetary values are hidden in Hidden Mode; counts pass hideable={false}.
  hideable?: boolean;
}) {
  const { hidden } = useHiddenMode();
  const [display, setDisplay] = useState(value);
  // Track the latest *rendered* value so that if a new target arrives
  // mid-animation we tween from where we currently are (no snap/jitter).
  const displayRef = useRef(value);

  useEffect(() => {
    const start = displayRef.current;
    const end = value;
    if (start === end) return;
    const t0 = Date.now();
    let raf: number;
    const tick = () => {
      const t = Math.min((Date.now() - t0) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
      const current = start + (end - start) * eased;
      displayRef.current = current;
      setDisplay(current);
      if (t < 1) raf = requestAnimationFrame(tick);
      else displayRef.current = end;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);

  if (hidden && hideable) return <Text style={style}>{MASK}</Text>;
  return <Text style={style}>{format(display)}</Text>;
}

// ─── Pop animation hook (Hero pulses on value change) ────────────────────────
function usePopOnChange(value: number, intensity: number = 1.08) {
  const scale = useSharedValue(1);
  const initialMount = useRef(true);
  useEffect(() => {
    if (initialMount.current) { initialMount.current = false; return; }
    scale.value = withSequence(
      withTiming(intensity, { duration: 160, easing: Easing.out(Easing.quad) }),
      withTiming(1, { duration: 220, easing: Easing.inOut(Easing.quad) }),
    );
  }, [value]);
  return useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
}

// ─── Milestone glow on ninja logo ($50/$100/$150...) ─────────────────────────
function useMilestoneGlow(profit: number) {
  const { GREEN, PRIMARY } = useTheme();
  const milestone = Math.max(0, Math.floor(profit / 50));
  const glow = useSharedValue(0);
  const lastRef = useRef(0);
  useEffect(() => {
    if (milestone > lastRef.current && milestone > 0) {
      // Big celebratory pulse, then settle to gentle ambient glow
      glow.value = withSequence(
        withTiming(1, { duration: 250 }),
        withRepeat(
          withSequence(
            withTiming(0.4, { duration: 800 }),
            withTiming(0.9, { duration: 800 }),
          ),
          3, false,
        ),
        withTiming(0.35, { duration: 600 }),
      );
    } else if (milestone === 0) {
      glow.value = withTiming(0, { duration: 400 });
    }
    lastRef.current = milestone;
  }, [milestone]);

  const color = milestone >= 2 ? GREEN : PRIMARY; // green at $100+, yellow at $50+
  return useAnimatedStyle(() => ({
    shadowColor: color,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: glow.value * 0.9,
    shadowRadius: 8 + glow.value * 18,
    elevation: glow.value * 8,
  }));
}

// ─── Skeleton primitives ──────────────────────────────────────────────────────
// Subtle looped opacity shimmer (0.45 → 1.0 → 0.45). Reanimated keeps this on
// the UI thread so it stays smooth even when the rest of the JS thread is
// busy boot-loading data.
function SkeletonBox({
  width, height, radius = 8, style,
}: { width: number | `${number}%`; height: number; radius?: number; style?: ViewStyle }) {
  const { CARD_BG, BORDER } = useTheme();
  const shimmer = useSharedValue(0.5);
  useEffect(() => {
    shimmer.value = withRepeat(
      withSequence(
        withTiming(1.0, { duration: 750 }),
        withTiming(0.45, { duration: 750 }),
      ),
      -1, false,
    );
  }, [shimmer]);
  const animatedStyle = useAnimatedStyle(() => ({ opacity: shimmer.value }));
  return (
    <Animated.View
      style={[
        {
          width, height, borderRadius: radius,
          backgroundColor: CARD_BG, borderWidth: 1, borderColor: BORDER,
        },
        animatedStyle,
        style,
      ]}
    />
  );
}

function DashboardSkeleton() {
  const { SURFACE, BORDER } = useTheme();
  // Mirror the real dashboard: if the $/Mile + Miles row is hidden, its
  // skeleton stand-in must not appear either.
  const [statCardsHidden] = useStatCardsHidden();
  return (
    <View style={{ gap: 12 }}>
      {/* Hero card mock */}
      <View style={{
        backgroundColor: SURFACE, borderRadius: 20, borderWidth: 1, borderColor: BORDER, padding: 20,
      }}>
        {/* title row: label left, alt-metric pill right */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <SkeletonBox width={60} height={12} radius={4} />
          <SkeletonBox width={120} height={26} radius={8} />
        </View>
        {/* big number */}
        <SkeletonBox width={'62%'} height={48} radius={10} style={{ marginTop: 10 }} />
        {/* date row */}
        <SkeletonBox width={'45%'} height={14} radius={4} style={{ marginTop: 10, alignSelf: 'center' }} />
        {/* dashed divider stand-in */}
        <View style={{ height: 1, backgroundColor: BORDER, marginTop: 14, opacity: 0.5 }} />
        {/* three inline stats */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 14, gap: 12 }}>
          {[0, 1, 2].map(i => (
            <View key={i} style={{ flex: 1, gap: 6 }}>
              <SkeletonBox width={'70%'} height={10} radius={3} />
              <SkeletonBox width={'85%'} height={20} radius={6} />
            </View>
          ))}
        </View>
      </View>

      {/* KPI strip: $/Mile + Miles (hidden together with the real row) */}
      {!statCardsHidden && (
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {[0, 1].map(i => (
          <View key={i} style={{
            flex: 1, backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1, borderColor: BORDER,
            padding: 14, gap: 8,
          }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <SkeletonBox width={50} height={10} radius={3} />
              <SkeletonBox width={20} height={20} radius={10} />
            </View>
            <SkeletonBox width={'60%'} height={26} radius={6} style={{ marginTop: 4 }} />
          </View>
        ))}
      </View>
      )}

      {/* Goals section header + bar */}
      <View style={{ marginTop: 4, gap: 8 }}>
        <SkeletonBox width={50} height={10} radius={3} />
        <View style={{
          backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1, borderColor: BORDER, padding: 14, gap: 10,
        }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <SkeletonBox width={120} height={14} radius={4} />
            <SkeletonBox width={70} height={14} radius={4} />
          </View>
          <SkeletonBox width={'100%'} height={10} radius={5} />
        </View>
      </View>

    </View>
  );
}

// ─── Types ────────────────────────────────────────────────────────────────────
type Period = 'today' | 'yesterday' | 'week' | 'last7' | 'month' | 'lastMonth' | 'custom';

const PERIODS: { key: Period; label: string; tf: TimeframeType }[] = [
  { key: 'today',     label: 'Today',      tf: 'TODAY' },
  { key: 'yesterday', label: 'Yesterday',  tf: 'YESTERDAY' },
  { key: 'week',      label: 'This Week',  tf: 'THIS_WEEK' },
  { key: 'last7',     label: 'Last 7 Days', tf: 'LAST_7_DAYS' },
  { key: 'month',     label: 'This Month', tf: 'THIS_MONTH' },
  { key: 'lastMonth', label: 'Last Month', tf: 'LAST_MONTH' },
];

const PERIOD_LABELS: Record<Period, string> = {
  today:     "Today's",
  yesterday: "Yesterday's",
  week:      "This Week's",
  last7:     'Last 7 Days',
  month:     "This Month's",
  lastMonth: "Last Month's",
  custom:    'Custom Range',
};

// Compact "Apr 14" display for custom-range chips/labels.
function formatShortDate(yyyymmdd: string): string {
  const [y, m, d] = yyyymmdd.split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return yyyymmdd;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ── Period-swipe date math (EST, matches backend/services/period.py) ──────────
// All calendar arithmetic is done on a UTC-anchored Date so it's independent of
// the device timezone; only the *initial* "today" is resolved in US/Eastern so
// the windows line up exactly with the server's EST day/week/month boundaries.
function estTodayUTC(): Date {
  const s = new Date().toLocaleDateString('en-CA', { timeZone: getUserTz() }); // YYYY-MM-DD
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fmtUTCDate(dt: Date): string {
  return dt.toISOString().slice(0, 10); // YYYY-MM-DD
}
// Given a period chip + integer offset (0 = the live, current window), return the
// EST {from,to} date range to query — OR null when the offset-0 timeframe path
// should be used instead (preserves exact current behavior + goal semantics for
// the live window, and lets day-periods use the backend's day_offset param).
function navRangeFor(
  period: 'today' | 'yesterday' | 'week' | 'last7' | 'month' | 'lastMonth' | 'custom',
  offset: number,
): { from: string; to: string } | null {
  if (offset === 0) return null;
  // Day-periods use the backend day_offset path; custom never swipes.
  if (period === 'today' || period === 'yesterday' || period === 'custom') return null;
  const base = estTodayUTC();
  if (period === 'week') {
    // Live "This Week" = Monday..today. For other offsets, full Mon..Sun weeks.
    const dow = (base.getUTCDay() + 6) % 7; // 0 = Monday
    const mon = new Date(base); mon.setUTCDate(base.getUTCDate() - dow + offset * 7);
    const sun = new Date(mon); sun.setUTCDate(mon.getUTCDate() + 6);
    return { from: fmtUTCDate(mon), to: fmtUTCDate(sun) };
  }
  if (period === 'last7') {
    // Rolling 7-day window [today-6 .. today], shifted by `offset` weeks.
    const end = new Date(base); end.setUTCDate(base.getUTCDate() + offset * 7);
    const start = new Date(end); start.setUTCDate(end.getUTCDate() - 6);
    return { from: fmtUTCDate(start), to: fmtUTCDate(end) };
  }
  if (period === 'month') {
    // Live "This Month" = 1st..today. For other offsets, full calendar months.
    const first = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + offset, 1));
    const last = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + offset + 1, 0));
    return { from: fmtUTCDate(first), to: fmtUTCDate(last) };
  }
  if (period === 'lastMonth') {
    // Base = previous calendar month; `offset` shifts further full months.
    const first = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - 1 + offset, 1));
    const last = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + offset, 0));
    return { from: fmtUTCDate(first), to: fmtUTCDate(last) };
  }
  return null;
}

// True when the given ['entries'|'rollup', ...] cache key's window contains the
// EST calendar date `estDate` (YYYY-MM-DD). keyWindowContainsDate /
// applyOptimisticCreateRollup now live in lib/rollupWindow.ts so the
// window-scoping math is unit-tested against a real QueryClient
// (see __tests__/rollupWindow.test.ts). Imported at the top of this file.

// Map the single-day offset actually being viewed (0 = today, -1 = yesterday, …)
// to the period tab that should be HIGHLIGHTED while swiping through days. This is
// a purely visual "how far back am I" indicator — the dashboard keeps showing that
// ONE day's numbers; only the highlighted tab moves. Mapping is by EST calendar
// (matching the server's day/week/month boundaries): today → Today, exactly 1 day
// back → Yesterday, any earlier day still inside the current week → This Week,
// still inside the current month → This Month; anything older clamps to This Month
// (the furthest indicator chip).
function dayOffsetToChip(offset: number): Period {
  if (offset >= 0) return 'today';
  if (offset === -1) return 'yesterday';
  const base = estTodayUTC();
  const target = new Date(base);
  target.setUTCDate(base.getUTCDate() + offset); // offset is negative → a past EST date
  const dow = (base.getUTCDay() + 6) % 7; // 0 = Monday
  const monday = new Date(base);
  monday.setUTCDate(base.getUTCDate() - dow);
  if (target.getTime() >= monday.getTime()) return 'week';
  if (
    target.getUTCFullYear() === base.getUTCFullYear() &&
    target.getUTCMonth() === base.getUTCMonth()
  ) return 'month';
  return 'month';
}

// Curated icon choices for custom platforms — covers the common gig verticals
// (driving, packages, groceries, food, cash, pets, tools, catch-all).
const PLATFORM_ICONS = ['🚗', '📦', '🛒', '🍔', '💵', '🐾', '🛠️', '⭐'];

const APPS: { key: AppType; label: string; color: string }[] = [
  { key: 'DOORDASH',  label: 'DoorDash',  color: '#FF3008' },
  { key: 'UBEREATS',  label: 'Uber Eats', color: '#06C167' },
  { key: 'INSTACART', label: 'Instacart', color: '#43B02A' },
  { key: 'GRUBHUB',   label: 'GrubHub',   color: '#F63440' },
  { key: 'SHIPT',     label: 'Shipt',     color: '#00A6CE' },
  { key: 'OTHER',     label: 'Other',     color: '#6B7280' },
];

const EXPENSE_CATS: ExpenseCategory[] = [
  'GAS', 'PARKING', 'TOLLS', 'MAINTENANCE', 'PHONE', 'SUBSCRIPTION', 'FOOD', 'CHARITY', 'OTHER',
];

// ─── Profit Chart ─────────────────────────────────────────────────────────────
// Replaces the old decorative dashed line with a real, period-aware bar chart
// of net profit (revenue − expenses) bucketed appropriately for the dashboard's
// current period: hourly for today/yesterday/single-day, daily for week/month/
// custom ranges. Positive bars rise above the baseline (profit), negative bars
// fall below (loss). No data → subtle "—" placeholder.
function ProfitChart({
  entries,
  period,
  customRange,
  dayOffset,
  positiveColor,
  negativeColor,
  showLabels = false,
  masked = false,
  goalValue = 0,
  showGrid = false,
  showAverage = false,
}: {
  entries: Entry[];
  period: 'today' | 'yesterday' | 'week' | 'last7' | 'month' | 'lastMonth' | 'custom';
  customRange: { from: string; to: string } | null;
  dayOffset: number;
  positiveColor: string;
  negativeColor: string;
  showLabels?: boolean;
  masked?: boolean;
  goalValue?: number;
  showGrid?: boolean;
  showAverage?: boolean;
}) {
  const { LABEL, DIVIDER, PRIMARY } = useTheme();

  // Determine buckets: list of { key, sum, label } where sum = signed-amount
  // total and label is the x-axis tick text (hour or date).
  // Bucketing is Eastern-time-aware (lib/chartBuckets.ts) so a bar always
  // lands in the same hour/day the EST-based KPI cards above it are using —
  // see the note in chartBuckets.ts for why this used to bucket by the
  // DEVICE's local time instead.
  type Bucket = ChartBucket;
  const isHourly = isHourlyPeriod(period, customRange);
  const buckets: Bucket[] = isHourly
    ? buildHourlyBuckets(entries)
    : buildDailyBuckets(entries, period, customRange);

  const hasAny = buckets.some(b => b.sum !== 0);
  // Goal / average overlays are multi-day-only; include the goal in the scale
  // so its line always fits inside the plot.
  const goal = !isHourly && goalValue > 0 ? goalValue : 0;
  const maxAbs = Math.max(1, goal, ...buckets.map(b => Math.abs(b.sum)));
  const avg = buckets.length > 0 ? buckets.reduce((a, b) => a + b.sum, 0) / buckets.length : 0;
  const peakIdx = buckets.reduce((mi, b, i, a) => (Math.abs(b.sum) > Math.abs(a[mi].sum) ? i : mi), 0);
  const CHART_H = 110;
  const HALF = CHART_H / 2;

  // Bucket count drives bar width; keep small gaps between bars.
  const N = buckets.length;
  const GAP = N > 14 ? 1 : 2;

  // Tap-a-bar tooltip; reset whenever the plotted window changes.
  const [sel, setSel] = useState<number | null>(null);
  // Grow-in animation: bars scale up from the zero baseline on (re)mount and
  // whenever the plotted window changes.
  const grow = useSharedValue(0);
  useEffect(() => {
    setSel(null);
    grow.value = 0;
    grow.value = withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, N, customRange?.from, customRange?.to]);
  const growStyle = useAnimatedStyle(() => ({ transform: [{ scaleY: grow.value }] }));

  if (!hasAny) {
    return (
      <View style={{ height: CHART_H, paddingVertical: 36, justifyContent: 'center' }}>
        <View style={{ height: 1.5, backgroundColor: DIVIDER, opacity: 0.4 }} />
        <Text style={{
          color: LABEL, fontSize: 11, textAlign: 'center', marginTop: 10,
          letterSpacing: 1, textTransform: 'uppercase', fontWeight: '700', opacity: 0.6,
        }}>
          No entries yet
        </Text>
      </View>
    );
  }

  // Sparse x-axis ticks: hourly views tick every 6h; daily views aim for ~5
  // evenly spaced ticks so labels never collide on narrow screens.
  const labelStep = isHourly ? 6 : Math.max(1, Math.ceil(N / 5));

  const rowH = CHART_H - 16;
  const amp = HALF - 8;
  const gridSign: 1 | -1 = buckets.some(b => b.sum > 0) ? 1 : -1;

  return (
    <View style={{ paddingVertical: 8, justifyContent: 'center' }}>
      <View style={{ height: rowH }}>
        <Animated.View style={[{ height: rowH, flexDirection: 'row', alignItems: 'center', gap: GAP }, growStyle]}>
          {buckets.map((b, i) => {
            const ratio = Math.abs(b.sum) / maxAbs; // 0..1
            const h = Math.max(b.sum !== 0 ? 2 : 0, ratio * amp);
            const positive = b.sum >= 0;
            const isPeak = i === peakIdx && b.sum !== 0;
            return (
              <Pressable
                key={i}
                onPress={() => setSel(s => (s === i ? null : i))}
                style={{ flex: 1, height: '100%', justifyContent: 'center', position: 'relative' }}
              >
                {/* zero baseline */}
                <View style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 1, backgroundColor: DIVIDER, opacity: 0.4 }} />
                {/* bar */}
                {b.sum !== 0 && (
                  <View style={[
                    {
                      position: 'absolute',
                      left: 0, right: 0,
                      top: positive ? `${50 - (h / rowH) * 100}%` : '50%',
                      height: h,
                      backgroundColor: positive ? positiveColor : negativeColor,
                      opacity: isPeak || sel === i ? 1 : 0.85,
                      borderRadius: 2,
                    },
                    isPeak ? neonGlow(positive ? positiveColor : negativeColor, 8, 0.55) : null,
                  ].filter(Boolean) as ViewStyle[]} />
                )}
              </Pressable>
            );
          })}
        </Animated.View>
        {showGrid && <ChartGrid rowH={rowH} amp={amp} sign={gridSign} maxAbs={maxAbs} masked={masked} />}
        {goal > 0 && <ChartValueLine rowH={rowH} amp={amp} maxAbs={maxAbs} value={goal} color={PRIMARY} opacity={0.75} />}
        {showAverage && !isHourly && avg !== 0 && (
          <ChartValueLine rowH={rowH} amp={amp} maxAbs={maxAbs} value={avg} color={LABEL} opacity={0.55} />
        )}
        {sel !== null && buckets[sel] && (
          <ChartTooltip
            label={buckets[sel].label}
            value={masked ? MASK : `${buckets[sel].sum < 0 ? '-' : ''}$${Math.abs(buckets[sel].sum).toFixed(2)}`}
            index={sel}
            count={N}
          />
        )}
      </View>
      {showLabels && (
        <View style={{ flexDirection: 'row', marginTop: 7, gap: GAP }}>
          {buckets.map((b, i) => (
            <View key={b.key} style={{ flex: 1, alignItems: 'center', overflow: 'visible' }}>
              {i % labelStep === 0 && (
                <Text style={{ color: LABEL, fontSize: 10, fontWeight: '700', width: 38, textAlign: 'center' }}>
                  {b.label}
                </Text>
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

// ─── Small Stat Card (subtle yellow neon outline + animated value) ──────────
function StatCard({
  label, value, icon, numericValue, format, accent, hideable = true,
}: {
  label: string;
  value: string;
  icon: string;
  numericValue?: number;
  format?: (n: number) => string;
  accent?: string;
  hideable?: boolean;
}) {
  const { SURFACE, TEXT, LABEL, PRIMARY } = useTheme();
  const { hidden } = useHiddenMode();
  const acc = accent ?? PRIMARY;
  return (
    <View style={[
      {
        flex: 1,
        backgroundColor: SURFACE,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: acc + '22',
        padding: 12,
      },
      neonGlow(acc, 6, 0.10),
    ]}>
      <Text style={{ fontSize: 18, marginBottom: 4 }}>{icon}</Text>
      {numericValue !== undefined && format ? (
        <AnimatedNumber
          value={numericValue}
          format={format}
          hideable={hideable}
          style={{ color: TEXT, fontSize: 17, fontWeight: '800' }}
        />
      ) : (
        <Text style={{ color: TEXT, fontSize: 17, fontWeight: '800' }}>
          {hidden && hideable ? MASK : value}
        </Text>
      )}
      <Text style={{ color: LABEL, fontSize: 10, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 2 }}>
        {label}
      </Text>
    </View>
  );
}

// ─── Entry Row ────────────────────────────────────────────────────────────────
// Three modes:
//   • Normal:        shows edit + delete icons on the right.
//   • Selection on:  the icons are replaced by a checkbox; tapping anywhere on
//                    the row toggles selection. Edit/delete are hidden so a
//                    long press list operation doesn't have ambiguous targets.
function EntryRow({
  entry, onDelete, onEdit, onLongPress,
  selectionMode = false, selected = false, onToggleSelect,
}: {
  entry: Entry;
  onDelete: (id: number) => void;
  onEdit?: (entry: Entry) => void;
  onLongPress?: (entry: Entry) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: number) => void;
}) {
  const { TEXT, LABEL, MUTED, RED, GREEN, DIVIDER, PRIMARY, PRI_LITE } = useTheme();
  const { hidden } = useHiddenMode();
  const isExpense = entry.amount < 0;
  const isBusiness = !!entry.is_business_expense;
  const BIZ = '#3b82f6';
  const appColor  = entryAppColor(entry) || MUTED;
  // Render in US/Eastern — the SAME zone the add/edit modal shows and the
  // Today/Yesterday windows bucket by. Without an explicit timeZone these used
  // the device's local zone, so a non-Eastern driver saw a list time shifted
  // from the time they actually entered (and from the day the entry is counted
  // under). Eastern keeps display, entry, and bucketing all consistent.
  const time      = parseServerDate(entry.timestamp).toLocaleTimeString('en-US', {
    timeZone: getUserTz(), hour: 'numeric', minute: '2-digit', hour12: true,
  });
  const date      = parseServerDate(entry.timestamp).toLocaleDateString('en-US', {
    timeZone: getUserTz(), month: 'short', day: 'numeric',
  });

  const body = (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderBottomWidth: 1,
      borderBottomColor: DIVIDER,
      backgroundColor: selectionMode && selected ? PRI_LITE : 'transparent',
    }}>
      {selectionMode && (
        <View style={{
          width: 22, height: 22, borderRadius: 11,
          borderWidth: 2,
          borderColor: selected ? PRIMARY : LABEL,
          backgroundColor: selected ? PRIMARY : 'transparent',
          alignItems: 'center', justifyContent: 'center',
          marginRight: 12,
        }}>
          {selected && <Ionicons name="checkmark" size={14} color="#000" />}
        </View>
      )}
      <View style={{
        width: 38, height: 38, borderRadius: 19,
        backgroundColor: isBusiness ? BIZ + '22' : appColor + '18',
        alignItems: 'center', justifyContent: 'center', marginRight: 12,
      }}>
        {isBusiness ? (
          <Text style={{ fontSize: 16 }}>💼</Text>
        ) : (
          <Text style={{ fontSize: 14, fontWeight: '900', color: appColor }}>
            {(entryAppLabel(entry) || 'O')[0]}
          </Text>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: TEXT, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>
          {entryAppLabel(entry)}
          <Text style={{ color: LABEL, fontWeight: '400', fontSize: 12 }}> · {entryTypeLabel(entry, entry.type)}</Text>
          {isBusiness ? (
            <Text style={{ color: BIZ, fontWeight: '700', fontSize: 12 }}> · 💼 Business</Text>
          ) : null}
        </Text>
        <Text style={{ color: LABEL, fontSize: 11, marginTop: 1 }} numberOfLines={1}>
          {date} · {time}{entry.distance_miles > 0 ? ` · ${Number(entry.distance_miles).toFixed(1)} mi` : ''}
        </Text>
        {entry.note ? (
          <Text style={{ color: MUTED, fontSize: 11, marginTop: 2, fontStyle: 'italic' }} numberOfLines={1}>
            {entry.note}
          </Text>
        ) : null}
      </View>
      <Text style={{
        color: isExpense ? RED : GREEN,
        fontSize: 15, fontWeight: '700',
      }}>
        {hidden ? MASK : `${isExpense ? '-' : '+'}$${Math.abs(Number(entry.amount)).toFixed(2)}`}
      </Text>
      {!selectionMode && (
        <>
          {onEdit && (
            <Pressable onPress={() => onEdit(entry)} style={{ marginLeft: 8, padding: 6 }} hitSlop={12} accessibilityRole="button" accessibilityLabel="Edit entry">
              <Ionicons name="pencil-outline" size={14} color={LABEL} />
            </Pressable>
          )}
          <Pressable onPress={() => onDelete(entry.id)} style={{ marginLeft: 4, padding: 6 }} hitSlop={12} accessibilityRole="button" accessibilityLabel="Delete entry">
            <Ionicons name="trash-outline" size={14} color={LABEL} />
          </Pressable>
        </>
      )}
    </View>
  );

  // Long press always opens the detail modal (in or out of selection mode).
  // Short tap only does something in selection mode (toggle the checkbox).
  return (
    <Pressable
      onPress={selectionMode ? () => { hTap(); onToggleSelect?.(entry.id); } : undefined}
      onLongPress={onLongPress ? () => { hTapMed(); onLongPress(entry); } : undefined}
      delayLongPress={350}
    >
      {body}
    </Pressable>
  );
}

// ─── Calculator pad palette (mirrors web Tailwind tokens) ────────────────────
const CALC = {
  HEADER_BG:      '#facc15',          // yellow-400
  CARD_BG:        '#ffffff',          // modal background
  CARD_FROM:      '#ffffff',          // gradient bg-white
  CARD_TO:        '#f9fafb',          // to-gray-50
  NUM_BG:         '#f3f4f6',          // gray-100 (used by inputs/pills in details step)
  AMOUNT_FROM:    '#dbeafe',          // blue-100
  AMOUNT_TO:      '#f3e8ff',          // purple-100
  AMOUNT_BORDER:  '#93c5fd',          // blue-300 (border-4)
  AMOUNT_TEXT:    '#0f172a',
  NUM_FROM:       '#f3f4f6',          // gray-100
  NUM_TO:         '#e5e7eb',          // gray-200
  NUM_TEXT:       '#111827',          // gray-900
  REV_FROM:       '#4ade80',          // green-400
  REV_TO:         '#22c55e',          // green-500
  EXP_FROM:       '#f87171',          // red-400
  EXP_TO:         '#ef4444',          // red-500
  OFF_BG:         '#e5e7eb',          // gray-200
  OFF_FG:         '#374151',          // gray-700
  BACKSPACE_FROM: '#fb923c',          // orange-400
  BACKSPACE_TO:   '#f97316',          // orange-500
  BACKSPACE_HELD_FROM: '#ef4444',     // red-500
  BACKSPACE_HELD_TO:   '#dc2626',     // red-600
  BACKSPACE_FG:   '#ffffff',
  NEXT_BG:        '#facc15',          // yellow-400
  NEXT_FG:        '#111827',          // gray-900
  LABEL:          '#6b7280',
  BORDER:         '#e5e7eb',
};

// ─── Calculator Pad (mirrors web CalcPad.tsx 1:1) ────────────────────────────
// Reusable gradient button helper: outer View carries shadow + flex, inner
// Pressable handles touch + press feedback, LinearGradient paints the bg.
function GradBtn({
  colors, onPress, onPressIn, onPressOut, children, flex = 1, shadow = true,
  rounded = 14, paddingVertical = 22, pressedScale = 0.95,
}: {
  colors: readonly [string, string];
  onPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  children: React.ReactNode;
  flex?: number;
  shadow?: boolean;
  rounded?: number;
  paddingVertical?: number;
  pressedScale?: number;
}) {
  return (
    <View style={{
      flex,
      borderRadius: rounded,
      backgroundColor: colors[0], // gives iOS a solid layer for the shadow
      ...(shadow ? {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 4,
        elevation: 3,
      } : {}),
    }}>
      <View style={{ borderRadius: rounded, overflow: 'hidden' }}>
        <Pressable
          onPress={onPress}
          onPressIn={onPressIn}
          onPressOut={onPressOut}
          android_ripple={{ color: 'rgba(0,0,0,0.08)' }}
          style={({ pressed }) => ({
            opacity: pressed ? 0.92 : 1,
            transform: [{ scale: pressed ? pressedScale : 1 }],
          })}
        >
          <LinearGradient
            colors={colors}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ paddingVertical, alignItems: 'center', justifyContent: 'center' }}
          >
            {children}
          </LinearGradient>
        </Pressable>
      </View>
    </View>
  );
}

function CalcPad({ amount, mode, onAmount, onMode }: {
  amount: string;
  mode: 'add' | 'subtract';
  onAmount: (v: string) => void;
  onMode: (m: 'add' | 'subtract') => void;
}) {
  const holdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isHeld, setIsHeld] = useState(false);

  const tap = (n: string) => {
    hTap();
    if (n === '.') {
      if (!amount.includes('.')) onAmount(amount + '.');
    } else {
      onAmount(amount === '0' ? n : amount + n);
    }
  };

  const onBackspaceIn = () => {
    setIsHeld(false);
    holdRef.current = setTimeout(() => {
      setIsHeld(true);
      hTapHeavy();
      onAmount('0');
    }, 500);
  };
  const onBackspaceOut = () => {
    if (holdRef.current) {
      clearTimeout(holdRef.current);
      holdRef.current = null;
    }
    if (!isHeld) {
      hTap();
      onAmount(amount.length > 1 ? amount.slice(0, -1) : '0');
    }
    setIsHeld(false);
  };

  // Outer card mirrors `bg-gradient-to-br from-white to-gray-50 rounded-2xl shadow-xl p-6`
  return (
    <View style={{
      borderRadius: 16,
      backgroundColor: CALC.CARD_FROM,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.12,
      shadowRadius: 16,
      elevation: 6,
    }}>
      <View style={{ borderRadius: 16, overflow: 'hidden' }}>
        <LinearGradient
          colors={[CALC.CARD_FROM, CALC.CARD_TO]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{ padding: 18, gap: 14 }}
        >
          {/* Amount display — blue→purple gradient with thick blue border */}
          <View style={{
            borderRadius: 14,
            borderWidth: 4,
            borderColor: CALC.AMOUNT_BORDER,
            overflow: 'hidden',
          }}>
            <LinearGradient
              colors={[CALC.AMOUNT_FROM, CALC.AMOUNT_TO]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={{ paddingVertical: 22, paddingHorizontal: 20, alignItems: 'flex-end' }}
            >
              <Text style={{ color: CALC.AMOUNT_TEXT, fontSize: 48, fontWeight: '900' }}>
                {mode === 'subtract' ? '−' : ''}${amount}
              </Text>
            </LinearGradient>
          </View>

          {/* Revenue / Expense toggle */}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <GradBtn
              colors={mode === 'add' ? [CALC.REV_FROM, CALC.REV_TO] : [CALC.OFF_BG, CALC.OFF_BG]}
              onPress={() => { hTap(); onMode('add'); }}
              paddingVertical={16}
              shadow={mode === 'add'}
            >
              <Text style={{
                color: mode === 'add' ? '#ffffff' : CALC.OFF_FG,
                fontWeight: '800',
                fontSize: 17,
              }}>
                ➕ Revenue
              </Text>
            </GradBtn>
            <GradBtn
              colors={mode === 'subtract' ? [CALC.EXP_FROM, CALC.EXP_TO] : [CALC.OFF_BG, CALC.OFF_BG]}
              onPress={() => { hTap(); onMode('subtract'); }}
              paddingVertical={16}
              shadow={mode === 'subtract'}
            >
              <Text style={{
                color: mode === 'subtract' ? '#ffffff' : CALC.OFF_FG,
                fontWeight: '800',
                fontSize: 17,
              }}>
                ➖ Expense
              </Text>
            </GradBtn>
          </View>

          {/* Number grid */}
          {[
            ['7', '8', '9'],
            ['4', '5', '6'],
            ['1', '2', '3'],
            ['⌫', '0', '.'],
          ].map((row, ri) => (
            <View key={ri} style={{ flexDirection: 'row', gap: 10 }}>
              {row.map(k =>
                k === '⌫' ? (
                  <GradBtn
                    key={k}
                    colors={isHeld
                      ? [CALC.BACKSPACE_HELD_FROM, CALC.BACKSPACE_HELD_TO]
                      : [CALC.BACKSPACE_FROM, CALC.BACKSPACE_TO]}
                    onPressIn={onBackspaceIn}
                    onPressOut={onBackspaceOut}
                    paddingVertical={22}
                  >
                    <Text style={{ color: CALC.BACKSPACE_FG, fontSize: 26, fontWeight: '800' }}>
                      {isHeld ? '✓' : '⌫'}
                    </Text>
                  </GradBtn>
                ) : (
                  <GradBtn
                    key={k}
                    colors={[CALC.NUM_FROM, CALC.NUM_TO]}
                    onPress={() => tap(k)}
                    paddingVertical={22}
                  >
                    <Text style={{ color: CALC.NUM_TEXT, fontSize: 26, fontWeight: '800' }}>{k}</Text>
                  </GradBtn>
                )
              )}
            </View>
          ))}
        </LinearGradient>
      </View>
    </View>
  );
}

// ─── Details Form (mirrors web EntryForm 1:1) ──────────────────────────────────
function FieldLabel({ children, onLongPress, renameHint }: {
  children: React.ReactNode;
  // Optional: long-press the heading TEXT itself to rename the section title
  // (e.g. "Platform" → "Gig App"). Fires once per hold, with a light haptic.
  onLongPress?: () => void;
  // Accessible label for the rename action (long press can't be the only path
  // for screen-reader users).
  renameHint?: string;
}) {
  const label = (
    <Text style={{ fontSize: 15, fontWeight: '700', color: '#1f2937', marginBottom: 8 }}>
      {children}
    </Text>
  );
  if (!onLongPress) return label;
  return (
    <Pressable
      onLongPress={() => { hTap(); onLongPress(); }}
      delayLongPress={450}
      hitSlop={8}
      accessibilityRole="header"
      accessibilityHint={renameHint}
      accessibilityActions={[{ name: 'longpress' as const, label: renameHint ?? 'Rename heading' }]}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'longpress') onLongPress(); }}
      style={{ alignSelf: 'flex-start' }}
    >
      {label}
    </Pressable>
  );
}

function PillSelect<T extends string>({
  options,
  value,
  onChange,
  accent = CALC.HEADER_BG,
  scroll = false,
  dot = false,
  onLongPressOption,
}: {
  options: { key: T; label: string; color?: string }[];
  value: T;
  onChange: (v: T) => void;
  accent?: string;
  scroll?: boolean;
  // Optional long-press handler per pill (used by the Platform selector to
  // open the rename prompt for user-created platforms).
  onLongPressOption?: (v: T) => void;
  // `dot` mode (used by the Platform selector): show a leading colored dot per
  // option so brands stay distinguishable even when unselected, and fill the
  // selected chip with the solid brand color + white text for an unmistakable
  // active state. Other selectors (Type / Category) keep the default styling.
  dot?: boolean;
}) {
  const Row = (
    <View style={{ flexDirection: 'row', flexWrap: scroll ? 'nowrap' : 'wrap', gap: 8 }}>
      {options.map(o => {
        const selected = value === o.key;
        const accentColor = o.color || accent;
        return (
          <Pressable
            key={o.key}
            onPress={() => { hTap(); onChange(o.key); }}
            onLongPress={onLongPressOption ? () => { hTap(); onLongPressOption(o.key); } : undefined}
            delayLongPress={350}
            accessibilityRole="button"
            accessibilityLabel={o.label}
            accessibilityState={{ selected }}
            // Long press can't be the only path to management for screen-reader
            // users: expose an explicit VoiceOver/TalkBack action too.
            accessibilityActions={onLongPressOption ? [{ name: 'longpress' as const, label: 'Edit earnings type' }] : undefined}
            onAccessibilityAction={onLongPressOption ? (e) => { if (e.nativeEvent.actionName === 'longpress') onLongPressOption(o.key); } : undefined}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: dot ? 7 : 0,
              paddingHorizontal: 14,
              paddingVertical: 11,
              borderRadius: 12,
              // Active = bright accent w/ dark border + drop shadow that lifts it.
              // Inactive = solid muted gray chip w/ darker border so it reads as
              // a real disabled button, not invisible white-on-white.
              backgroundColor: selected ? accentColor : '#e5e7eb',
              borderWidth: 2,
              borderColor: selected ? '#0f172a' : '#9ca3af',
              opacity: pressed ? 0.85 : 1,
              transform: [{ scale: selected ? 1 : 0.98 }],
              ...(selected ? {
                shadowColor: '#000',
                shadowOpacity: 0.18,
                shadowRadius: 6,
                shadowOffset: { width: 0, height: 3 },
                elevation: 3,
              } : null),
            })}
          >
            {dot && (
              <View style={{
                width: 10, height: 10, borderRadius: 5,
                // On a selected (solid-brand) chip a white dot reads cleanly;
                // unselected chips show the true brand color as a swatch.
                backgroundColor: selected ? '#ffffff' : (o.color || '#6b7280'),
                ...(selected ? null : { borderWidth: 1, borderColor: '#00000022' }),
              }} />
            )}
            <Text style={{
              // dot-mode selected chips use a solid brand fill → white text;
              // default selected chips use the light yellow accent → dark text.
              color: selected ? (dot ? '#ffffff' : '#0f172a') : '#6b7280',
              fontWeight: selected ? '900' : '600',
              fontSize: 14,
            }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
  return scroll
    ? <ScrollView horizontal showsHorizontalScrollIndicator={false}>{Row}</ScrollView>
    : Row;
}

function FormInput({
  value, onChangeText, placeholder, keyboardType, multiline,
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  keyboardType?: 'decimal-pad' | 'number-pad' | 'default';
  multiline?: boolean;
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor="#9ca3af"
      keyboardType={keyboardType || 'default'}
      multiline={multiline}
      style={{
        backgroundColor: '#ffffff',
        borderWidth: 2,
        borderColor: '#d1d5db',
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 12,
        color: '#0f172a',
        fontSize: 16,
        fontWeight: '600',
        minHeight: multiline ? 70 : undefined,
        textAlignVertical: multiline ? 'top' : 'center',
      }}
    />
  );
}

function DetailsForm({
  isExp, amount, entryType, setEntryType, expenseUi, app, setApp, appAutoFilled, lastAppLabel, category, setCategory,
  entryKind, onSwitchKind,
  platformOptions, onAddPlatform, onEditPlatform, typeOptions, onAddType, onEditType,
  categoryOptions, onAddCategory, onEditCategory,
  platformHeading, typeHeading, platformHeadingEmoji, typeHeadingEmoji, onRenameHeading,
  isBusiness, setIsBusiness,
  miles, setMiles, minutes, setMinutes, note, setNote, onEditAmount,
  receiptUri, onPickReceipt, onRemoveReceipt,
  entryDate, showDatePicker, onToggleDatePicker, onChangeDate,
}: {
  isExp: boolean;
  amount: string;
  // Selection key: an EntryType for built-ins, or 'CUSTOMTYPE:<name>' for a
  // user-created earnings type (see lib/platforms.ts).
  entryType: string;
  setEntryType: (t: string) => void;
  // True when the selected type behaves like an EXPENSE (built-in EXPENSE or a
  // custom type with kind='expense') — drives category/receipt/platform
  // visibility. Computed by the parent, which knows the custom types' kinds.
  expenseUi: boolean;
  // Active financial context. Drives which type pills are visible and which
  // "+ Add" flavor the trailing pill creates. Switching clears cross-mode
  // state in the parent (platform/category/miles/receipt).
  entryKind: 'revenue' | 'expense';
  onSwitchKind: (k: 'revenue' | 'expense') => void;
  app: string;
  setApp: (a: string) => void;
  appAutoFilled: boolean;
  lastAppLabel: string;
  // Built-ins + user-created platforms, already merged by the parent so every
  // platform selector renders the same synced list.
  platformOptions: { key: string; label: string; color: string }[];
  onAddPlatform: () => void;
  // Long-press on a platform pill — rename prompt for user-created platforms,
  // label-override editor for built-ins.
  onEditPlatform: (key: string) => void;
  // Type pill options (built-ins with per-user label overrides + user-created
  // types) + add prompt + long-press editor.
  typeOptions: { key: string; label: string; color?: string }[];
  onAddType: () => void;
  onEditType: (key: string) => void;
  // Selection key: an ExpenseCategory for built-ins, or 'CUSTOMCAT:<name>' for
  // a user-created category (see lib/platforms.ts).
  category: string;
  setCategory: (c: string) => void;
  // Visible built-ins (hidden ones filtered) + user-created categories, merged
  // by the parent. Long-press: custom → rename/delete; built-in → hide.
  categoryOptions: { key: string; label: string }[];
  onAddCategory: () => void;
  onEditCategory: (key: string) => void;
  // Per-account renamed SECTION HEADINGS ("Platform" / "Type" titles) + the
  // long-press rename opener. Display-only; never touches records or form state.
  platformHeading: string;
  typeHeading: string;
  platformHeadingEmoji: string;
  typeHeadingEmoji: string;
  onRenameHeading: (key: 'PLATFORM' | 'TYPE') => void;
  isBusiness: boolean;
  setIsBusiness: (b: boolean) => void;
  miles: string;
  setMiles: (s: string) => void;
  minutes: string;
  setMinutes: (s: string) => void;
  note: string;
  setNote: (s: string) => void;
  onEditAmount: () => void;
  receiptUri: string | null;
  onPickReceipt: () => void;
  onRemoveReceipt: () => void;
  entryDate: Date;
  showDatePicker: boolean;
  onToggleDatePicker: () => void;
  onChangeDate: (d: Date) => void;
}) {
  // Collapse the optional/secondary fields (Business Expense, Receipt,
  // Date & Time, Notes) behind a "See more" toggle so the form stays short on
  // open — the common case is just amount + type/platform (+ miles).
  const [showMore, setShowMore] = useState(false);
  // Android date picking is a two-step system-dialog flow (date → time);
  // tracks which dialog is up. iOS ignores this (inline datetime spinner).
  const [androidPickerStage, setAndroidPickerStage] = useState<'date' | 'time'>('date');
  // Let the guided walkthrough expand/collapse the optional fields.
  useEffect(() => {
    registerAddEntryShowMore(setShowMore);
    return () => registerAddEntryShowMore(null);
  }, []);
  return (
    <View style={{ gap: 14 }}>
      {/* Amount summary — tap to edit, mirrors blue→purple from CalcPad */}
      <Pressable
        onPress={onEditAmount}
        style={({ pressed }) => ({
          borderRadius: 16,
          overflow: 'hidden',
          opacity: pressed ? 0.9 : 1,
          shadowColor: '#000',
          shadowOpacity: 0.08,
          shadowRadius: 6,
          shadowOffset: { width: 0, height: 2 },
          elevation: 2,
        })}
      >
        <LinearGradient
          colors={isExp ? ['#fee2e2', '#fecaca'] : ['#dcfce7', '#bbf7d0']}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
          style={{
            paddingHorizontal: 18,
            paddingVertical: 18,
            borderWidth: 2,
            borderColor: isExp ? '#fca5a5' : '#86efac',
            borderRadius: 16,
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <Text style={{ color: '#475569', fontSize: 13, fontWeight: '700' }}>← Edit Amount</Text>
          <Text style={{
            color: isExp ? '#b91c1c' : '#15803d',
            fontSize: 32,
            fontWeight: '900',
          }}>
            {isExp ? '-' : '+'}${amount}
          </Text>
        </LinearGradient>
      </Pressable>

      {/* White → gray-50 gradient form card (mirrors web EntryForm) */}
      <View style={{
        borderRadius: 18,
        overflow: 'hidden',
        shadowColor: '#000',
        shadowOpacity: 0.08,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 4 },
        elevation: 3,
        backgroundColor: '#ffffff',
      }}>
        <LinearGradient
          colors={['#ffffff', '#f9fafb']}
          start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={{ padding: 18, gap: 16 }}
        >
          {/* Revenue ↔ Expense context switch. Two distinct financial modes
              sharing the same form shell — each mode only shows its own type
              pills, and switching clears cross-mode state in the parent. */}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {([['revenue', '💵 Revenue'], ['expense', '🧾 Expense']] as const).map(([k, lbl]) => {
              const active = entryKind === k;
              return (
                <Pressable
                  key={k}
                  onPress={() => { if (!active) { hTap(); onSwitchKind(k); } }}
                  accessibilityRole="button"
                  accessibilityLabel={lbl}
                  accessibilityState={{ selected: active }}
                  style={{
                    flex: 1, paddingVertical: 11, borderRadius: 12, alignItems: 'center',
                    borderWidth: 2,
                    borderColor: active ? (k === 'expense' ? '#fca5a5' : '#86efac') : '#e5e7eb',
                    backgroundColor: active ? (k === 'expense' ? '#fee2e2' : '#dcfce7') : '#f9fafb',
                  }}
                >
                  <Text style={{
                    color: active ? (k === 'expense' ? '#b91c1c' : '#15803d') : '#6b7280',
                    fontWeight: active ? '900' : '600', fontSize: 14,
                  }}>
                    {lbl}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Type — long-press a pill to rename it (per-user label); on the
              Revenue form, long-press the HEADING itself to rename the title. */}
          <View ref={registerAddEntryTarget('type')} collapsable={false}>
            <FieldLabel
              onLongPress={entryKind === 'revenue' ? () => onRenameHeading('TYPE') : undefined}
              renameHint="Rename Type heading"
            >{typeHeadingEmoji} {typeHeading}</FieldLabel>
            <PillSelect
              scroll
              options={[
                ...typeOptions,
                // Trailing "+" pill — creates a type in the ACTIVE mode only
                // (revenue type vs expense type); intercepted in onChange.
                { key: '__ADD_TYPE__', label: entryKind === 'expense' ? '＋ Add Expense Type' : '＋ Add Revenue Type', color: '#6b7280' },
              ]}
              value={entryType}
              onChange={(k) => {
                if (k === '__ADD_TYPE__') { onAddType(); return; }
                setEntryType(k);
              }}
              onLongPressOption={(k) => {
                if (k === '__ADD_TYPE__') { onAddType(); return; }
                onEditType(k);
              }}
            />
          </View>

          {/* Platform / App (hidden for EXPENSE — mirrors web) */}
          {!expenseUi && (
            <View ref={registerAddEntryTarget('platform')} collapsable={false}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <FieldLabel
                  onLongPress={() => onRenameHeading('PLATFORM')}
                  renameHint="Rename Platform heading"
                >{platformHeadingEmoji} {platformHeading}</FieldLabel>
                {appAutoFilled ? (
                  <View style={{
                    flexDirection: 'row', alignItems: 'center', gap: 4,
                    backgroundColor: '#dcfce7', borderColor: '#86efac', borderWidth: 1,
                    borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3,
                    marginBottom: 6,
                  }}>
                    <Ionicons name="time-outline" size={11} color="#15803d" />
                    <Text style={{ color: '#15803d', fontSize: 11, fontWeight: '700' }}>
                      Last used: {lastAppLabel}
                    </Text>
                  </View>
                ) : (
                  <Text style={{ color: '#9ca3af', fontSize: 11, fontWeight: '600', marginBottom: 6 }}>
                    Which app was this on?
                  </Text>
                )}
              </View>
              <PillSelect
                scroll
                dot
                options={[
                  ...platformOptions,
                  // Trailing "+" pill — opens the add-platform prompt instead
                  // of selecting; intercepted in onChange below.
                  { key: '__ADD_PLATFORM__', label: '＋ Add', color: '#6b7280' },
                ]}
                value={app}
                onChange={(k) => {
                  if (k === '__ADD_PLATFORM__') { onAddPlatform(); return; }
                  setApp(k);
                }}
                onLongPressOption={(k) => {
                  if (k === '__ADD_PLATFORM__') { onAddPlatform(); return; }
                  onEditPlatform(k);
                }}
              />
            </View>
          )}

          {/* Category (only for EXPENSE) */}
          {expenseUi && (
            <View ref={registerAddEntryTarget('category')} collapsable={false}>
              <FieldLabel>🏷️ Category</FieldLabel>
              <PillSelect
                options={[
                  ...categoryOptions,
                  // Trailing "+" pill — opens the add-category prompt instead
                  // of selecting; intercepted in onChange below.
                  { key: '__ADD_CATEGORY__', label: '＋ Add' },
                ]}
                value={category}
                onChange={(k) => {
                  if (k === '__ADD_CATEGORY__') { onAddCategory(); return; }
                  setCategory(k);
                }}
                onLongPressOption={(k) => {
                  if (k === '__ADD_CATEGORY__') { onAddCategory(); return; }
                  onEditCategory(k);
                }}
              />
            </View>
          )}

          {/* Miles & Minutes — hidden for EXPENSE entries */}
          {!expenseUi && (
            <View ref={registerAddEntryTarget('miles')} collapsable={false} style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1 }}>
                <FieldLabel>🛣️ Miles</FieldLabel>
                <FormInput
                  value={miles}
                  onChangeText={setMiles}
                  placeholder="0.0"
                  keyboardType="decimal-pad"
                />
              </View>
              <View style={{ flex: 1 }}>
                <FieldLabel>⏱️ Minutes</FieldLabel>
                <FormInput
                  value={minutes}
                  onChangeText={setMinutes}
                  placeholder="0"
                  keyboardType="number-pad"
                />
              </View>
            </View>
          )}

          {/* "See more" toggle — collapses the optional/secondary fields so the
              form stays short. Tapping reveals Business Expense (EXPENSE only),
              Receipt (EXPENSE only), Date & Time, and Notes. */}
          <Pressable
            ref={registerAddEntryTarget('more') as any}
            onPress={() => { hTap(); setShowMore(v => !v); }}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
              borderWidth: 1, borderColor: '#e5e7eb', borderStyle: 'dashed',
              borderRadius: 12, paddingVertical: 12, backgroundColor: '#f9fafb',
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: '#475569', fontSize: 14, fontWeight: '700' }}>
              {showMore ? 'See less' : 'See more'}
            </Text>
            <Ionicons name={showMore ? 'chevron-up' : 'chevron-down'} size={16} color="#475569" />
          </Pressable>

          {showMore && (
            <>
              {/* Business expense toggle (only for EXPENSE) — flags the expense as
                  tax-deductible. Stored as is_business_expense; surfaced with a
                  distinct briefcase/blue indicator in lists + an Analytics summary. */}
              {expenseUi && (
                <View ref={registerAddEntryTarget('business')} collapsable={false}>
                  <FieldLabel>💼 Business Expense</FieldLabel>
                  <Pressable
                    onPress={() => { hTap(); setIsBusiness(!isBusiness); }}
                    style={{
                      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                      borderWidth: 1.5,
                      borderColor: isBusiness ? '#2563eb' : '#e5e7eb',
                      backgroundColor: isBusiness ? '#eff6ff' : '#f9fafb',
                      borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, gap: 12,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                      <Text style={{ fontSize: 20 }}>{isBusiness ? '💼' : '🧾'}</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#111827', fontSize: 14, fontWeight: '700' }}>
                          Is this a business expense?
                        </Text>
                        <Text style={{ color: '#6b7280', fontSize: 11, marginTop: 1 }}>
                          Tax-deductible · tracked separately in Analytics
                        </Text>
                      </View>
                    </View>
                    <View style={{
                      width: 46, height: 28, borderRadius: 14, padding: 3,
                      backgroundColor: isBusiness ? '#2563eb' : '#cbd5e1',
                      alignItems: isBusiness ? 'flex-end' : 'flex-start', justifyContent: 'center',
                    }}>
                      <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#ffffff' }} />
                    </View>
                  </Pressable>
                </View>
              )}

              {/* Receipt photo (only for EXPENSE) — uses CALC palette since this
                  modal stays on the white "Add Entry" sheet regardless of theme. */}
              {expenseUi && (
                <View>
                  <FieldLabel>🧾 Receipt (optional)</FieldLabel>
                  {receiptUri ? (
                    <View style={{
                      flexDirection: 'row', alignItems: 'center', gap: 12,
                      borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 12,
                      padding: 10, backgroundColor: '#f9fafb',
                    }}>
                      <Image
                        source={{ uri: receiptUri }}
                        style={{ width: 64, height: 64, borderRadius: 8, backgroundColor: '#e5e7eb' }}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#111827', fontSize: 14, fontWeight: '700' }}>
                          Receipt attached
                        </Text>
                        <Text style={{ color: '#6b7280', fontSize: 12, marginTop: 2 }}>
                          Tap remove to clear
                        </Text>
                      </View>
                      <Pressable
                        onPress={onRemoveReceipt}
                        style={({ pressed }) => ({
                          backgroundColor: '#fee2e2',
                          borderWidth: 1, borderColor: '#fca5a5',
                          borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8,
                          opacity: pressed ? 0.85 : 1,
                        })}
                      >
                        <Text style={{ color: '#b91c1c', fontWeight: '700', fontSize: 12 }}>Remove</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable
                      onPress={onPickReceipt}
                      style={({ pressed }) => ({
                        flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                        gap: 8,
                        borderWidth: 1.5, borderColor: '#cbd5e1', borderStyle: 'dashed',
                        borderRadius: 12, paddingVertical: 14, backgroundColor: '#f9fafb',
                        opacity: pressed ? 0.85 : 1,
                        transform: [{ scale: pressed ? 0.98 : 1 }],
                      })}
                    >
                      <Ionicons name="camera" size={18} color="#475569" />
                      <Text style={{ color: '#475569', fontSize: 14, fontWeight: '700' }}>
                        Attach Receipt Photo
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}

              {/* Date & Time — defaults to "now" on a fresh entry. Tap to pick a
                  custom date/time. The picker renders inline on iOS (spinner) and
                  as a system modal on Android. */}
              <View ref={registerAddEntryTarget('date')} collapsable={false}>
                <FieldLabel>📅 Date & Time</FieldLabel>
                <Pressable
                  onPress={() => { hTap(); onToggleDatePicker(); }}
                  style={({ pressed }) => ({
                    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                    borderWidth: 1, borderColor: showDatePicker ? '#facc15' : '#e5e7eb',
                    borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12,
                    backgroundColor: '#f9fafb',
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                    style={{ flex: 1, marginRight: 8, color: '#111827', fontSize: 14, fontWeight: '700' }}
                  >
                    {/* Show the US/Eastern wall-clock the entry will actually file
                        under (Today/Yesterday are EST), so the label matches the
                        saved day even for non-EST users. */}
                    {entryDate.toLocaleDateString('en-US', { timeZone: getUserTz(), weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                    {'  ·  '}
                    {entryDate.toLocaleTimeString('en-US', { timeZone: getUserTz(), hour: 'numeric', minute: '2-digit', hour12: true })}
                  </Text>
                  <Ionicons name={showDatePicker ? 'chevron-up' : 'chevron-down'} size={16} color="#6b7280" />
                </Pressable>
                {showDatePicker && Platform.OS === 'ios' && (
                  <View style={{ marginTop: 8, backgroundColor: '#fff', borderRadius: 12, overflow: 'hidden' }}>
                    <DateTimePicker
                      // The native picker edits DEVICE-local fields; feed it the
                      // account-zone wall-clock of the instant and convert back
                      // on change so a traveling user's "9:00 AM" means 9:00 AM
                      // in their account zone (matching the label + bucketing).
                      value={instantToPickerDate(entryDate)}
                      mode="datetime"
                      display="spinner"
                      // Force the iOS spinner to render with black wheel text on
                      // the white modal background. Without these the wheel text
                      // can come out white-on-white when the device is in dark
                      // mode (the modal itself is hard-coded light).
                      themeVariant="light"
                      textColor="#000000"
                      accentColor="#000000"
                      onChange={(_, selected) => {
                        if (selected) onChangeDate(pickerDateToInstant(selected));
                      }}
                      maximumDate={new Date(Date.now() + 24 * 60 * 60 * 1000)}
                    />
                  </View>
                )}
                {/* Android: mode="datetime" is iOS-only and hard-crashes the
                    native picker, so run a two-step date → time dialog flow.
                    Each system dialog fires onChange exactly once (set or
                    dismissed). */}
                {showDatePicker && Platform.OS === 'android' && androidPickerStage === 'date' && (
                  <DateTimePicker
                    value={instantToPickerDate(entryDate)}
                    mode="date"
                    display="default"
                    onChange={(event, selected) => {
                      if (event.type !== 'set' || !selected) {
                        setAndroidPickerStage('date');
                        onToggleDatePicker();
                        return;
                      }
                      // Carry the existing ACCOUNT-zone time-of-day onto the newly
                      // picked day, then ask for the time in step 2. All math on
                      // the shifted picker Date; convert back to a real instant.
                      const cur = instantToPickerDate(entryDate);
                      const next = new Date(selected);
                      next.setHours(cur.getHours(), cur.getMinutes(), 0, 0);
                      onChangeDate(pickerDateToInstant(next));
                      setAndroidPickerStage('time');
                    }}
                    maximumDate={new Date(Date.now() + 24 * 60 * 60 * 1000)}
                  />
                )}
                {showDatePicker && Platform.OS === 'android' && androidPickerStage === 'time' && (
                  <DateTimePicker
                    value={instantToPickerDate(entryDate)}
                    mode="time"
                    display="default"
                    onChange={(event, selected) => {
                      setAndroidPickerStage('date');
                      onToggleDatePicker();
                      // The time dialog returns device-local fields carrying the
                      // account-zone wall-clock (we seeded it shifted) — unshift.
                      if (event.type === 'set' && selected) onChangeDate(pickerDateToInstant(selected));
                    }}
                  />
                )}
              </View>

              {/* Notes */}
              <View ref={registerAddEntryTarget('notes')} collapsable={false}>
                <FieldLabel>📝 Notes (optional)</FieldLabel>
                <FormInput
                  value={note}
                  onChangeText={setNote}
                  placeholder="Add any notes..."
                  multiline
                />
              </View>
            </>
          )}
        </LinearGradient>
      </View>
    </View>
  );
}

// ─── Add Entry Modal ───────────────────────────────────────────────────────────
type AddEntryPrefill = { type?: 'REVENUE' | 'EXPENSE'; amount?: string };
function AddEntryModal({ visible, onClose, prefill, editing, defaultDate }: {
  visible: boolean;
  onClose: () => void;
  prefill?: AddEntryPrefill;
  editing?: Entry;
  // For NEW entries: the date the dashboard is currently viewing (e.g. the user
  // swiped to Yesterday). The modal seeds `entryDate` to this so a new entry is
  // filed under the day the user is looking at, not always "today". Undefined =>
  // use live now (today / aggregate periods).
  defaultDate?: Date;
}) {
  const { PRIMARY, ON_PRIMARY } = useTheme();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const [step, setStep]           = useState<'calc' | 'details'>('calc');
  // Guided walkthrough plumbing: the tour drives the form (calc/details step,
  // entry type) and scrolls cut-off anchors into view.
  const aeScrollRef = useRef<ScrollView>(null);
  const aeScrollY = useRef(0);
  useEffect(() => {
    if (!visible) return;
    aeScrollY.current = 0; // fresh open always starts at the top
    registerAddEntryController({
      goCalc: () => setStep('calc'),
      goDetails: () => setStep('details'),
      setEntryType: (t) => setEntryType(t),
    });
    registerAddEntryScroller((dy) => {
      const y = Math.max(0, aeScrollY.current + dy);
      aeScrollRef.current?.scrollTo({ y, animated: true });
      aeScrollY.current = y; // scrollTo doesn't fire onScroll synchronously
    });
    return () => { registerAddEntryController(null); registerAddEntryScroller(null); };
  }, [visible]);
  const [amount, setAmount]       = useState('0');
  const [mode, setMode]           = useState<'add' | 'subtract'>('add');
  // Selection key: an EntryType for built-ins, or 'CUSTOMTYPE:<name>' for a
  // user-created earnings type (see lib/platforms.ts).
  const [entryType, setEntryType] = useState<string>('ORDER');
  // Selection key: an AppType for built-ins, or 'CUSTOM:<name>' for a
  // user-created platform (see lib/platforms.ts).
  const [app, setApp]             = useState<string>('DOORDASH');
  // User-created platforms — server list via React Query, seeded instantly
  // from the AsyncStorage mirror so the pills show on cold start / offline.
  const platformsQuery = useQuery({
    queryKey: ['platforms'],
    queryFn: async () => {
      const list = await api.getPlatforms();
      writePlatformsMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorPlatforms, setMirrorPlatforms] = useState<UserPlatform[]>([]);
  useEffect(() => {
    let cancelled = false;
    readPlatformsMirror().then(list => { if (!cancelled) setMirrorPlatforms(list); });
    return () => { cancelled = true; };
  }, []);
  const customPlatforms = platformsQuery.data ?? mirrorPlatforms;
  // Feed the module-level style registry so colorForCustomName/iconForCustomName
  // return the user's chosen color/icon everywhere (charts, calendar, rows).
  useEffect(() => { applyPlatformStyles(customPlatforms); }, [customPlatforms]);
  // User-created earnings types — same query + AsyncStorage-mirror pattern.
  const entryTypesQuery = useQuery({
    queryKey: ['entryTypes'],
    queryFn: async () => {
      const list = await api.getEntryTypes();
      writeEntryTypesMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorEntryTypes, setMirrorEntryTypes] = useState<UserEntryType[]>([]);
  useEffect(() => {
    let cancelled = false;
    readEntryTypesMirror().then(list => { if (!cancelled) setMirrorEntryTypes(list); });
    return () => { cancelled = true; };
  }, []);
  const customEntryTypes = entryTypesQuery.data ?? mirrorEntryTypes;
  useEffect(() => { applyEntryTypeStyles(customEntryTypes); }, [customEntryTypes]);
  // User-created expense categories + hidden built-ins — same query +
  // AsyncStorage-mirror pattern as platforms/types.
  const expenseCatsQuery = useQuery({
    queryKey: ['expenseCats'],
    queryFn: async () => {
      const list = await api.getExpenseCategories();
      writeExpenseCatsMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorExpenseCats, setMirrorExpenseCats] = useState<UserExpenseCategory[]>([]);
  useEffect(() => {
    let cancelled = false;
    readExpenseCatsMirror().then(list => { if (!cancelled) setMirrorExpenseCats(list); });
    return () => { cancelled = true; };
  }, []);
  const customExpenseCats = expenseCatsQuery.data ?? mirrorExpenseCats;
  const hiddenCatsQuery = useQuery({
    queryKey: ['hiddenExpenseCats'],
    queryFn: async () => {
      const list = await api.getHiddenExpenseCategories();
      writeHiddenCatsMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorHiddenCats, setMirrorHiddenCats] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    readHiddenCatsMirror().then(list => { if (!cancelled) setMirrorHiddenCats(list); });
    return () => { cancelled = true; };
  }, []);
  const hiddenCats = hiddenCatsQuery.data ?? mirrorHiddenCats;
  // Hidden BUILT-IN platform / type pills — same query + mirror pattern.
  const hiddenPlatformsQuery = useQuery({
    queryKey: ['hiddenPlatforms'],
    queryFn: async () => {
      const list = await api.getHiddenPlatforms();
      writeHiddenPlatformsMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorHiddenPlatforms, setMirrorHiddenPlatforms] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    readHiddenPlatformsMirror().then(list => { if (!cancelled) setMirrorHiddenPlatforms(list); });
    return () => { cancelled = true; };
  }, []);
  const hiddenPlatforms = hiddenPlatformsQuery.data ?? mirrorHiddenPlatforms;
  const hiddenTypesQuery = useQuery({
    queryKey: ['hiddenEntryTypes'],
    queryFn: async () => {
      const list = await api.getHiddenEntryTypes();
      writeHiddenTypesMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorHiddenTypes, setMirrorHiddenTypes] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    readHiddenTypesMirror().then(list => { if (!cancelled) setMirrorHiddenTypes(list); });
    return () => { cancelled = true; };
  }, []);
  const hiddenTypes = hiddenTypesQuery.data ?? mirrorHiddenTypes;
  // The BASE EntryType behind the current selection. Custom income types
  // behave like BONUS; custom expense types like EXPENSE. Falls back to the
  // edited row's stored base type when the custom type was deleted meanwhile.
  const effectiveEntryType: EntryType = useMemo(() => {
    if (!isCustomTypeKey(entryType)) return entryType as EntryType;
    const name = customTypeNameFromKey(entryType).trim().toLowerCase();
    const row = customEntryTypes.find(t => t.name.trim().toLowerCase() === name);
    if (row) return row.kind === 'expense' ? 'EXPENSE' : 'BONUS';
    if (editing?.custom_type && customTypeKey(editing.custom_type) === entryType) {
      return editing.type;
    }
    return 'BONUS';
  }, [entryType, customEntryTypes, editing]);
  // Per-user label overrides for the BUILT-IN Platform/Type pills. Same
  // pattern as platforms: server list via React Query + AsyncStorage mirror
  // for cold start / offline. `applyLabelOverrides` feeds the module-level
  // map that entryAppLabel/platformLabel/typeLabel read everywhere.
  const labelsQuery = useQuery({
    queryKey: ['labelOverrides'],
    queryFn: async () => {
      const list = await api.getLabelOverrides();
      writeLabelsMirror(list).catch(() => {});
      return list;
    },
    staleTime: 5 * 60 * 1000,
  });
  const [mirrorLabels, setMirrorLabels] = useState<LabelOverride[]>([]);
  useEffect(() => {
    let cancelled = false;
    readLabelsMirror().then(list => { if (!cancelled) setMirrorLabels(list); });
    return () => { cancelled = true; };
  }, []);
  const labelOverrides = labelsQuery.data ?? mirrorLabels;
  useEffect(() => { applyLabelOverrides(labelOverrides); }, [labelOverrides]);
  const platformOptions = useMemo(() => ([
    // Hidden built-ins stay visible while they're the current selection (e.g.
    // editing an old entry logged under a since-hidden platform).
    ...APPS.filter(a => !hiddenPlatforms.includes(a.key) || a.key === app)
      .map(a => ({ key: a.key as string, label: platformLabel(a.key), color: a.color })),
    ...customPlatforms.map(p => ({
      // No emoji unless the user explicitly picked one — platforms are
      // uniform (color dot + name) by default.
      key: customKey(p.name),
      label: p.icon ? `${p.icon} ${p.name}` : p.name,
      // Read the chosen color from the row directly (not the registry) so the
      // memo recomputes deterministically from its own deps.
      color: p.color || colorForCustomName(p.name),
    })),
  ]), [customPlatforms, labelOverrides, hiddenPlatforms, app]);
  // Type pills are split into the two financial contexts so the form only
  // ever shows options relevant to the active mode (Revenue vs Expense).
  // Custom income types live with the revenue built-ins; custom expense
  // types live with the Expense built-in. If the current selection is a
  // custom type that no longer exists (deleted while editing an old entry),
  // a synthetic pill keeps it visible/selected until the user changes it.
  const typeOptions = useMemo(() => {
    // Hidden built-ins stay visible while they're the current selection (e.g.
    // editing an old entry logged under a since-hidden type). ORDER / EXPENSE
    // can now be hidden too, as long as their mode keeps at least one visible
    // type (enforced in hideBuiltinType + server-side).
    const revenue = [
      ...(['ORDER', 'BONUS', 'CANCELLATION'] as const)
        .filter(k => !hiddenTypes.includes(k) || k === entryType)
        .map(k => ({ key: k as string, label: typeLabel(k, k === 'ORDER' ? 'Order' : k === 'BONUS' ? 'Bonus' : 'Cancellation') })),
      ...customEntryTypes.filter(t => t.kind !== 'expense').map(t => ({
        key: customTypeKey(t.name),
        label: t.icon ? `${t.icon} ${t.name}` : t.name,
      })),
    ];
    const expense = [
      ...(['EXPENSE'] as const)
        .filter(k => !hiddenTypes.includes(k) || k === entryType)
        .map(k => ({ key: k as string, label: typeLabel(k, 'Expense') })),
      ...customEntryTypes.filter(t => t.kind === 'expense').map(t => ({
        key: customTypeKey(t.name),
        label: t.icon ? `${t.icon} ${t.name}` : t.name,
      })),
    ];
    const active = effectiveEntryType === 'EXPENSE' ? expense : revenue;
    if (isCustomTypeKey(entryType) && !active.some(o => o.key === entryType)) {
      active.push({ key: entryType, label: customTypeNameFromKey(entryType) });
    }
    return active;
  }, [labelOverrides, customEntryTypes, effectiveEntryType, entryType, hiddenTypes]);
  // Revenue ↔ Expense mode switch: reset to the mode's default type and clear
  // any state that only makes sense in the other mode, so no stale platform /
  // category / miles ride along on the saved entry or linger in the UI.
  const entryKind: 'revenue' | 'expense' = effectiveEntryType === 'EXPENSE' ? 'expense' : 'revenue';
  const switchEntryKind = (k: 'revenue' | 'expense') => {
    if (k === entryKind) return;
    if (k === 'expense') {
      setEntryType(defaultExpenseType());
      setMode('subtract');
      setMiles('');
      setMinutes('');
    } else {
      setEntryType(defaultRevenueType());
      setMode('add');
      setCategory(defaultCategory());
      setIsBusiness(false);
      setReceiptUri(null);
      setReceiptDataUri(null);
    }
  };
  // Add/rename-platform prompt state. When `renamingPlatform` is set the
  // modal is in RENAME mode for that user-created platform; otherwise ADD.
  const [addPlatformVisible, setAddPlatformVisible] = useState(false);
  const [newPlatformName, setNewPlatformName] = useState('');
  // Optional identity for custom platforms: null = "Auto" (stable hash color,
  // no icon). Only shown in ADD / RENAME mode — built-in label edits keep
  // their brand colors.
  const [newPlatformColor, setNewPlatformColor] = useState<string | null>(null);
  const [newPlatformIcon, setNewPlatformIcon] = useState<string | null>(null);
  const [addPlatformBusy, setAddPlatformBusy] = useState(false);
  const [addPlatformError, setAddPlatformError] = useState<string | null>(null);
  const [renamingPlatform, setRenamingPlatform] = useState<UserPlatform | null>(null);
  // Custom earnings-type editor modes for the same shared prompt modal:
  // `addingEntryType` = ADD a new type; `renamingEntryType` = rename/restyle
  // an existing one. `newTypeKind` only applies to ADD (kind is fixed after).
  const [addingEntryType, setAddingEntryType] = useState(false);
  const [renamingEntryType, setRenamingEntryType] = useState<UserEntryType | null>(null);
  const [newTypeKind, setNewTypeKind] = useState<'income' | 'expense'>('income');
  // Custom expense-category editor modes for the same shared prompt modal.
  const [addingCategory, setAddingCategory] = useState(false);
  const [renamingCategory, setRenamingCategory] = useState<UserExpenseCategory | null>(null);
  // When set, the modal edits a BUILT-IN pill label (cosmetic per-user
  // override; the underlying key stored on entries never changes).
  const [editingLabel, setEditingLabel] = useState<{ kind: 'platform' | 'type' | 'heading'; key: string; defaultLabel: string } | null>(null);
  // Heading editor only: the emoji shown before the section title. Uses the
  // native keyboard (full device emoji range); clamped to ONE grapheme on save.
  const [newHeadingEmoji, setNewHeadingEmoji] = useState('');
  // Built-in ExpenseCategory value or 'CUSTOMCAT:<name>' selection key.
  const [category, setCategory]  = useState<string>('GAS');
  // Category pill options: visible built-ins (hidden ones filtered out, but
  // NEVER the currently-selected one while editing an old entry) + customs.
  const categoryOptions = useMemo(() => ([
    // Keep the currently-selected built-in visible even when hidden, so
    // editing an old entry filed under a since-hidden category still shows
    // its pill selected until the user changes it.
    ...EXPENSE_CATS.filter(c => !hiddenCats.includes(c) || c === category).map(c => ({
      key: c as string,
      label: `${EXPENSE_EMOJIS[c]} ${c}`,
    })),
    ...customExpenseCats.map(c => ({
      key: customCatKey(c.name),
      label: c.icon ? `${c.icon} ${c.name}` : `🏷️ ${c.name}`,
    })),
  ]), [customExpenseCats, hiddenCats, category]);
  const [miles, setMiles]         = useState('');
  const [minutes, setMinutes]     = useState('');
  const [note, setNote]           = useState('');
  const [receiptUri, setReceiptUri]       = useState<string | null>(null);
  const [receiptDataUri, setReceiptDataUri] = useState<string | null>(null);
  // Tax-deductible flag for EXPENSE entries (the "business expense?" toggle).
  const [isBusiness, setIsBusiness] = useState(false);
  // Date/time the entry should be filed under. Defaults to "now" — backend
  // accepts `date`/`time` strings (interpreted in US/Eastern) and converts
  // to UTC. Editing flow seeds this from the entry's existing timestamp.
  const [entryDate, setEntryDate]   = useState<Date>(() => new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  // `entryDate` is seeded when the modal OPENS, not when the user taps Save, so
  // its time component is the open-time. If the modal was opened earlier (app
  // launched, backgrounded then resumed, or the user lingered while filling in
  // the form) a plain "now" entry would silently save that stale open-time
  // (e.g. always "9:28am") instead of the real save instant. We only want the
  // live save-time when the user did NOT deliberately pick a date/time and the
  // entry isn't being backdated to a past day. `dateTouchedRef` flips true the
  // moment the user changes the picker; `pendingInstantRef` carries the instant
  // we actually saved so the optimistic row matches the payload.
  const dateTouchedRef = useRef(false);
  const pendingInstantRef = useRef<Date | null>(null);
  // Synchronous double-submit guard for Save (mutation.isPending lags a render).
  const savingRef = useRef(false);
  // True while the platform was auto-filled from the last-used order platform
  // and the user hasn't manually overridden it. Drives the "Last used: …" hint.
  const [appAutoFilled, setAppAutoFilled] = useState(false);
  // The async last-used read can resolve after the user has already picked a
  // platform or switched the entry type. These refs let the late callback bail
  // out instead of clobbering a manual choice or an EXPENSE→Other nudge.
  const appTouchedRef = useRef(false);
  const entryTypeRef  = useRef<string>(entryType);
  useEffect(() => { entryTypeRef.current = entryType; }, [entryType]);

  // First VISIBLE defaults — hardcoding ORDER / DOORDASH / GAS resurrected
  // hidden pills (the options filter keeps the current selection visible even
  // when hidden, so a hidden default reappeared on every new draft).
  const defaultRevenueType = () => {
    const builtin = (['ORDER', 'BONUS', 'CANCELLATION'] as const).find(k => !hiddenTypes.includes(k));
    if (builtin) return builtin as string;
    const custom = customEntryTypes.find(t => t.kind !== 'expense');
    return custom ? customTypeKey(custom.name) : 'ORDER';
  };
  const defaultExpenseType = () => {
    if (!hiddenTypes.includes('EXPENSE')) return 'EXPENSE';
    const custom = customEntryTypes.find(t => t.kind === 'expense');
    return custom ? customTypeKey(custom.name) : 'EXPENSE';
  };
  const defaultPlatform = () => {
    const builtin = APPS.find(a => !hiddenPlatforms.includes(a.key));
    if (builtin) return builtin.key as string;
    return customPlatforms[0] ? customKey(customPlatforms[0].name) : 'OTHER';
  };
  const defaultCategory = () => {
    if (!hiddenCats.includes('GAS')) return 'GAS';
    const builtin = EXPENSE_CATS.find(c => !hiddenCats.includes(c));
    if (builtin) return builtin as string;
    return customExpenseCats[0] ? customCatKey(customExpenseCats[0].name) : 'OTHER';
  };

  const reset = () => {
    setStep('calc'); setAmount('0'); setMode('add');
    setEntryType(defaultRevenueType()); setApp(defaultPlatform()); setCategory(defaultCategory());
    setMiles(''); setMinutes(''); setNote('');
    setReceiptUri(null); setReceiptDataUri(null);
    setIsBusiness(false);
    setEntryDate(new Date()); setShowDatePicker(false);
    dateTouchedRef.current = false; pendingInstantRef.current = null;
    setAppAutoFilled(false);
  };

  // Create a new custom platform: instant local dup check, then POST. On
  // success the new platform is merged into the ['platforms'] cache (and the
  // AsyncStorage mirror) so EVERY platform selector shows it immediately, and
  // it becomes the current selection without leaving the form.
  const submitNewPlatform = async () => {
    const name = newPlatformName.trim();
    if (!name || addPlatformBusy) return;
    const dup = findDuplicatePlatform(name, customPlatforms);
    if (dup) {
      setAddPlatformError(dup === 'builtin' ? 'That platform is already built in.' : 'You already added that platform.');
      return;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const created = await api.addPlatform(name, newPlatformColor, newPlatformIcon);
      queryClient.setQueryData<UserPlatform[]>(['platforms'], (old) => {
        const list = Array.isArray(old) ? old : customPlatforms;
        if (list.some(p => p.name.trim().toLowerCase() === created.name.trim().toLowerCase())) return list;
        const next = [...list, created];
        writePlatformsMirror(next).catch(() => {});
        return next;
      });
      // Also update the local mirror-backed state so the pill shows even if
      // the query cache hasn't hydrated yet (cold start / offline seed path).
      setMirrorPlatforms(prev => prev.some(p => p.name.trim().toLowerCase() === created.name.trim().toLowerCase()) ? prev : [...prev, created]);
      handleAppChange(customKey(created.name));
      setAddPlatformVisible(false);
      setNewPlatformName('');
      setNewPlatformColor(null);
      setNewPlatformIcon(null);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to add platform. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Long-press on a platform pill: user-created platforms open the rename
  // prompt; built-ins open the label-override editor (cosmetic, per-user).
  const handleEditPlatform = (key: string) => {
    if (!isCustomKey(key)) {
      const def = APPS.find(a => a.key === key)?.label ?? key;
      setEditingLabel({ kind: 'platform', key, defaultLabel: def });
      setRenamingPlatform(null);
      setNewPlatformName(platformLabel(key));
      setAddPlatformError(null);
      setAddPlatformVisible(true);
      return;
    }
    const name = customNameFromKey(key);
    const row = customPlatforms.find(p => p.name === name);
    if (!row) return;
    setRenamingPlatform(row);
    setEditingLabel(null);
    setNewPlatformName(row.name);
    setNewPlatformColor(row.color ?? null);
    setNewPlatformIcon(row.icon ?? null);
    setAddPlatformError(null);
    setAddPlatformVisible(true);
  };

  // Long-press on a Type pill: user-created types open the rename/restyle
  // prompt; built-ins open the label-override editor (cosmetic, per-user).
  const handleEditType = (key: string) => {
    if (isCustomTypeKey(key)) {
      const name = customTypeNameFromKey(key);
      const row = customEntryTypes.find(t => t.name === name);
      if (!row) return;
      setRenamingEntryType(row);
      setAddingEntryType(false);
      setRenamingPlatform(null);
      setEditingLabel(null);
      setNewPlatformName(row.name);
      setNewPlatformColor(row.color ?? null);
      setNewPlatformIcon(row.icon ?? null);
      setAddPlatformError(null);
      setAddPlatformVisible(true);
      return;
    }
    const defaults: Record<EntryType, string> = { ORDER: 'Order', BONUS: 'Bonus', EXPENSE: 'Expense', CANCELLATION: 'Cancellation' };
    const k = key as EntryType;
    setEditingLabel({ kind: 'type', key: k, defaultLabel: defaults[k] });
    setRenamingPlatform(null);
    setRenamingEntryType(null);
    setAddingEntryType(false);
    setNewPlatformName(typeLabel(k, defaults[k]));
    setAddPlatformError(null);
    setAddPlatformVisible(true);
  };

  // Long-press on the "Platform" / "Type" SECTION HEADING itself (Revenue
  // form): rename the heading title (display-only, per-account, 12-char cap).
  const handleRenameHeading = (key: 'PLATFORM' | 'TYPE') => {
    const def = key === 'PLATFORM' ? 'Platform' : 'Type';
    setEditingLabel({ kind: 'heading', key, defaultLabel: def });
    setNewHeadingEmoji(headingEmoji(key));
    setRenamingPlatform(null);
    setRenamingEntryType(null);
    setAddingEntryType(false);
    setRenamingCategory(null);
    setAddingCategory(false);
    setNewPlatformName(headingLabel(key, def));
    setAddPlatformError(null);
    setAddPlatformVisible(true);
  };
  // Current heading titles — recomputed whenever overrides change so the form
  // updates immediately after a rename. (labelOverrides is the reactive dep;
  // headingLabel reads the module map applyLabelOverrides just refreshed.)
  const platformHeading = useMemo(() => { void labelOverrides; return headingLabel('PLATFORM', 'Platform'); }, [labelOverrides]);
  const typeHeading = useMemo(() => { void labelOverrides; return headingLabel('TYPE', 'Type'); }, [labelOverrides]);
  const platformHeadingEmoji = useMemo(() => { void labelOverrides; return headingEmoji('PLATFORM'); }, [labelOverrides]);
  const typeHeadingEmoji = useMemo(() => { void labelOverrides; return headingEmoji('TYPE'); }, [labelOverrides]);

  // "+ Add" pill on the Type row → open the shared prompt in add-type mode.
  const handleAddType = () => {
    setAddingEntryType(true);
    setRenamingEntryType(null);
    setRenamingPlatform(null);
    setEditingLabel(null);
    setNewPlatformName('');
    setNewPlatformColor(null);
    setNewPlatformIcon(null);
    // Contextual add: the "+ Add" pill lives inside either the Revenue or the
    // Expense mode of the form, so the new type's kind is locked to the mode
    // the user is in — no cross-kind leaks (the prompt hides the kind toggle).
    setNewTypeKind(effectiveEntryType === 'EXPENSE' ? 'expense' : 'income');
    setAddPlatformError(null);
    setAddPlatformVisible(true);
  };

  // "+ Add" pill on the Category row → shared prompt in add-category mode.
  const handleAddCategory = () => {
    setAddingCategory(true);
    setRenamingCategory(null);
    setAddingEntryType(false);
    setRenamingEntryType(null);
    setRenamingPlatform(null);
    setEditingLabel(null);
    setNewPlatformName('');
    setNewPlatformColor(null);
    setNewPlatformIcon(null);
    setAddPlatformError(null);
    setAddPlatformVisible(true);
  };

  // Long-press on a Category pill: user-created categories open the
  // rename/restyle prompt; built-ins offer a per-user "hide" (cosmetic —
  // entries already filed under them are untouched).
  const handleEditCategory = (key: string) => {
    if (isCustomCatKey(key)) {
      const name = customCatNameFromKey(key);
      const row = customExpenseCats.find(c => c.name === name);
      if (!row) return;
      setRenamingCategory(row);
      setAddingCategory(false);
      setRenamingEntryType(null);
      setAddingEntryType(false);
      setRenamingPlatform(null);
      setEditingLabel(null);
      setNewPlatformName(row.name);
      setNewPlatformColor(row.color ?? null);
      setNewPlatformIcon(row.icon ?? null);
      setAddPlatformError(null);
      setAddPlatformVisible(true);
      return;
    }
    // Same resulting-state rule as platforms: block only when ZERO selectable
    // categories (built-in or custom) would remain after this hide.
    const check = canHideBuiltin(EXPENSE_CATS as readonly string[], hiddenCats, key, customExpenseCats.length);
    if (!check.allowed) {
      Alert.alert('Can\u2019t hide', 'At least one expense category must stay visible.');
      return;
    }
    Alert.alert(
      `Hide \u201C${key}\u201D?`,
      `It won\u2019t show when adding entries. Your previous ${key} expenses will still be viewable in the entries list. Restore anytime from \u201C+ Add\u201D.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Hide',
          style: 'destructive',
          onPress: async () => {
            const next = Array.from(new Set([...hiddenCats, key]));
            try {
              const list = await api.setHiddenExpenseCategories(next);
              queryClient.setQueryData<string[]>(['hiddenExpenseCats'], list);
              writeHiddenCatsMirror(list).catch(() => {});
              setMirrorHiddenCats(list);
              if (category === key) {
                const remaining = EXPENSE_CATS.filter(c => !list.includes(c));
                setCategory(remaining.includes('OTHER') ? 'OTHER' : (remaining[0] ?? (customExpenseCats[0] ? customCatKey(customExpenseCats[0].name) : 'OTHER')));
              }
              hTap();
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Failed to hide category. Check your connection and try again.');
            }
          },
        },
      ],
    );
  };

  // Hide a BUILT-IN platform pill (cosmetic — entries untouched). Offered
  // from the built-in rename modal; blocked when it's the last visible pill.
  const hideBuiltinPlatform = (key: string) => {
    const label = platformLabel(key);
    // Validate the RESULTING state, not the current count: the pill row may
    // show an already-hidden platform (retained while it's the current
    // selection), so "what the user sees" can differ from the true visible
    // set. Counting what would remain AFTER this hide is always correct,
    // including when `key` is already in the hidden set (no-op hide).
    const check = canHideBuiltin(APPS.map(a => a.key), hiddenPlatforms, key, customPlatforms.length);
    if (!check.allowed) {
      Alert.alert('Can\u2019t hide', 'At least one platform must stay visible.');
      return;
    }
    Alert.alert(
      `Hide \u201C${label}\u201D?`,
      `It won\u2019t show when adding entries. Your previous ${label} entries will still be viewable in the entries list. Restore anytime from \u201C+ Add\u201D.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Hide',
          style: 'destructive',
          onPress: async () => {
            const next = Array.from(new Set([...hiddenPlatforms, key]));
            try {
              const list = await api.setHiddenPlatforms(next);
              queryClient.setQueryData<string[]>(['hiddenPlatforms'], list);
              writeHiddenPlatformsMirror(list).catch(() => {});
              setMirrorHiddenPlatforms(list);
              // Only reset the selection for a NEW-entry draft. When editing
              // a historical entry, keep its (now hidden) platform selected —
              // the options filter keeps it visible — so saving unrelated
              // changes never silently rewrites the stored platform.
              if (app === key && !editing) {
                // Prefer the neutral OTHER pill over the first brand in the
                // list — falling back to a specific brand (Uber Eats) surprised
                // users who had just hidden their only other platform.
                const remaining = APPS.filter(a => !list.includes(a.key));
                const fallback = remaining.find(a => a.key === 'OTHER') ?? remaining[0];
                setApp(fallback?.key ?? (customPlatforms[0] ? customKey(customPlatforms[0].name) : 'OTHER'));
              }
              setAddPlatformVisible(false);
              setEditingLabel(null);
              hTap();
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Failed to hide platform. Check your connection and try again.');
            }
          },
        },
      ],
    );
  };

  // Restore a hidden built-in platform (from the add-platform prompt).
  // Guarded by the shared busy flag: the PUT is a whole-set replace, so two
  // in-flight restores computed from the same stale array would race
  // (last-writer-wins, one pill stays hidden).
  const restoreHiddenPlatform = async (key: string) => {
    if (addPlatformBusy) return;
    setAddPlatformBusy(true);
    try {
      const list = await api.setHiddenPlatforms(hiddenPlatforms.filter(k => k !== key));
      queryClient.setQueryData<string[]>(['hiddenPlatforms'], list);
      writeHiddenPlatformsMirror(list).catch(() => {});
      setMirrorHiddenPlatforms(list);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to restore platform. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Hide a BUILT-IN type pill. ORDER / EXPENSE may be hidden too, as long as
  // their mode (revenue / expense) keeps at least one visible type — built-in
  // or custom — so the entry form never ends up with an empty Type row.
  const hideBuiltinType = (key: string) => {
    const TYPE_DEFAULTS: Record<string, string> = { ORDER: 'Order', BONUS: 'Bonus', CANCELLATION: 'Cancellation', EXPENSE: 'Expense' };
    const label = typeLabel(key as EntryType, TYPE_DEFAULTS[key] ?? key);
    // "At least one visible per mode" pre-check (server enforces it too).
    const nextHidden = new Set([...hiddenTypes, key]);
    if (key === 'EXPENSE') {
      if (!customEntryTypes.some(t => t.kind === 'expense')) {
        Alert.alert('Can\u2019t hide', 'At least one expense type must stay visible. Add a custom expense type first.');
        return;
      }
    } else {
      const revenueLeft =
        (['ORDER', 'BONUS', 'CANCELLATION'] as const).some(k => !nextHidden.has(k)) ||
        customEntryTypes.some(t => t.kind !== 'expense');
      if (!revenueLeft) {
        Alert.alert('Can\u2019t hide', 'At least one revenue type must stay visible.');
        return;
      }
    }
    Alert.alert(
      `Hide \u201C${label}\u201D?`,
      `It won\u2019t show when adding entries. Your previous ${label} entries will still be viewable in the entries list. Restore anytime from \u201C+ Add\u201D.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Hide',
          style: 'destructive',
          onPress: async () => {
            const next = Array.from(new Set([...hiddenTypes, key]));
            try {
              const list = await api.setHiddenEntryTypes(next);
              queryClient.setQueryData<string[]>(['hiddenEntryTypes'], list);
              writeHiddenTypesMirror(list).catch(() => {});
              setMirrorHiddenTypes(list);
              // Same edit-safety rule as platforms: never rewrite the type on
              // a historical entry being edited. Fall back to the first still-
              // visible type of the SAME mode (ORDER may itself be hidden now).
              if (entryType === key && !editing) {
                const hiddenNow = new Set(list);
                if (key === 'EXPENSE') {
                  const firstExpense = customEntryTypes.find(t => t.kind === 'expense');
                  setEntryType(firstExpense ? customTypeKey(firstExpense.name) : 'EXPENSE');
                } else {
                  const builtin = (['ORDER', 'BONUS', 'CANCELLATION'] as const).find(k => !hiddenNow.has(k));
                  const firstIncome = customEntryTypes.find(t => t.kind !== 'expense');
                  setEntryType(builtin ?? (firstIncome ? customTypeKey(firstIncome.name) : 'ORDER'));
                }
              }
              setAddPlatformVisible(false);
              setEditingLabel(null);
              hTap();
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Failed to hide type. Check your connection and try again.');
            }
          },
        },
      ],
    );
  };

  // Restore a hidden built-in type (from the add-type prompt). Same busy
  // guard as restoreHiddenPlatform — the PUT is a whole-set replace.
  const restoreHiddenType = async (key: string) => {
    if (addPlatformBusy) return;
    setAddPlatformBusy(true);
    try {
      const list = await api.setHiddenEntryTypes(hiddenTypes.filter(k => k !== key));
      queryClient.setQueryData<string[]>(['hiddenEntryTypes'], list);
      writeHiddenTypesMirror(list).catch(() => {});
      setMirrorHiddenTypes(list);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to restore type. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Restore a hidden built-in category (from the add-category prompt).
  const restoreHiddenCategory = async (key: string) => {
    try {
      const list = await api.setHiddenExpenseCategories(hiddenCats.filter(k => k !== key));
      queryClient.setQueryData<string[]>(['hiddenExpenseCats'], list);
      writeHiddenCatsMirror(list).catch(() => {});
      setMirrorHiddenCats(list);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to restore category. Check your connection and try again.');
    }
  };

  // Create a new custom expense category — mirrors submitNewEntryType.
  const submitNewCategory = async () => {
    const name = newPlatformName.trim();
    if (!name || addPlatformBusy) return;
    const dup = findDuplicateExpenseCat(name, customExpenseCats);
    if (dup) {
      setAddPlatformError(dup === 'builtin' ? 'That category is already built in.' : 'You already added that category.');
      return;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const created = await api.addExpenseCategory(name, newPlatformColor, newPlatformIcon);
      queryClient.setQueryData<UserExpenseCategory[]>(['expenseCats'], (old) => {
        const list = Array.isArray(old) ? old : customExpenseCats;
        if (list.some(c => c.name.trim().toLowerCase() === created.name.trim().toLowerCase())) return list;
        const next = [...list, created];
        writeExpenseCatsMirror(next).catch(() => {});
        return next;
      });
      setMirrorExpenseCats(prev => prev.some(c => c.name.trim().toLowerCase() === created.name.trim().toLowerCase()) ? prev : [...prev, created]);
      setCategory(customCatKey(created.name));
      setAddPlatformVisible(false);
      setAddingCategory(false);
      setNewPlatformName('');
      setNewPlatformColor(null);
      setNewPlatformIcon(null);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to add category. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Rename/restyle a custom category. The server carries existing entries
  // over to the new name; we patch caches and refetch entry lists.
  const submitRenameCategory = async () => {
    if (!renamingCategory || addPlatformBusy) return;
    const name = newPlatformName.trim();
    if (!name) return;
    const styleChanged =
      (renamingCategory.color ?? null) !== newPlatformColor ||
      (renamingCategory.icon ?? null) !== newPlatformIcon;
    if (name === renamingCategory.name && !styleChanged) { setAddPlatformVisible(false); setRenamingCategory(null); return; }
    const others = customExpenseCats.filter(c => c.id !== renamingCategory.id);
    const dup = findDuplicateExpenseCat(name, others);
    if (dup && name.toLowerCase() !== renamingCategory.name.toLowerCase()) {
      setAddPlatformError(dup === 'builtin' ? 'That category is already built in.' : 'You already added that category.');
      return;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const updated = await api.renameExpenseCategory(renamingCategory.id, name, newPlatformColor, newPlatformIcon);
      const oldKey = customCatKey(renamingCategory.name);
      const patch = (list: UserExpenseCategory[]) => list.map(c => (c.id === updated.id ? updated : c));
      queryClient.setQueryData<UserExpenseCategory[]>(['expenseCats'], (old) => {
        const next = patch(Array.isArray(old) ? old : customExpenseCats);
        writeExpenseCatsMirror(next).catch(() => {});
        return next;
      });
      setMirrorExpenseCats(prev => patch(prev));
      if (category === oldKey) setCategory(customCatKey(updated.name));
      // Entry rows store the old name — refetch so history follows.
      queryClient.invalidateQueries({ queryKey: ['entries'] });
      queryClient.invalidateQueries({ queryKey: ['rollup'] });
      setAddPlatformVisible(false);
      setRenamingCategory(null);
      setNewPlatformName('');
      setNewPlatformColor(null);
      setNewPlatformIcon(null);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to rename category. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Delete a custom category (confirmed via Alert). Entries filed under it
  // are kept — they store the safe enum OTHER — only the pill goes away.
  const submitDeleteCategory = () => {
    if (!renamingCategory || addPlatformBusy) return;
    const row = renamingCategory;
    // Resulting-state guard (server enforces it too): deleting the last
    // custom category while every built-in is hidden leaves zero options.
    const remainingAfter =
      EXPENSE_CATS.filter(c => !hiddenCats.includes(c)).length + customExpenseCats.length - 1;
    if (remainingAfter < 1) {
      Alert.alert('Can\u2019t delete', 'At least one expense category must stay visible. Restore a built-in category first.');
      return;
    }
    Alert.alert(
      `Delete \u201C${row.name}\u201D?`,
      'The category is removed from your selector. Expenses you already logged under it stay in your history and stats.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setAddPlatformBusy(true);
            setAddPlatformError(null);
            try {
              await api.deleteExpenseCategory(row.id);
              const drop = (list: UserExpenseCategory[]) => list.filter(c => c.id !== row.id);
              queryClient.setQueryData<UserExpenseCategory[]>(['expenseCats'], (old) => {
                const next = drop(Array.isArray(old) ? old : customExpenseCats);
                writeExpenseCatsMirror(next).catch(() => {});
                return next;
              });
              setMirrorExpenseCats(prev => drop(prev));
              if (category === customCatKey(row.name)) setCategory('OTHER');
              setAddPlatformVisible(false);
              setRenamingCategory(null);
              setNewPlatformName('');
              hTap();
            } catch (e: any) {
              setAddPlatformError(e?.message || 'Failed to delete category. Check your connection and try again.');
            } finally {
              setAddPlatformBusy(false);
            }
          },
        },
      ],
    );
  };

  // Create a new custom earnings type — mirrors submitNewPlatform: instant
  // local dup check, POST, merge into the ['entryTypes'] cache + mirror, and
  // select the new type without leaving the form.
  const submitNewEntryType = async () => {
    const name = newPlatformName.trim();
    if (!name || addPlatformBusy) return;
    const dup = findDuplicateEntryType(name, customEntryTypes);
    if (dup) {
      setAddPlatformError(dup === 'builtin' ? 'That type is already built in.' : 'You already added that type.');
      return;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const created = await api.addEntryType(name, newTypeKind, newPlatformColor, newPlatformIcon);
      queryClient.setQueryData<UserEntryType[]>(['entryTypes'], (old) => {
        const list = Array.isArray(old) ? old : customEntryTypes;
        if (list.some(t => t.name.trim().toLowerCase() === created.name.trim().toLowerCase())) return list;
        const next = [...list, created];
        writeEntryTypesMirror(next).catch(() => {});
        return next;
      });
      setMirrorEntryTypes(prev => prev.some(t => t.name.trim().toLowerCase() === created.name.trim().toLowerCase()) ? prev : [...prev, created]);
      setEntryType(customTypeKey(created.name));
      setAddPlatformVisible(false);
      setAddingEntryType(false);
      setNewPlatformName('');
      setNewPlatformColor(null);
      setNewPlatformIcon(null);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to add type. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Rename/restyle a custom earnings type. The server carries existing
  // entries over to the new name; we patch caches and refetch entry lists.
  const submitRenameEntryType = async () => {
    if (!renamingEntryType || addPlatformBusy) return;
    const name = newPlatformName.trim();
    if (!name) return;
    const styleChanged =
      (renamingEntryType.color ?? null) !== newPlatformColor ||
      (renamingEntryType.icon ?? null) !== newPlatformIcon;
    if (name === renamingEntryType.name && !styleChanged) { setAddPlatformVisible(false); setRenamingEntryType(null); return; }
    const others = customEntryTypes.filter(t => t.id !== renamingEntryType.id);
    const dup = findDuplicateEntryType(name, others);
    if (dup && name.toLowerCase() !== renamingEntryType.name.toLowerCase()) {
      setAddPlatformError(dup === 'builtin' ? 'That type is already built in.' : 'You already added that type.');
      return;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const updated = await api.renameEntryType(renamingEntryType.id, name, newPlatformColor, newPlatformIcon);
      const oldKey = customTypeKey(renamingEntryType.name);
      const patch = (list: UserEntryType[]) => list.map(t => (t.id === updated.id ? updated : t));
      queryClient.setQueryData<UserEntryType[]>(['entryTypes'], (old) => {
        const next = patch(Array.isArray(old) ? old : customEntryTypes);
        writeEntryTypesMirror(next).catch(() => {});
        return next;
      });
      setMirrorEntryTypes(prev => patch(prev));
      if (entryType === oldKey) setEntryType(customTypeKey(updated.name));
      // Entry rows store the old name — refetch so history follows.
      queryClient.invalidateQueries({ queryKey: ['entries'] });
      queryClient.invalidateQueries({ queryKey: ['rollup'] });
      setAddPlatformVisible(false);
      setRenamingEntryType(null);
      setNewPlatformName('');
      setNewPlatformColor(null);
      setNewPlatformIcon(null);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to rename type. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Delete a custom earnings type (confirmed via Alert). Entries logged under
  // it are kept — they store a safe base type — only the pill goes away.
  const submitDeleteEntryType = () => {
    if (!renamingEntryType || addPlatformBusy) return;
    const row = renamingEntryType;
    Alert.alert(
      `Delete \u201C${row.name}\u201D?`,
      'The type is removed from your selector. Entries you already logged under it stay in your history and stats.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setAddPlatformBusy(true);
            setAddPlatformError(null);
            try {
              await api.deleteEntryType(row.id);
              const drop = (list: UserEntryType[]) => list.filter(t => t.id !== row.id);
              queryClient.setQueryData<UserEntryType[]>(['entryTypes'], (old) => {
                const next = drop(Array.isArray(old) ? old : customEntryTypes);
                writeEntryTypesMirror(next).catch(() => {});
                return next;
              });
              setMirrorEntryTypes(prev => drop(prev));
              if (entryType === customTypeKey(row.name)) setEntryType('ORDER');
              setAddPlatformVisible(false);
              setRenamingEntryType(null);
              setNewPlatformName('');
              hTap();
            } catch (e: any) {
              setAddPlatformError(e?.message || 'Failed to delete type. Check your connection and try again.');
            } finally {
              setAddPlatformBusy(false);
            }
          },
        },
      ],
    );
  };

  // Save (or reset, when label === null) a built-in pill label override.
  const submitLabelOverride = async (labelArg?: string | null) => {
    if (!editingLabel || addPlatformBusy) return;
    const isHeading = editingLabel.kind === 'heading';
    const label = labelArg === null ? null : (labelArg ?? newPlatformName).trim();
    // Headings allow saving with an empty title (= default title, custom
    // emoji may still apply); pill renames still require a name.
    if (label === '' && !isHeading) return;
    // Heading titles carry a hard 12-char cap. maxLength already blocks typing
    // past it, but never rely on the UI alone — validate before persisting.
    if (isHeading && label !== null && headingCharCount(label) > MAX_HEADING_LEN) {
      setAddPlatformError(`Titles are limited to ${MAX_HEADING_LEN} characters.`);
      return;
    }
    // Typing the default name back = reset to default.
    const effective = label !== null && label.toLowerCase() === editingLabel.defaultLabel.toLowerCase() ? null : label;
    // Heading emoji: one grapheme; the default emoji (or blank) = reset ('').
    // labelArg === null is the explicit Reset button — clear the emoji too.
    let emojiToSend: string | undefined;
    if (isHeading) {
      const key = editingLabel.key as 'PLATFORM' | 'TYPE';
      const g = labelArg === null ? '' : firstGrapheme(newHeadingEmoji);
      emojiToSend = g === DEFAULT_HEADING_EMOJI[key] ? '' : g;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const list = await api.setLabelOverride(editingLabel.kind, editingLabel.key, effective ?? (isHeading ? '' : null), emojiToSend);
      queryClient.setQueryData<LabelOverride[]>(['labelOverrides'], list);
      writeLabelsMirror(list).catch(() => {});
      setMirrorLabels(list);
      applyLabelOverrides(list);
      setAddPlatformVisible(false);
      setEditingLabel(null);
      setNewPlatformName('');
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to save the label. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Rename a custom platform: PUT to the server (which also carries the
  // user's existing entries over to the new name), then patch the
  // ['platforms'] cache + AsyncStorage mirror and refresh entry lists so
  // every row shows the new label. Keeps the current selection pointed at
  // the renamed platform.
  const submitRenamePlatform = async () => {
    if (!renamingPlatform || addPlatformBusy) return;
    const name = newPlatformName.trim();
    if (!name) return;
    const styleChanged =
      (renamingPlatform.color ?? null) !== newPlatformColor ||
      (renamingPlatform.icon ?? null) !== newPlatformIcon;
    if (name === renamingPlatform.name && !styleChanged) { setAddPlatformVisible(false); setRenamingPlatform(null); return; }
    const others = customPlatforms.filter(p => p.id !== renamingPlatform.id);
    const dup = findDuplicatePlatform(name, others);
    if (dup && name.toLowerCase() !== renamingPlatform.name.toLowerCase()) {
      setAddPlatformError(dup === 'builtin' ? 'That platform is already built in.' : 'You already added that platform.');
      return;
    }
    setAddPlatformBusy(true);
    setAddPlatformError(null);
    try {
      const updated = await api.renamePlatform(renamingPlatform.id, name, newPlatformColor, newPlatformIcon);
      const oldKey = customKey(renamingPlatform.name);
      const patch = (list: UserPlatform[]) => list.map(p => (p.id === updated.id ? updated : p));
      queryClient.setQueryData<UserPlatform[]>(['platforms'], (old) => {
        const next = patch(Array.isArray(old) ? old : customPlatforms);
        writePlatformsMirror(next).catch(() => {});
        return next;
      });
      setMirrorPlatforms(prev => patch(prev));
      if (app === oldKey) setApp(customKey(updated.name));
      // Migrate the persisted last-used-platform key too, or the next modal
      // open would auto-select the stale old name and save entries under it.
      // (Skipped in Demo Mode: the sandbox must never touch this device-wide
      // preference — a demo platform rename could otherwise rewrite it.)
      if (!isDemoActive()) AsyncStorage.getItem(LAST_ORDER_APP_KEY).then((stored) => {
        if (stored === oldKey) {
          AsyncStorage.setItem(LAST_ORDER_APP_KEY, customKey(updated.name)).catch(() => {});
        }
      }).catch(() => {});
      // Entry rows/labels store the old name — refetch so history follows.
      queryClient.invalidateQueries({ queryKey: ['entries'] });
      queryClient.invalidateQueries({ queryKey: ['rollup'] });
      setAddPlatformVisible(false);
      setRenamingPlatform(null);
      setNewPlatformName('');
      setNewPlatformColor(null);
      setNewPlatformIcon(null);
      hTap();
    } catch (e: any) {
      setAddPlatformError(e?.message || 'Failed to rename platform. Check your connection and try again.');
    } finally {
      setAddPlatformBusy(false);
    }
  };

  // Delete a user-created platform (confirmed via Alert). The server keeps
  // any entries logged under it (they store the name as a plain string), so
  // only the selector pill disappears — history/stats are unaffected.
  const submitDeletePlatform = () => {
    if (!renamingPlatform || addPlatformBusy) return;
    const row = renamingPlatform;
    // Resulting-state guard (server enforces it too): deleting the last
    // custom platform while every built-in is hidden leaves zero options.
    const remainingAfter =
      APPS.filter(a => !hiddenPlatforms.includes(a.key)).length + customPlatforms.length - 1;
    if (remainingAfter < 1) {
      Alert.alert('Can\u2019t delete', 'At least one platform must stay visible. Restore a built-in platform first.');
      return;
    }
    Alert.alert(
      `Delete \u201C${row.name}\u201D?`,
      'The platform is removed from your selector. Entries you already logged under it stay in your history and stats.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setAddPlatformBusy(true);
            setAddPlatformError(null);
            try {
              await api.deletePlatform(row.id);
              const drop = (list: UserPlatform[]) => list.filter(p => p.id !== row.id);
              queryClient.setQueryData<UserPlatform[]>(['platforms'], (old) => {
                const next = drop(Array.isArray(old) ? old : customPlatforms);
                writePlatformsMirror(next).catch(() => {});
                return next;
              });
              setMirrorPlatforms(prev => drop(prev));
              const deletedKey = customKey(row.name);
              if (app === deletedKey) setApp('OTHER');
              // Clear the persisted last-used key so the next modal open
              // can't auto-select a platform that no longer exists.
              // (Skipped in Demo Mode — sandbox never touches this preference.)
              if (!isDemoActive()) AsyncStorage.getItem(LAST_ORDER_APP_KEY).then((stored) => {
                if (stored === deletedKey) {
                  AsyncStorage.removeItem(LAST_ORDER_APP_KEY).catch(() => {});
                }
              }).catch(() => {});
              setAddPlatformVisible(false);
              setRenamingPlatform(null);
              setNewPlatformName('');
              hTap();
            } catch (e: any) {
              setAddPlatformError(e?.message || 'Failed to delete platform. Check your connection and try again.');
            } finally {
              setAddPlatformBusy(false);
            }
          },
        },
      ],
    );
  };

  // User manually changed the platform → drop the auto-fill flag (and its hint)
  // and mark the picker "touched" so a late last-used read can't overwrite it.
  const handleAppChange = (a: string) => {
    appTouchedRef.current = true;
    setApp(a);
    setAppAutoFilled(false);
  };

  // Reseed the entry's date to the live "now" every time the modal opens for a
  // NEW entry. `entryDate` is otherwise only set at mount and inside reset()
  // (which runs at CLOSE time), so when the app stays mounted across the EST
  // midnight rollover (e.g. backgrounded overnight) the first order of the new
  // day would inherit yesterday's stale date and — via easternDateTime — get
  // filed under Yesterday. Editing seeds entryDate from the row, so skip then.
  useEffect(() => {
    if (!visible || editing) return;
    // Seed a NEW entry to the day the dashboard is viewing (Yesterday/N-days-back)
    // so it's filed under that day; falls back to live now for today/aggregates.
    setEntryDate(defaultDate ?? new Date());
    // Fresh open → the user hasn't deliberately chosen a date/time yet, so a
    // plain save should use the live save-instant (see handleSave).
    dateTouchedRef.current = false;
    pendingInstantRef.current = null;
  }, [visible, editing, defaultDate]);

  // Apply widget-driven prefill whenever the modal opens with a prefill set.
  // Skipped when we're in edit mode — `editing` takes precedence.
  useEffect(() => {
    if (!visible || !prefill || editing) return;
    if (prefill.type === 'EXPENSE') {
      setEntryType('EXPENSE'); setMode('subtract'); setApp('OTHER'); setCategory('OTHER');
    } else if (prefill.type === 'REVENUE') {
      setEntryType('ORDER'); setMode('add');
    }
    if (prefill.amount && /^\d+(\.\d+)?$/.test(prefill.amount)) {
      setAmount(prefill.amount);
    }
  }, [visible, prefill, editing]);

  // Default new ORDER entries to the platform the user last logged an order
  // against (persisted in AsyncStorage). Read fresh from storage on each open
  // so we always reflect the latest save. Skipped for edits and for EXPENSE
  // prefills (expenses keep defaulting to OTHER).
  useEffect(() => {
    if (!visible) return;
    // Fresh open → no manual interaction yet.
    appTouchedRef.current = false;
    if (editing || prefill?.type === 'EXPENSE') return;
    // Demo Mode: don't read the real user's persisted preference into the
    // sandbox (isolation runs both ways).
    if (isDemoActive()) return;
    let cancelled = false;
    AsyncStorage.getItem(LAST_ORDER_APP_KEY).then((stored) => {
      // Bail if the modal closed, the user already picked a platform, or the
      // entry is no longer an ORDER (e.g. switched to EXPENSE) — never clobber
      // a manual choice or the EXPENSE→Other default with this late read.
      if (cancelled || !stored) return;
      if (appTouchedRef.current || entryTypeRef.current !== 'ORDER') return;
      // The key is written ONLY on a successful ORDER save, so any stored value
      // (including OTHER) reflects a real order platform and is safe to restore.
      // Built-in keys are validated against VALID_APPS; a 'CUSTOM:<name>' key
      // is accepted as-is — worst case (platform since removed server-side)
      // the entry still saves as OTHER + that name, which is harmless.
      if (VALID_APPS.has(stored) || isCustomKey(stored)) {
        setApp(stored);
        setAppAutoFilled(true);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [visible, prefill, editing]);

  // Editing an existing entry: prefill every field from the server row and
  // jump straight to the details step (skip the calculator pad). The amount
  // is stored signed in the DB; we strip the sign and set the `mode` to
  // recover the +/- intent.
  useEffect(() => {
    if (!visible || !editing) return;
    const amt = Math.abs(Number(editing.amount));
    setAmount(amt.toString());
    setMode(editing.amount < 0 ? 'subtract' : 'add');
    setEntryType(typeKeyForEntry(editing));
    setApp(keyForEntry(editing));
    setCategory(editing.custom_category ? customCatKey(editing.custom_category) : ((editing.category as ExpenseCategory) || 'GAS'));
    setMiles(editing.distance_miles ? String(editing.distance_miles) : '');
    setMinutes(editing.duration_minutes ? String(editing.duration_minutes) : '');
    setNote(editing.note || '');
    setReceiptUri(editing.receipt_url || null);
    setReceiptDataUri(editing.receipt_url || null);
    setIsBusiness(!!editing.is_business_expense);
    setEntryDate(parseServerDate(editing.timestamp));
    setStep('details');
  }, [visible, editing]);

  // One-way nudge: when the user switches to EXPENSE and the platform is still
  // the initial DoorDash default, flip to "Other" (gas station / parking etc.
  // don't belong to a delivery app). We deliberately do NOT auto-revert on the
  // way back to revenue — if the user picked OTHER on purpose we'd erase that
  // choice. `reset()` restores DOORDASH when the modal closes & re-opens.
  useEffect(() => {
    if (effectiveEntryType === 'EXPENSE' && (app === 'DOORDASH' || appAutoFilled)) {
      setApp('OTHER');
      setAppAutoFilled(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryType, effectiveEntryType]);

  // Image-picker helpers — request permissions, then offer Camera vs Library
  // via Alert (matches iOS conventions). We store the local `uri` for the
  // thumbnail and the `data:image/jpeg;base64,…` payload for the backend
  // (web client persists receipts the same way — no separate upload endpoint).
  // Backend caps receipt_url at 2 MB (MAX_RECEIPT_BYTES in backend/schemas.py).
  // Raw camera photos at quality:0.6 from a modern iPhone are still 3–7 MB
  // once base64-encoded, which hits the cap and the server returns 422.
  // We downscale to 1280px max edge and re-compress at 0.5 JPEG — that
  // keeps a typical receipt well under 500 KB while staying legible.
  const handleAssetResult = async (asset: ImagePicker.ImagePickerAsset | undefined) => {
    if (!asset) return;
    try {
      const manipulated = await ImageManipulator.manipulateAsync(
        asset.uri,
        [{ resize: { width: 1280 } }],
        { compress: 0.5, format: ImageManipulator.SaveFormat.JPEG, base64: true },
      );
      setReceiptUri(manipulated.uri);
      if (manipulated.base64) {
        setReceiptDataUri(`data:image/jpeg;base64,${manipulated.base64}`);
      } else {
        setReceiptDataUri(null);
      }
    } catch (e) {
      // Fall back to the raw asset (may still hit the 2 MB cap, but better
      // than silently dropping the receipt).
      setReceiptUri(asset.uri);
      if (asset.base64) {
        const mime = asset.mimeType || 'image/jpeg';
        setReceiptDataUri(`data:${mime};base64,${asset.base64}`);
      } else {
        setReceiptDataUri(null);
      }
    }
  };
  const pickFromCamera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Camera access denied', 'Enable camera access in Settings to take receipt photos.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => Linking.openSettings() },
      ]);
      return;
    }
    // base64:false — we re-encode in handleAssetResult after downscaling.
    const res = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      quality: 1, base64: false, allowsEditing: false,
    });
    if (!res.canceled) await handleAssetResult(res.assets[0]);
  };
  const pickFromLibrary = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Photo access denied', 'Enable photo access in Settings to attach a receipt.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: () => Linking.openSettings() },
      ]);
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1, base64: false, allowsEditing: false,
    });
    if (!res.canceled) await handleAssetResult(res.assets[0]);
  };
  const onPickReceipt = () => {
    Alert.alert(
      'Attach Receipt',
      'Choose a source',
      [
        { text: 'Take Photo',   onPress: pickFromCamera },
        { text: 'Choose from Library', onPress: pickFromLibrary },
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  };
  const onRemoveReceipt = () => {
    setReceiptUri(null); setReceiptDataUri(null);
  };

  const mutation = useMutation({
    mutationFn: api.createEntry,
    // Optimistic update: patch every cached `['rollup', ...]` query the
    // instant the user taps Save so the dashboard KPI numbers tick up before
    // the network round-trip resolves. Both the entries list AND the rollup
    // KPIs are scoped per-window via keyWindowContainsDate, so this is correct
    // for ANY entry date (today, backdated, or while viewing a navigated
    // day/week/month) — not just today.
    onMutate: async (vars) => {
      const now = new Date();

      // ---- Entries list: optimistic prepend into EVERY cached ['entries'] list.
      // Works for any date — the server invalidation will refetch each window
      // and drop the row from any list whose timeframe doesn't actually contain
      // the entry's timestamp. Brief (<200ms) cross-window flash is acceptable
      // and far better than the previous "wait for the server" experience.
      //
      // ONLY cancel in-flight fetches for windows that already HOLD data — those
      // are the only ones whose optimistic patch an incoming response could
      // stomp (the patch loops below skip data-less windows entirely). Cancelling
      // a window's FIRST fetch (no data yet — e.g. right after a cold start or
      // after swiping to a fresh period) left that query pending forever when
      // the save fell into the offline queue (negative id → onSuccess skips the
      // invalidation that would normally restart it), so the dashboard showed
      // the loading skeleton — "cleared" — until a chip tap changed the key.
      await cancelQueriesWithData(queryClient, ['entries']);
      const prevEntries = queryClient.getQueriesData<Entry[]>({ queryKey: ['entries'] });
      // The synthetic row MUST carry the same instant convention the server
      // stores (UTC). The History list sorts via parseServerDate(), which
      // treats a tz-less timestamp as UTC; building the synthetic ts from the
      // EST wall-clock strings (`${date}T${time}:00`, no 'Z') made a brand-new
      // "now" entry get parsed ~4-5h in the PAST, so it sorted BELOW recent
      // rows and didn't appear at the top until an app restart refetched the
      // real UTC row. `entryDate` is the actual instant the user picked (the
      // EST date/time sent to the API are just its projection), so its ISO
      // string ('Z'-suffixed UTC) sorts correctly and matches the server row.
      // Truncate to the MINUTE: the server only stores HH:MM (easternDateTime
      // drops seconds), so building the synthetic from the exact instant left
      // sub-minute seconds on the optimistic row. That made the row sort to a
      // slightly different "spot" than the minute-quantized server row, so a
      // freshly-added entry jumped position once the real row landed on reopen.
      // Minute-truncating here makes the optimistic instant byte-identical to
      // what the server returns (EST→UTC offsets are whole minutes), so the
      // position is stable before and after the refetch.
      // `pendingInstantRef` is the exact instant handleSave decided to file under
      // (live save-time for a plain new entry; otherwise the picked/backdated
      // entryDate). Use it so the optimistic row's timestamp matches the payload
      // and the server row — falling back to entryDate defensively.
      const saveInstant = pendingInstantRef.current ?? entryDate;
      const syntheticTs = new Date(Math.floor(saveInstant.getTime() / 60000) * 60000).toISOString();
      const syntheticEntry: Entry = {
        id: -Date.now(), // unique negative id so it can't collide with real rows
        timestamp: syntheticTs,
        type: vars.type,
        app: vars.app,
        custom_app: vars.custom_app ?? null,
        custom_type: vars.custom_type ?? null,
        custom_category: vars.custom_category ?? null,
        // EXPENSE and CANCELLATION are outflows — the server normalizes both to
        // negative amounts, so the optimistic row must match or a cancellation
        // briefly shows as positive revenue.
        amount: (vars.type === 'EXPENSE' || vars.type === 'CANCELLATION')
          ? -Math.abs(vars.amount || 0)
          : Math.abs(vars.amount || 0),
        distance_miles: vars.distance_miles || 0,
        duration_minutes: vars.duration_minutes || 0,
        category: vars.category,
        note: vars.note,
        receipt_url: vars.receipt_url,
        is_business_expense: vars.is_business_expense,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      };
      // Scope the optimistic prepend to ONLY the cached windows whose date range
      // actually contains the entry's EST date. The old behavior inserted into
      // EVERY ['entries'] window and relied on the onSuccess invalidation to drop
      // the row from non-matching windows — but that reconciliation is SKIPPED
      // when the POST fails and the entry is merely queued offline (negative id),
      // leaving the synthetic row stuck on every day. Scoping here fixes that at
      // the source. Insert preserving timestamp-desc ordering via parseServerDate
      // (the SAME comparator the History list uses) so the synthetic 'Z'-suffixed
      // ISO ts and the server's tz-less UTC strings compare as real instants.
      const estDateStr = vars.date || fmtUTCDate(estTodayUTC());
      for (const [key, old] of prevEntries) {
        if (!old || !keyWindowContainsDate(key as unknown[], estDateStr)) continue;
        const next = [syntheticEntry, ...(old as Entry[])];
        next.sort((a, b) => parseServerDate(b.timestamp).getTime() - parseServerDate(a.timestamp).getTime());
        queryClient.setQueryData(key, next);
      }

      // ---- Rollup KPIs: patch EVERY cached window whose date range actually
      // contains this entry's EST date (the SAME keyWindowContainsDate scoping as
      // the entries list above and the edit flow below). This was previously gated
      // to today-only, which left a BACKDATED new entry — or one added while
      // viewing a navigated day / week / month — updating the History list but NOT
      // the KPI cards / Profit Hero / Goal bar. Those numbers then only corrected
      // after a cold restart refetched the truth (and for a queued/offline add the
      // onSuccess invalidation is skipped entirely, so it never corrected until the
      // next foreground drain) — i.e. the "new entry doesn't show until I reopen
      // the app" report for any non-today save. Adding the entry's magnitude to a
      // CONTAINING window's totals is correct no matter which day inside that
      // window the entry falls on, and the window scoping prevents it from
      // inflating windows that don't contain the date. The onSuccess invalidation
      // still reconciles the exact numbers ~200ms later when the save persists.
      await cancelQueriesWithData(queryClient, ['rollup']);
      const prevRollup = applyOptimisticCreateRollup(queryClient, vars, estDateStr);
      // Close the modal immediately so the user sees the already-patched
      // dashboard right away, instead of waiting for the network round-trip
      // to the backend (which can be slow / cold-start). Use a neutral tap
      // haptic here — the *success* notification haptic is reserved for
      // onSuccess so we don't signal success on an entry that later 4xx-fails
      // and gets rolled back in onError.
      hTap();
      reset();
      onClose();
      return { prev: prevRollup, prevEntries, syntheticId: syntheticEntry.id };
    },
    onSuccess: (_data, vars, ctx) => {
      // Getting Started milestones — the entry saved (or queued offline, which
      // still lands), so first-order / first-expense checks off.
      if (vars.type === 'EXPENSE') markGettingStartedMilestone('expense');
      else if (vars.type === 'ORDER' || vars.type === 'BONUS') markGettingStartedMilestone('revenue');
      // `createEntry` returns a synthetic, NEGATIVE-id Entry when the POST
      // failed (flaky network while driving) and the entry was only QUEUED
      // offline — the server does NOT have the row yet. Invalidating in that
      // case refetches stale server data and WIPES the optimistic dashboard
      // patch, so the KPI ticks up for a moment and then snaps back to the old
      // number (it only "sticks" after the queue drains on next foreground —
      // i.e. after the user reopens the app). So only reconcile with the
      // server when the entry was actually persisted (positive id); otherwise
      // keep the optimistic state and let the foreground drain in _layout.tsx
      // invalidate once the row really lands.
      const persisted = typeof _data?.id === 'number' && _data.id > 0;
      if (persisted) {
        // Swap the optimistic synthetic-id row for the real server row IN PLACE
        // so the list immediately carries the real (positive) id. Without this
        // the row keeps its negative synthetic id until the async refetch lands,
        // and a delete/edit fired in that window targets an id the server never
        // had → 404 ("Failed to delete" on the first attempt, works on retry).
        if (ctx?.syntheticId !== undefined) {
          queryClient.setQueriesData<Entry[]>({ queryKey: ['entries'] }, (old) =>
            Array.isArray(old) ? old.map(e => (e.id === ctx.syntheticId ? _data : e)) : old,
          );
        }
        // Centralized "entry data changed" invalidation — converges the
        // dashboard lists AND the Analytics modal's separate cache keys so a
        // newly-added entry shows everywhere instantly (no 30s staleTime gap).
        invalidateEntryData(queryClient);
      } else {
        // Queued-offline save: skipping invalidateEntryData protects the
        // optimistic patches from being wiped by stale server data — but any
        // ACTIVE window left with NO data (its first fetch raced this save)
        // holds no optimistic patch to protect, and with the invalidation
        // skipped nothing would ever fetch it → the dashboard skeleton sticks
        // until the user changes period. Refetch just those data-less windows.
        const noData = { predicate: (q: { state: { data?: unknown } }) => q.state.data === undefined, type: 'active' as const };
        queryClient.refetchQueries({ queryKey: ['rollup'], ...noData });
        queryClient.refetchQueries({ queryKey: ['entries'], ...noData });
      }
      hNotifyOk();
      // Satisfying cash-register "ka-ching" on a successful save. This is the
      // single save path for BOTH manual adds and iOS widget quick-adds (the
      // widget deep-links into this same modal/mutation), so it covers both.
      // No-ops when the Settings sound toggle is off or in an OTA-only build
      // that predates the expo-av native module.
      playKaching();
      // Re-author the queued motivation notifications so the evening recap
      // reflects this save (foreground-only refresh misses in-session saves).
      notifyEarningsChanged();
      // Remember the last app the user logged revenue against — the Add Entry
      // modal defaults new orders to it (read back via LAST_ORDER_APP_KEY).
      if (vars.type === 'ORDER' && vars.app && !isDemoActive()) {
        // Store the SELECTION key (custom platforms as 'CUSTOM:<name>') so the
        // next open re-selects the exact same pill, not the generic OTHER.
        // (Skipped in Demo Mode so a sandbox save can't set the default for a
        // later real account.)
        const key = vars.custom_app ? customKey(vars.custom_app) : vars.app;
        AsyncStorage.setItem(LAST_ORDER_APP_KEY, key).catch(() => {});
      }
    },
    onError: (_err, _vars, ctx) => {
      // Roll back both optimistic patches using the snapshots we took in
      // onMutate, then invalidate to be doubly sure we converge on truth.
      if (ctx?.prev) {
        for (const [key, data] of ctx.prev) {
          queryClient.setQueryData(key, data);
        }
      }
      if (ctx?.prevEntries) {
        for (const [key, data] of ctx.prevEntries) {
          queryClient.setQueryData(key, data);
        }
      }
      invalidateEntryData(queryClient);
      Alert.alert('Error', 'Failed to save entry.');
    },
  });

  // PUT mutation used only in the "edit existing entry" flow.
  // Optimistic update so an EDIT reflects on the dashboard INSTANTLY (KPI
  // cards, Profit Hero, Goal bar) instead of waiting for the network round-
  // trip — mirroring the create/delete optimistic flows. We apply the NET
  // delta (new − old) of the edited row to every cached `['rollup']` query and
  // swap the row in every cached `['entries']` list; the onSuccess invalidation
  // reconciles ~200ms later (and corrects any window that didn't actually
  // contain the row). Snapshots are kept for an exact rollback on error.
  const updateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: Partial<EntryCreate> }) => api.updateEntry(id, patch),
    onMutate: async ({ id, patch }) => {
      // Guarded cancels: only kill in-flight fetches for windows that already
      // hold data. Cancelling a window's FIRST fetch strands it pending with
      // no data (empty screen until full restart) when the edit is queued
      // offline or errors. See queryInvalidation.ts / the create-flow comment.
      await cancelQueriesWithData(queryClient, ['rollup']);
      await cancelQueriesWithData(queryClient, ['entries']);
      const prevRollup  = queryClient.getQueriesData<Rollup>({ queryKey: ['rollup'] });
      const prevEntries = queryClient.getQueriesData<Entry[]>({ queryKey: ['entries'] });

      // Locate the pre-edit row (prefer the cache; fall back to the `editing`
      // prop that populated the form) so we can compute an exact delta.
      const cachedOld = prevEntries
        .flatMap(([, list]) => list ?? [])
        .find(e => e.id === id);
      const oldEntry = cachedOld ?? editing;
      if (!oldEntry) { hTap(); reset(); onClose(); return { prevRollup, prevEntries }; }

      // Amount is SIGNED (expenses/cancellations negative). Re-derive the new
      // sign from the (possibly changed) TYPE exactly like the backend does
      // (PUT /entries normalizes: EXPENSE/CANCELLATION → negative, else
      // positive, using abs of the magnitude) so a type-flip edit
      // (ORDER↔EXPENSE) patches the dashboard in the correct direction.
      const pos = (n: number) => (n >= 0 ? n : 0);
      const oldSigned = Number(oldEntry.amount) || 0;
      const effType = patch.type ?? oldEntry.type;
      const rawMag = Math.abs(patch.amount != null ? Number(patch.amount) : oldSigned);
      const newSigned = (effType === 'EXPENSE' || effType === 'CANCELLATION') ? -rawMag : rawMag;
      const oldMiles  = Number(oldEntry.distance_miles) || 0;
      const newMiles  = patch.distance_miles != null ? Number(patch.distance_miles) : oldMiles;
      const oldMin    = Number(oldEntry.duration_minutes) || 0;
      const newMin    = patch.duration_minutes != null ? Number(patch.duration_minutes) : oldMin;

      // A date/time edit can MOVE the row out of (or into) a cached window, so a
      // single net delta applied to EVERY window is wrong: the net delta for a
      // pure date move is 0, which left the CURRENTLY-VIEWED window's KPI/profit
      // number unchanged optimistically — it then only corrected after a cold
      // app restart refetched the truth ("dashboard number stays the same until
      // you exit the app"). Scope each window exactly like the create flow
      // (keyWindowContainsDate): a window keeps the row → apply the net delta; a
      // window the row LEFT → subtract its full old contribution; a window the
      // row ENTERED → add its full new contribution; untouched → no change.
      // `oldEstDate` is the row's pre-edit EST calendar day (how the server
      // buckets it); `newEstDate` is the edited day (handleSave always sends
      // `patch.date`, falling back defensively to the old day).
      const oldEstDate = easternDateTime(parseServerDate(oldEntry.timestamp)).date;
      const newEstDate = patch.date ?? oldEstDate;
      const oldRev = pos(oldSigned),  oldExp = pos(-oldSigned);
      const newRev = pos(newSigned),  newExp = pos(-newSigned);
      const oldHours = oldMin / 60,   newHours = newMin / 60;
      for (const [key, old] of prevRollup) {
        if (!old) continue;
        const oldIn = keyWindowContainsDate(key as unknown[], oldEstDate);
        const newIn = keyWindowContainsDate(key as unknown[], newEstDate);
        if (!oldIn && !newIn) continue;
        let dRev: number, dExp: number, dMi: number, dHr: number;
        if (oldIn && newIn) {
          dRev = newRev - oldRev; dExp = newExp - oldExp;
          dMi = newMiles - oldMiles; dHr = newHours - oldHours;
        } else if (oldIn) {
          dRev = -oldRev; dExp = -oldExp; dMi = -oldMiles; dHr = -oldHours;
        } else {
          dRev = newRev; dExp = newExp; dMi = newMiles; dHr = newHours;
        }
        const revenue  = old.revenue  + dRev;
        const expenses = old.expenses + dExp;
        const profit   = revenue - expenses;
        const miles    = old.miles + dMi;
        const hours    = old.hours + dHr;
        queryClient.setQueryData(key, {
          ...old,
          revenue,
          expenses,
          profit,
          miles,
          hours,
          dollars_per_mile: miles > 0 ? profit / miles : 0,
          goal_progress: old.goal?.target_profit
            ? profit / old.goal.target_profit
            : old.goal_progress ?? null,
        });
      }

      // Recompute the row's timestamp if its date/time changed, then swap the
      // row in every cached entries list (re-sorting to keep timestamp-desc).
      // When the user changed the date/time, reuse the SAME instant convention
      // as the create path — `entryDate.toISOString()` (UTC, 'Z'-suffixed) —
      // which is exactly what the server stores (it localizes the EST date/time
      // to UTC). The previous code built a tz-LESS Eastern string here, which
      // parseServerDate then read as UTC (~4-5h off), so an edited row landed in
      // the wrong position until an app restart refetched the real UTC row.
      const now = new Date();
      // Minute-truncate to match the server (which stores HH:MM, no seconds), so
      // an edited row keeps the exact same instant/position the refetch returns.
      const newTs = (patch.date || patch.time)
        ? new Date(Math.floor(entryDate.getTime() / 60000) * 60000).toISOString()
        : oldEntry.timestamp;
      queryClient.setQueriesData<Entry[]>({ queryKey: ['entries'] }, (old) => {
        if (!Array.isArray(old)) return old;
        const next = old.map(e => e.id === id ? {
          ...e,
          type: patch.type ?? e.type,
          app: patch.app ?? e.app,
          custom_app: patch.custom_app !== undefined ? patch.custom_app : e.custom_app,
          custom_type: patch.custom_type !== undefined ? patch.custom_type : e.custom_type,
          custom_category: patch.custom_category !== undefined ? patch.custom_category : e.custom_category,
          amount: newSigned,
          distance_miles: newMiles,
          duration_minutes: newMin,
          category: patch.category ?? e.category,
          note: patch.note ?? e.note,
          receipt_url: patch.receipt_url ?? e.receipt_url,
          is_business_expense: patch.is_business_expense ?? e.is_business_expense,
          timestamp: newTs,
          updated_at: now.toISOString(),
        } : e);
        // Sort via parseServerDate (the SAME comparator the create flow and the
        // History list use) so mixed timestamp formats — server tz-less UTC,
        // synthetic/edit 'Z'-suffixed ISO — are compared as real instants, not
        // raw strings. Newest first.
        next.sort((a, b) => parseServerDate(b.timestamp).getTime() - parseServerDate(a.timestamp).getTime());
        return next;
      });

      // Close the modal right away so the user lands on the already-patched
      // dashboard, identical to the create flow. Neutral tap haptic here; the
      // success haptic fires in onSuccess once the server confirms.
      hTap();
      reset();
      onClose();
      return { prevRollup, prevEntries };
    },
    onSuccess: () => {
      invalidateEntryData(queryClient);
      hNotifyOk();
      // Edited amounts change today's profit → refresh notification content.
      notifyEarningsChanged();
    },
    onError: (e, _vars, ctx) => {
      if (ctx?.prevRollup)  for (const [key, data] of ctx.prevRollup)  queryClient.setQueryData(key, data);
      if (ctx?.prevEntries) for (const [key, data] of ctx.prevEntries) queryClient.setQueryData(key, data);
      // A 404 "Entry not found" means the row in our local cache no longer
      // exists on the server (e.g. it was deleted on another device or removed
      // during a platform sync) — the id is real/positive but stale, so the
      // id<=0 guard in handleSave can't catch it. Don't surface the raw 404
      // JSON; instead force a full resync so the phantom row drops out of every
      // cached window (including this YESTERDAY/period view), then tell the user
      // plainly. parseServerDate/sort stay consistent because the refetch
      // replaces the lists wholesale.
      const msg = (e as Error)?.message || '';
      const isStaleEntry = msg.includes('404') || /not\s*found/i.test(msg);
      invalidateEntryData(queryClient);
      if (isStaleEntry) {
        queryClient.refetchQueries({ queryKey: ['entries'] });
        Alert.alert(
          'Entry no longer exists',
          'This entry was removed (it may have been deleted on another device or cleaned up during a sync). Your list has been refreshed.',
        );
      } else {
        Alert.alert('Error', msg || 'Failed to update entry.');
      }
    },
  });

  const handleSave = () => {
    // Synchronous reentrancy guard: `mutation.isPending` only flips after the
    // next render, so two rapid taps could both pass a pending-based check and
    // create duplicate rows (each call mints its own idempotency key).
    if (savingRef.current) return;
    const num = parseFloat(amount);
    if (!num || num <= 0) { Alert.alert('Invalid amount', 'Enter an amount > 0'); return; }
    // Resolve the instant to file the entry under. `entryDate` is seeded when the
    // modal OPENS, so for a plain new entry its time component is the open-time,
    // not the save-time — if the modal/app was opened earlier (launched, resumed,
    // or the user lingered) the entry would silently save that stale open-time
    // (e.g. always "9:28am"). Use the LIVE save instant unless the user is editing,
    // deliberately picked a date/time (`dateTouchedRef`), or the entry is being
    // backdated to a viewed past day (`defaultDate`). Stash it in
    // `pendingInstantRef` so the optimistic row's timestamp matches the payload.
    const useLiveNow = !editing && !dateTouchedRef.current && !defaultDate;
    const saveInstant = useLiveNow ? new Date() : entryDate;
    pendingInstantRef.current = saveInstant;
    // Format the instant → ('YYYY-MM-DD', 'HH:MM') in US/Eastern wall-clock.
    // The backend interprets these strings as EST and the Today/Yesterday views are
    // EST-based, so we MUST emit Eastern (NOT device-local) components — otherwise a
    // non-EST user's first order after the EST midnight rollover (e.g. 9pm Pacific)
    // gets mislabeled and lands in Yesterday. Reuses the CSV exporter's helper.
    const { date: dateStr, time: timeStr } = easternDateTime(saveInstant);
    // A custom platform selection ('CUSTOM:<name>') maps to app=OTHER with the
    // name carried in custom_app. On edit, send custom_app: null explicitly
    // when switching back to a built-in so the server clears the old name.
    const isCustom = isCustomKey(app);
    // A custom TYPE selection ('CUSTOMTYPE:<name>') maps to its safe BASE type
    // (BONUS for income customs, EXPENSE for expense customs — that's exactly
    // effectiveEntryType) with the name carried in custom_type. On edit, send
    // custom_type: null explicitly when switching back to a built-in type so
    // the server clears the old name.
    const isCustomType = isCustomTypeKey(entryType);
    // A custom CATEGORY selection ('CUSTOMCAT:<name>') maps to the safe enum
    // category OTHER with the name carried in custom_category. On edit, send
    // custom_category: null explicitly when switching back to a built-in.
    const isCustomCat = isCustomCatKey(category);
    const payload: Partial<EntryCreate> = {
      type: (isCustomType ? effectiveEntryType : entryType) as EntryType,
      custom_type: isCustomType ? customTypeNameFromKey(entryType) : (editing ? null : undefined),
      app: (isCustom ? 'OTHER' : app) as AppType,
      custom_app: isCustom ? customNameFromKey(app) : (editing ? null : undefined),
      amount: mode === 'subtract' ? -num : num,
      distance_miles: miles ? parseFloat(miles) : undefined,
      duration_minutes: minutes ? parseInt(minutes) : undefined,
      category: effectiveEntryType === 'EXPENSE' ? ((isCustomCat ? 'OTHER' : category) as ExpenseCategory) : undefined,
      custom_category: effectiveEntryType === 'EXPENSE' && isCustomCat
        ? customCatNameFromKey(category)
        : (editing ? null : undefined),
      note: note || undefined,
      receipt_url: effectiveEntryType === 'EXPENSE' && receiptDataUri ? receiptDataUri : undefined,
      is_business_expense: effectiveEntryType === 'EXPENSE' ? isBusiness : false,
      date: dateStr,
      time: timeStr,
    };
    if (editing) {
      // A negative id is an offline-created entry that has not reached the
      // server yet. `api.updateEntry` deliberately supports it by patching its
      // queued create payload in place, so the eventual upload uses the user's
      // corrected details. Do NOT block this edit — the old <= 0 guard made a
      // perfectly editable pending entry look permanently stuck "saving."
      savingRef.current = true;
      updateMutation.mutate({ id: editing.id, patch: payload }, {
        onSettled: () => { savingRef.current = false; },
      });
    } else {
      savingRef.current = true;
      mutation.mutate(payload as EntryCreate, {
        onSettled: () => { savingRef.current = false; },
      });
    }
  };
  const isSaving = mutation.isPending || updateMutation.isPending;

  const isExp = mode === 'subtract';

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => { reset(); onClose(); }}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: CALC.CARD_BG }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Yellow header bar — static View ensures iOS paints the bg reliably.
            paddingTop pushes content below the iPhone status bar / notch. */}
        {/* Yellow header — paddings halved (still mirrored top/bottom so text
            stays centered). Top has full insets.top for status bar; bottom
            mirrors with insets.top/2 + Pressable paddingTop=9 to compensate. */}
        <View style={{
          backgroundColor: CALC.HEADER_BG,
          paddingTop: insets.top / 2,
          paddingBottom: insets.top / 4,
          paddingLeft: 28,
          paddingRight: 28,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}>
          <Pressable
            onPress={() => {
              hTapMed();
              if (step === 'details') { setStep('calc'); }
              else { reset(); onClose(); }
            }}
            android_ripple={{ color: 'rgba(0,0,0,0.08)' }}
            style={({ pressed }) => ({
              alignSelf: 'flex-start',
              paddingVertical: 4,
              paddingRight: 12,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', height: 24 }}>
              <Ionicons
                name={step === 'calc' ? 'arrow-down' : 'arrow-back'}
                size={20}
                color="#0f172a"
                style={{ marginRight: 0 }}
              />
              <Text
                style={{
                  color: '#0f172a',
                  fontSize: 18,
                  fontWeight: '800',
                  lineHeight: 22,
                  includeFontPadding: false,
                }}
              >
                {step === 'calc' ? 'Hide' : 'Back'}
              </Text>
            </View>
          </Pressable>
        </View>
        <ScrollView
          ref={aeScrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 16, paddingBottom: 24 }}
          keyboardShouldPersistTaps="handled"
          onScroll={(e) => { aeScrollY.current = e.nativeEvent.contentOffset.y; }}
          scrollEventThrottle={16}
        >
          {step === 'calc' ? (
            <View ref={registerAddEntryTarget('amount')} collapsable={false}>
              <CalcPad
                amount={amount}
                mode={mode}
                onAmount={setAmount}
                onMode={setMode}
              />
            </View>
          ) : (
            <DetailsForm
              isExp={isExp}
              amount={amount}
              entryType={entryType}
              setEntryType={setEntryType}
              app={app}
              setApp={handleAppChange}
              platformOptions={platformOptions}
              onAddPlatform={() => { setRenamingPlatform(null); setEditingLabel(null); setNewPlatformName(''); setNewPlatformColor(null); setNewPlatformIcon(null); setAddPlatformError(null); setAddPlatformVisible(true); }}
              onEditPlatform={handleEditPlatform}
              typeOptions={typeOptions}
              entryKind={entryKind}
              onSwitchKind={switchEntryKind}
              onAddType={handleAddType}
              onEditType={handleEditType}
              platformHeading={platformHeading}
              typeHeading={typeHeading}
              platformHeadingEmoji={platformHeadingEmoji}
              typeHeadingEmoji={typeHeadingEmoji}
              onRenameHeading={handleRenameHeading}
              expenseUi={effectiveEntryType === 'EXPENSE'}
              appAutoFilled={appAutoFilled && effectiveEntryType !== 'EXPENSE'}
              lastAppLabel={isCustomKey(app) ? customNameFromKey(app) : platformLabel(app)}
              category={category}
              setCategory={setCategory}
              categoryOptions={categoryOptions}
              onAddCategory={handleAddCategory}
              onEditCategory={handleEditCategory}
              isBusiness={isBusiness}
              setIsBusiness={setIsBusiness}
              miles={miles}
              setMiles={setMiles}
              minutes={minutes}
              setMinutes={setMinutes}
              note={note}
              setNote={setNote}
              onEditAmount={() => setStep('calc')}
              receiptUri={receiptUri}
              onPickReceipt={onPickReceipt}
              onRemoveReceipt={onRemoveReceipt}
              entryDate={entryDate}
              showDatePicker={showDatePicker}
              onToggleDatePicker={() => setShowDatePicker(s => !s)}
              onChangeDate={(d) => { dateTouchedRef.current = true; setEntryDate(d); }}
            />
          )}
        </ScrollView>

        {/* ── Bottom-pinned action button ─────────────────────────────────────
            Lives outside both forms so it's flush against the bottom edge of
            the modal (same treatment as the dashboard's "+ Add Entry" sticky
            bar). Behavior swaps based on which step you're on.

            Padding is split: the wrapper View gets a SYMMETRIC top/bottom pad
            that mirrors the safe-area inset, so the inner Pressable sits
            equidistant from the top and bottom of the visible yellow zone.
            This keeps the text optically centered (the home-indicator inset
            no longer pushes the text upward visually). */}
        {(() => {
          const safePad = insets.bottom > 0 ? insets.bottom : 12;
          return (
            <View
              ref={registerAddEntryTarget('action')}
              collapsable={false}
              style={{
                backgroundColor: PRIMARY,
                paddingTop: safePad,
                paddingBottom: safePad,
                shadowColor: '#000',
                shadowOffset: { width: 0, height: -4 },
                shadowOpacity: 0.12,
                shadowRadius: 8,
                elevation: 12,
              }}
            >
              <Pressable
                onPress={() => {
                  hTapMed();
                  if (step === 'calc') {
                    // Carry the calculator's Revenue/Expense choice into details
                    setEntryType(mode === 'subtract' ? 'EXPENSE' : 'ORDER');
                    setStep('details');
                  } else {
                    handleSave();
                  }
                }}
                disabled={isSaving}
                android_ripple={{ color: 'rgba(0,0,0,0.15)' }}
                style={({ pressed }) => ({
                  width: '100%',
                  paddingVertical: 16,
                  paddingHorizontal: 16,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: pressed ? 0.85 : 1,
                  transform: [{ scale: pressed ? 0.97 : 1 }],
                })}
              >
                {step === 'details' && isSaving
                  ? <ActivityIndicator color={ON_PRIMARY} />
                  : (
                    <Text
                      style={{
                        color: ON_PRIMARY,
                        fontWeight: '900',
                        fontSize: 22,
                        letterSpacing: 0.3,
                        textAlign: 'center',
                        textAlignVertical: 'center',
                        includeFontPadding: false,
                      }}
                    >
                      {step === 'calc' ? 'Next Step  →' : '💾  Save Entry'}
                    </Text>
                  )
                }
              </Pressable>
            </View>
          );
        })()}

        {/* ── Add-platform prompt — opened by the trailing "＋ Add" pill in the
            Platform selector. Validates locally (dup vs built-ins + existing
            customs) for instant feedback; the server enforces the same rules. */}
        <Modal visible={addPlatformVisible} transparent animationType="fade" onRequestClose={() => { setAddPlatformVisible(false); setRenamingPlatform(null); setEditingLabel(null); setRenamingEntryType(null); setAddingEntryType(false); setRenamingCategory(null); setAddingCategory(false); }}>
          {/* This nested native Modal renders OUTSIDE the AddEntryModal's
              KeyboardAvoidingView, so it needs its own — without it the form
              bottom is cut off by the keyboard on small screens. */}
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
          {/* Whole-page scroll pattern: the ScrollView IS the backdrop, and the
              card sits inside its content. Inner "scroll within a capped card"
              proved unreliable in a Modal nested inside the pageSheet on iOS —
              gestures were swallowed and the form froze. Here the entire popup
              page scrolls, so every field is always reachable no matter the
              content height, keyboard state, or screen aspect ratio. */}
          <ScrollView
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' }}
            contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Backdrop tap-to-dismiss: absolute layer behind the card. */}
            <Pressable
              onPress={() => { if (!addPlatformBusy) { setAddPlatformVisible(false); setRenamingPlatform(null); setEditingLabel(null); setRenamingEntryType(null); setAddingEntryType(false); setRenamingCategory(null); setAddingCategory(false); } }}
              accessible={false}
              style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
            />
            <View
              onStartShouldSetResponder={() => true}
              style={{
                backgroundColor: '#ffffff', borderRadius: 16, padding: 20, gap: 12,
              }}
            >
              <Text style={{ fontSize: 17, fontWeight: '800', color: '#0f172a' }}>
                {editingLabel
                  ? (editingLabel.kind === 'heading'
                      ? `Rename ${editingLabel.defaultLabel} Title`
                      : `Rename \u201C${editingLabel.defaultLabel}\u201D`)
                  : renamingPlatform ? 'Rename platform'
                  : renamingEntryType ? 'Rename type'
                  : addingEntryType ? 'Add a type'
                  : renamingCategory ? 'Rename category'
                  : addingCategory ? 'Add a category'
                  : 'Add a platform'}
              </Text>
              <Text style={{ fontSize: 13, color: '#6b7280' }}>
                {editingLabel
                  ? (editingLabel.kind === 'heading'
                      ? `New title for the \u201C${editingLabel.defaultLabel}\u201D section (e.g. ${editingLabel.key === 'PLATFORM' ? 'Gig App, Service' : 'Order Type, Shift Type'}). Display only — your entries, options, and stats are unaffected.`
                      : 'This only changes how the tab is shown on your account. Your entries and stats are unaffected.')
                  : renamingPlatform
                  ? `New name for \u201C${renamingPlatform.name}\u201D. Your existing entries move to the new name.`
                  : renamingEntryType
                  ? `New name for \u201C${renamingEntryType.name}\u201D. Your existing entries move to the new name.`
                  : addingEntryType
                  ? 'Name the earnings type you want to track (e.g. Tips, Referral, Quest).'
                  : renamingCategory
                  ? `New name for \u201C${renamingCategory.name}\u201D. Your existing expenses move to the new name.`
                  : addingCategory
                  ? 'Name the expense category you want to track (e.g. Car Wash, Insurance).'
                  : 'Name the delivery app or gig platform you want to track (e.g. Roadie, Amazon Flex).'}
              </Text>
              {/* Heading editor: custom emoji before the title. Native
                  keyboard = full device emoji range; clamped to ONE visible
                  emoji (grapheme) on save, never by UTF-16 length. */}
              {editingLabel?.kind === 'heading' ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <TextInput
                    value={newHeadingEmoji}
                    onChangeText={(t) => {
                      setNewHeadingEmoji(t);
                      if (addPlatformError) setAddPlatformError(null);
                    }}
                    onBlur={() => setNewHeadingEmoji((v) => firstGrapheme(v))}
                    placeholder={DEFAULT_HEADING_EMOJI[editingLabel.key as 'PLATFORM' | 'TYPE']}
                    placeholderTextColor="#9ca3af"
                    accessibilityLabel="Heading emoji"
                    style={{
                      width: 64, textAlign: 'center',
                      backgroundColor: '#ffffff', borderWidth: 2, borderColor: '#d1d5db',
                      borderRadius: 12, paddingVertical: 12, fontSize: 22,
                    }}
                  />
                  <Text style={{ flex: 1, fontSize: 12, color: '#6b7280' }}>
                    Emoji shown before the title. Clear it to use the default.
                  </Text>
                </View>
              ) : null}
              <TextInput
                value={newPlatformName}
                onChangeText={(t) => {
                  // Heading titles: cap at 12 Unicode CHARACTERS (code points),
                  // matching the server's count — native maxLength counts
                  // UTF-16 units, which would short-change emoji.
                  setNewPlatformName(editingLabel?.kind === 'heading' ? clampHeading(t) : t);
                  if (addPlatformError) setAddPlatformError(null);
                }}
                placeholder={editingLabel?.kind === 'heading' ? editingLabel.defaultLabel : (addingEntryType || renamingEntryType) ? 'Type name' : (addingCategory || renamingCategory) ? 'Category name' : 'Platform name'}
                placeholderTextColor="#9ca3af"
                autoFocus
                maxLength={editingLabel?.kind === 'heading' ? undefined : MAX_PLATFORM_NAME_LEN}
                autoCapitalize="words"
                returnKeyType="done"
                onSubmitEditing={() => (editingLabel ? submitLabelOverride() : renamingPlatform ? submitRenamePlatform() : renamingEntryType ? submitRenameEntryType() : addingEntryType ? submitNewEntryType() : renamingCategory ? submitRenameCategory() : addingCategory ? submitNewCategory() : submitNewPlatform())}
                style={{
                  backgroundColor: '#ffffff', borderWidth: 2,
                  borderColor: addPlatformError ? '#ef4444' : '#d1d5db',
                  borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12,
                  color: '#0f172a', fontSize: 16, fontWeight: '600',
                }}
              />
              {/* Heading rename: live character counter under the 12-char cap. */}
              {editingLabel?.kind === 'heading' ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={{ fontSize: 12, fontWeight: '700', color: headingCharCount(newPlatformName) >= MAX_HEADING_LEN ? '#b45309' : '#9ca3af', alignSelf: 'flex-end' }}
                >
                  {`${headingCharCount(newPlatformName)} / ${MAX_HEADING_LEN}`}
                </Text>
              ) : null}
              {/* Icon + color pickers — custom platforms only (built-in label
                  edits keep their brand identity). */}
              {/* Income/Expense choice — ADD-type mode only. Fixed after
                  creation: flipping it later would silently change what
                  historical entries mean. */}
              {addingEntryType && (
                <>
                  {/* Kind is locked to the mode the "+ Add" pill was tapped in
                      (Revenue → income, Expense → expense) so a new type can
                      never leak into the other context. Shown read-only. */}
                  <View style={{
                    flexDirection: 'row', alignItems: 'center', gap: 8,
                    paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12,
                    borderWidth: 2,
                    borderColor: newTypeKind === 'expense' ? '#fca5a5' : '#86efac',
                    backgroundColor: newTypeKind === 'expense' ? '#fee2e2' : '#dcfce7',
                  }}>
                    <Text style={{
                      color: newTypeKind === 'expense' ? '#b91c1c' : '#15803d',
                      fontWeight: '800', fontSize: 13,
                    }}>
                      {newTypeKind === 'expense' ? '🧾 Expense type' : '💵 Revenue type'}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11, color: '#9ca3af' }}>
                    Income counts toward your earnings; Expense subtracts from profit. This can’t be changed later.
                  </Text>
                </>
              )}
              {!editingLabel && (
                <>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#6b7280', marginTop: 2 }}>
                    Icon (optional)
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {PLATFORM_ICONS.map((ic) => {
                      const active = newPlatformIcon === ic;
                      return (
                        <Pressable
                          key={ic}
                          onPress={() => { hTap(); setNewPlatformIcon(active ? null : ic); }}
                          accessibilityRole="button"
                          accessibilityLabel={`Icon ${ic}`}
                          accessibilityState={{ selected: active }}
                          style={{
                            width: 40, height: 40, borderRadius: 10,
                            alignItems: 'center', justifyContent: 'center',
                            borderWidth: 2,
                            borderColor: active ? '#facc15' : '#e5e7eb',
                            backgroundColor: active ? '#fef9c3' : '#f9fafb',
                          }}
                        >
                          <Text style={{ fontSize: 18 }}>{ic}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#6b7280', marginTop: 2 }}>
                    Color (optional — used in charts &amp; calendar)
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    {(() => {
                      // If the item being edited carries a color that's not in
                      // the preset grid (legacy palette pick or server-side
                      // value), surface it as a leading "Current" swatch so the
                      // saved choice stays visible/selected and is never lost.
                      const inPresets = PRESET_COLORS.some(p => p.hex === newPlatformColor);
                      const swatches = newPlatformColor && !inPresets
                        ? [{ hex: newPlatformColor, name: 'Current color' }, ...PRESET_COLORS]
                        : PRESET_COLORS;
                      return swatches.map(({ hex: c, name }) => {
                        const active = newPlatformColor === c;
                        return (
                          <Pressable
                            key={c}
                            onPress={() => { hTap(); setNewPlatformColor(active ? null : c); }}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={name}
                            accessibilityState={{ selected: active }}
                            style={{
                              width: 34, height: 34, borderRadius: 17,
                              backgroundColor: c,
                              borderWidth: 3,
                              // Light-hued swatches (silver/yellow) need a faint
                              // outline so they don't vanish on the white modal.
                              borderColor: active ? '#0f172a' : 'rgba(15,23,42,0.12)',
                            }}
                          >
                            {active ? (
                              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                                <Ionicons
                                  name="checkmark"
                                  size={16}
                                  // Contrast-safe checkmark on light swatches.
                                  color={['#eab308', '#94a3b8', '#f59e0b', '#84cc16', '#fb7185', '#f87171'].includes(c) ? '#0f172a' : '#ffffff'}
                                />
                              </View>
                            ) : null}
                          </Pressable>
                        );
                      });
                    })()}
                    {(newPlatformColor || newPlatformIcon) ? (
                      <Pressable
                        onPress={() => { hTap(); setNewPlatformColor(null); setNewPlatformIcon(null); }}
                        accessibilityRole="button"
                        accessibilityLabel="Reset icon and color to automatic"
                        style={{ paddingHorizontal: 8, paddingVertical: 6 }}
                      >
                        <Text style={{ color: '#6b7280', fontWeight: '700', fontSize: 12 }}>Auto</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </>
              )}
              {addPlatformError ? (
                <Text style={{ color: '#ef4444', fontSize: 13, fontWeight: '600' }}>{addPlatformError}</Text>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                <Pressable
                  onPress={() => { hTap(); setAddPlatformVisible(false); setRenamingPlatform(null); setEditingLabel(null); setRenamingEntryType(null); setAddingEntryType(false); setRenamingCategory(null); setAddingCategory(false); }}
                  disabled={addPlatformBusy}
                  style={({ pressed }) => ({
                    flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center',
                    backgroundColor: '#e5e7eb', opacity: pressed ? 0.85 : 1,
                  })}
                >
                  <Text style={{ color: '#374151', fontWeight: '700', fontSize: 15 }}>Cancel</Text>
                </Pressable>
                <Pressable
                  onPress={() => (editingLabel ? submitLabelOverride() : renamingPlatform ? submitRenamePlatform() : renamingEntryType ? submitRenameEntryType() : addingEntryType ? submitNewEntryType() : renamingCategory ? submitRenameCategory() : addingCategory ? submitNewCategory() : submitNewPlatform())}
                  disabled={addPlatformBusy || !newPlatformName.trim()}
                  style={({ pressed }) => ({
                    flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center',
                    backgroundColor: (!newPlatformName.trim() || addPlatformBusy) ? '#fde68a' : '#facc15',
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  {addPlatformBusy
                    ? <ActivityIndicator color="#0f172a" />
                    : <Text style={{ color: '#0f172a', fontWeight: '800', fontSize: 15 }}>{(editingLabel || renamingPlatform || renamingEntryType || renamingCategory) ? 'Save' : 'Add'}</Text>}
                </Pressable>
              </View>
              {editingLabel && labelOverrides.some(o => o.kind === editingLabel.kind && o.key === editingLabel.key) ? (
                <Pressable
                  onPress={() => submitLabelOverride(null)}
                  disabled={addPlatformBusy}
                  style={({ pressed }) => ({ alignItems: 'center', paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ color: '#6b7280', fontWeight: '700', fontSize: 13 }}>
                    {`Reset to \u201C${editingLabel.defaultLabel}\u201D`}
                  </Text>
                </Pressable>
              ) : null}
              {editingLabel && (editingLabel.kind === 'platform' || editingLabel.kind === 'type') ? (
                <Pressable
                  onPress={() => (editingLabel.kind === 'platform' ? hideBuiltinPlatform(editingLabel.key) : hideBuiltinType(editingLabel.key))}
                  disabled={addPlatformBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Hide ${editingLabel.defaultLabel}`}
                  style={({ pressed }) => ({ alignItems: 'center', paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ color: '#ef4444', fontWeight: '700', fontSize: 13 }}>
                    {editingLabel.kind === 'platform' ? 'Hide this platform' : 'Hide this type'}
                  </Text>
                </Pressable>
              ) : null}
              {renamingPlatform ? (
                <Pressable
                  onPress={submitDeletePlatform}
                  disabled={addPlatformBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete platform ${renamingPlatform.name}`}
                  style={({ pressed }) => ({ alignItems: 'center', paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ color: '#ef4444', fontWeight: '700', fontSize: 13 }}>
                    Delete this platform
                  </Text>
                </Pressable>
              ) : null}
              {renamingCategory ? (
                <Pressable
                  onPress={submitDeleteCategory}
                  disabled={addPlatformBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete category ${renamingCategory.name}`}
                  style={({ pressed }) => ({ alignItems: 'center', paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ color: '#ef4444', fontWeight: '700', fontSize: 13 }}>
                    Delete this category
                  </Text>
                </Pressable>
              ) : null}
              {/* Add-platform mode (the fallback branch of the shared modal):
                  offer restore chips for hidden built-in platforms. */}
              {!editingLabel && !renamingPlatform && !renamingEntryType && !addingEntryType && !renamingCategory && !addingCategory && hiddenPlatforms.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#6b7280' }}>
                    Hidden built-in platforms — tap to restore
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {hiddenPlatforms.map((k) => (
                      <Pressable
                        key={k}
                        onPress={() => restoreHiddenPlatform(k)}
                        accessibilityRole="button"
                        accessibilityLabel={`Restore platform ${platformLabel(k)}`}
                        style={({ pressed }) => ({
                          paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999,
                          borderWidth: 1, borderColor: '#d1d5db', backgroundColor: '#f9fafb',
                          opacity: pressed ? 0.7 : 1,
                        })}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#374151' }}>
                          {platformLabel(k)} ↩︎
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              {/* Add-type mode: restore chips for hidden built-in types
                  (revenue only — the Expense pill is never hideable). */}
              {addingEntryType && newTypeKind !== 'expense' && hiddenTypes.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#6b7280' }}>
                    Hidden built-in types — tap to restore
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {hiddenTypes.map((k) => (
                      <Pressable
                        key={k}
                        onPress={() => restoreHiddenType(k)}
                        accessibilityRole="button"
                        accessibilityLabel={`Restore type ${typeLabel(k as EntryType, k)}`}
                        style={({ pressed }) => ({
                          paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999,
                          borderWidth: 1, borderColor: '#d1d5db', backgroundColor: '#f9fafb',
                          opacity: pressed ? 0.7 : 1,
                        })}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#374151' }}>
                          {typeLabel(k as EntryType, k === 'BONUS' ? 'Bonus' : 'Cancellation')} ↩︎
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              {addingCategory && hiddenCats.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#6b7280' }}>
                    Hidden built-in categories — tap to restore
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {hiddenCats.map((k) => (
                      <Pressable
                        key={k}
                        onPress={() => restoreHiddenCategory(k)}
                        accessibilityRole="button"
                        accessibilityLabel={`Restore category ${k}`}
                        style={({ pressed }) => ({
                          paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999,
                          borderWidth: 1, borderColor: '#d1d5db', backgroundColor: '#f9fafb',
                          opacity: pressed ? 0.7 : 1,
                        })}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#374151' }}>
                          {EXPENSE_EMOJIS[k as ExpenseCategory] ?? '🏷️'} {k} ↩︎
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              {renamingEntryType ? (
                <Pressable
                  onPress={submitDeleteEntryType}
                  disabled={addPlatformBusy}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete type ${renamingEntryType.name}`}
                  style={({ pressed }) => ({ alignItems: 'center', paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ color: '#ef4444', fontWeight: '700', fontSize: 13 }}>
                    Delete this type
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </ScrollView>
          </KeyboardAvoidingView>
        </Modal>

        {/* ── Guided walkthrough overlay — new entries only, never edits ──── */}
        <AddEntryWalkthroughOverlay active={visible && !editing} />
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ─── Settings Modal ────────────────────────────────────────────────────────────
// ─── CSV import (Settings) ────────────────────────────────────────────────────
// Tiny CSV parser — handles double-quoted fields, escaped quotes (""), CRLF.
// Returns array of row arrays; first row is treated as header by the caller.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; }
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

const VALID_TYPES = new Set(['ORDER', 'BONUS', 'EXPENSE', 'CANCELLATION']);
const VALID_APPS  = new Set(['DOORDASH', 'UBEREATS', 'INSTACART', 'GRUBHUB', 'SHIPT', 'OTHER']);
const VALID_CATS  = new Set(['GAS', 'PARKING', 'TOLLS', 'MAINTENANCE', 'PHONE', 'SUBSCRIPTION', 'FOOD', 'LEISURE', 'CHARITY', 'OTHER']);

function csvRowsToEntries(rows: string[][]): { entries: EntryCreate[]; skipped: number } {
  if (rows.length < 2) return { entries: [], skipped: 0 };
  const header = rows[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const idx = (name: string) => header.indexOf(name);
  const iType = idx('type'), iApp = idx('app');
  const iAmt = idx('amount');
  // Without these three columns we can't build a single valid EntryCreate.
  // Bail out with a thrown Error so the caller can show a useful alert
  // instead of silently reporting "0 imported, N skipped".
  const missing: string[] = [];
  if (iType < 0) missing.push('type');
  if (iApp < 0) missing.push('app');
  if (iAmt < 0) missing.push('amount');
  if (missing.length) {
    throw new Error(`CSV is missing required column${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`);
  }
  const iDate = idx('date'), iTime = idx('time');
  const iMiles = idx('distance_miles') >= 0 ? idx('distance_miles') : idx('miles');
  const iMin   = idx('duration_minutes') >= 0 ? idx('duration_minutes') : idx('minutes');
  const iCat   = idx('category');
  const iNote  = idx('note') >= 0 ? idx('note') : idx('notes');
  const out: EntryCreate[] = [];
  let skipped = 0;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.every(c => c.trim() === '')) continue;
    const type = (row[iType] || '').trim().toUpperCase();
    const app  = (row[iApp]  || '').trim().toUpperCase();
    const amtStr = (row[iAmt] || '').trim().replace(/[$,]/g, '');
    const amount = parseFloat(amtStr);
    if (!VALID_TYPES.has(type) || !VALID_APPS.has(app) || !isFinite(amount)) { skipped++; continue; }
    const cat = iCat >= 0 ? (row[iCat] || '').trim().toUpperCase() : '';
    const entry: EntryCreate = {
      type: type as EntryType,
      app: app as AppType,
      amount,
      distance_miles: iMiles >= 0 ? parseFloat(row[iMiles] || '0') || 0 : undefined,
      duration_minutes: iMin >= 0 ? parseInt(row[iMin] || '0') || 0 : undefined,
      category: type === 'EXPENSE' && VALID_CATS.has(cat) ? (cat as ExpenseCategory) : undefined,
      note: iNote >= 0 ? (row[iNote] || '').trim() || undefined : undefined,
      date: iDate >= 0 ? (row[iDate] || '').trim() || undefined : undefined,
      time: iTime >= 0 ? (row[iTime] || '').trim() || undefined : undefined,
    };
    out.push(entry);
  }
  return { entries: out, skipped };
}

function ImportCsvRow({ onDone, onNeedUpgrade }: { onDone: () => void; onNeedUpgrade: () => void }) {
  const { SURFACE, BORDER, PRI_LITE, PRIMARY, PRIMARY_TXT, TEXT, MUTED } = useTheme();
  const { available: proAvailable, isPro } = useSubscription();
  const [busy, setBusy] = useState(false);

  const onPick = async () => {
    if (busy) return;
    // Pro gate — same pattern as ExportCsvRow: route through onNeedUpgrade
    // (closes Settings, then presents the paywall). Fail OPEN when RevenueCat
    // is unavailable on this build.
    if (proAvailable && !isPro) { hTap(); onNeedUpgrade(); return; }
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'public.comma-separated-values-text', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      setBusy(true);
      hTap();
      const asset = res.assets[0];
      // RN fetch can read file:// URIs into text on iOS.
      const text = await (await fetch(asset.uri)).text();
      const rows = parseCsv(text);
      const { entries, skipped } = csvRowsToEntries(rows);
      if (entries.length === 0) {
        Alert.alert('Nothing to import', skipped > 0
          ? `Found ${skipped} row${skipped === 1 ? '' : 's'} but none had valid type / app / amount columns.`
          : 'The file looks empty.');
        return;
      }
      const result = await api.importEntries(entries);
      hNotifyOk();
      Alert.alert(
        'Import complete',
        `Imported ${result.count} entr${result.count === 1 ? 'y' : 'ies'}${skipped > 0 ? `\nSkipped ${skipped} invalid row${skipped === 1 ? '' : 's'}` : ''}.`,
      );
      onDone();
    } catch (e: any) {
      Alert.alert('Import failed', e?.message || 'Could not read or import the file.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Pressable
      onPress={onPick}
      disabled={busy}
      style={{
        flexDirection: 'row', alignItems: 'center', gap: 12,
        backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER,
        padding: 14, opacity: busy ? 0.6 : 1,
        shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3,
      }}
    >
      <View style={{
        width: 36, height: 36, borderRadius: 18,
        backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
      }}>
        <Ionicons name={busy ? 'hourglass' : 'cloud-upload'} size={18} color={PRIMARY_TXT} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>
          {busy ? 'Importing…' : 'Import from CSV'}
        </Text>
        <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>
          Columns: date, time, type, app, amount, distance_miles, duration_minutes, category, note
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={MUTED} />
    </Pressable>
  );
}

// Settings row: view + change the account timezone. All day/week/month
// bucketing (dashboard, goals, charts, CSV) follows the chosen zone on both
// the server and this device. Entries keep their absolute timestamps — a
// timezone change only re-buckets which local day they display under.
const COMMON_TZS = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
  'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu',
  'America/Toronto', 'America/Vancouver', 'Europe/London',
];
function TimezoneRow() {
  const { SURFACE, BORDER, PRIMARY, TEXT, MUTED, BG, PRIMARY_TXT } = useTheme();
  const { refreshUser, isDemo } = useAuth();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tzShown, setTzShown] = useState(getUserTz());
  const deviceTz = deviceTimezone();
  // Device zone first (if not already in the list), then common zones.
  const options = [deviceTz, ...COMMON_TZS.filter((z) => z !== deviceTz)];

  const choose = async (tz: string) => {
    if (busy || tz === getUserTz()) { setOpen(false); return; }
    setBusy(true);
    try {
      await api.updateTimezone(tz); // server first — single source of truth
      setUserTz(tz);
      setTzShown(tz);
      setOpen(false);
      // Every day-bucketed view must recompute in the new zone.
      queryClient.invalidateQueries();
      refreshUser().catch(() => {});
      // Scheduled notification copy carries day-bucketed figures ("today's
      // profit/goal") computed in the OLD zone — re-author it immediately.
      refreshMotivationSchedule({ force: true }).catch(() => {});
    } catch (e: any) {
      Alert.alert('Could not change timezone', e?.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Pressable
        onPress={() => { hTap(); setTzShown(getUserTz()); setOpen(true); }}
        accessibilityRole="button"
        accessibilityLabel="Change timezone"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 14, marginBottom: 10, minHeight: 44 }}
      >
        <Ionicons name="globe-outline" size={20} color={PRIMARY_TXT} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Timezone</Text>
          <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>{tzShown.replace(/_/g, ' ')}</Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={MUTED} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 24 }} onPress={() => setOpen(false)}>
          <Pressable onPress={() => {}} style={{ backgroundColor: BG, borderRadius: 18, borderWidth: 1, borderColor: BORDER, padding: 16, maxHeight: '75%' }}>
            <Text style={{ color: TEXT, fontSize: 17, fontWeight: '800', marginBottom: 4 }}>Timezone</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginBottom: 12 }}>
              Days, weeks, and goals are counted in this timezone. Your entries keep their exact times — changing it only changes which day they count toward.
            </Text>
            {isDemo && (
              <Text style={{ color: MUTED, fontSize: 12, marginBottom: 10 }}>Not available in Demo Mode.</Text>
            )}
            <ScrollView style={{ maxHeight: 380 }}>
              {options.map((tz) => {
                const active = tz === tzShown;
                return (
                  <Pressable
                    key={tz}
                    disabled={busy || isDemo}
                    onPress={() => { hTap(); choose(tz); }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 10, backgroundColor: active ? SURFACE : 'transparent', opacity: isDemo ? 0.5 : 1 }}
                  >
                    <Text style={{ color: TEXT, fontSize: 14, fontWeight: active ? '800' : '500', flex: 1 }}>
                      {tz.replace(/_/g, ' ')}{tz === deviceTz ? '  (device)' : ''}
                    </Text>
                    {active && <Ionicons name="checkmark-circle" size={20} color={PRIMARY} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

function ExportCsvRow({ onNeedUpgrade }: { onNeedUpgrade: () => void }) {
  const { SURFACE, BORDER, PRI_LITE, PRIMARY, PRIMARY_TXT, TEXT, MUTED } = useTheme();
  const { available: proAvailable, isPro } = useSubscription();
  const [busy, setBusy] = useState(false);

  const onExport = async () => {
    if (busy) return;
    hTap();
    // Pro gate. We can't call requirePro() here because it presents the paywall
    // Modal, which silently fails while the Settings sheet is open on iOS.
    // Route through onNeedUpgrade (closes Settings, then presents) instead.
    // Fail OPEN when RevenueCat is unavailable on this build (matches requirePro).
    if (proAvailable && !isPro) { onNeedUpgrade(); return; }
    try {
      setBusy(true);
      // Pull the entire history with a deliberately wide date window so the
      // export is not limited to the currently-selected dashboard period.
      const from = new Date('2000-01-01T00:00:00Z').toISOString();
      const to = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const all = await api.getEntriesInRange(from, to, 100000);
      const result = await exportEntriesCsv(all, 'earnings-ninja-all');
      if (result === 'empty') {
        Alert.alert('Nothing to export', 'You have no entries yet.');
      } else if (result === 'unavailable') {
        Alert.alert('Sharing unavailable', 'Could not open the share sheet on this device.');
      } else {
        hNotifyOk();
      }
    } catch (e: any) {
      Alert.alert('Export failed', e?.message || 'Could not export your entries.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Pressable
      onPress={onExport}
      disabled={busy}
      style={{
        flexDirection: 'row', alignItems: 'center', gap: 12,
        backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER,
        padding: 14, opacity: busy ? 0.6 : 1,
        shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3,
      }}
    >
      <View style={{
        width: 36, height: 36, borderRadius: 18,
        backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
      }}>
        <Ionicons name={busy ? 'hourglass' : 'cloud-download'} size={18} color={PRIMARY_TXT} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>
          {busy ? 'Exporting…' : 'Export to CSV'}
        </Text>
        <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>
          Save all of your entries as a spreadsheet file
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={MUTED} />
    </Pressable>
  );
}

// Referral/invite UI for the Settings sheet. Lazily loads the user's code from
// the backend and lets them share an invite deep link. (The "1 free month"
// reward promotion was retired — sharing is attribution-only now.)
// Self-contained so it owns its own fetch/share state instead of bloating
// SettingsModal.
function InviteDriverRow() {
  const { SURFACE, BORDER, PRI_LITE, PRIMARY, PRIMARY_TXT, TEXT, MUTED, GREEN } = useTheme();
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setFailed(false);
    let alive = true;
    api.getReferralInfo()
      .then((r) => { if (alive) { setInfo(r); setFailed(false); } })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => load(), [load]);

  const onShare = async () => {
    hTap();
    // ALWAYS open the share sheet on tap — App Review rejected a build where
    // this button looked unresponsive because the code fetch had failed and
    // the tap only kicked off another (silent) retry. If we have no code,
    // share a generic invite instead and retry the fetch in the background.
    let current = info;
    if (!current) {
      // One quick foreground attempt so a transient blip still shares a code.
      try {
        // Cap the foreground attempt at 4s so the share sheet always appears
        // promptly even on a stalled connection.
        current = await Promise.race([
          api.getReferralInfo(),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
        ]);
        setInfo(current);
        setFailed(false);
        setLoading(false);
      } catch {
        load(); // background retry for next time; still share generically now
      }
    }
    const message = current
      ? `Track your delivery earnings with Earnings Ninja 🥷\n` +
        `Use my code ${current.code} when you sign up!\n` +
        `${API_BASE}/invite/${current.code}`
      : `Track your delivery earnings with Earnings Ninja 🥷\n` +
        `Sign up and start tracking your profit across every gig app!\n` +
        `https://earningsninja.com`;
    try {
      await Share.share(
        { message },
        { subject: 'Join me on Earnings Ninja' },
      );
    } catch (e: any) {
      // Real failures only — user dismissing the sheet doesn't reject on iOS.
      if (e?.message && !/cancel|dismiss/i.test(String(e.message))) {
        Alert.alert(
          'Sharing unavailable',
          current
            ? 'Could not open the share sheet. You can share your code manually: ' + current.code
            : 'Could not open the share sheet. Please try again.',
        );
      }
    }
  };

  return (
    <Pressable
      onPress={onShare}
      style={{
        backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1.5, borderColor: PRIMARY,
        padding: 16, opacity: loading ? 0.6 : 1,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="gift" size={18} color={PRIMARY_TXT} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Invite a Driver</Text>
          <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>
            Share Earnings Ninja with your crew
          </Text>
        </View>
        {loading ? <ActivityIndicator color={PRIMARY_TXT} /> : <Ionicons name="share-outline" size={20} color={PRIMARY_TXT} />}
      </View>

      {failed && !loading && (
        <Text style={{ color: MUTED, fontSize: 12, fontWeight: '600', marginTop: 10, textAlign: 'center' }}>
          Couldn't load your invite code — check your connection, then tap to retry.
        </Text>
      )}

      {info && (
        <>
          <View style={{ marginTop: 14, borderWidth: 1, borderColor: BORDER, borderRadius: 12, paddingVertical: 12, alignItems: 'center', backgroundColor: PRI_LITE }}>
            <Text style={{ color: MUTED, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5 }}>
              Your code
            </Text>
            <Text style={{ color: PRIMARY_TXT, fontSize: 24, fontWeight: '900', letterSpacing: 4, marginTop: 2 }}>
              {info.code}
            </Text>
          </View>
          {info.referred_count > 0 && (
            <Text style={{ color: GREEN, fontSize: 12, fontWeight: '700', marginTop: 10, textAlign: 'center' }}>
              🎉 {info.referred_count} driver{info.referred_count === 1 ? '' : 's'} signed up with your code
            </Text>
          )}
        </>
      )}
    </Pressable>
  );
}

function SettingsModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { BG, SURFACE, BORDER, PRIMARY, PRIMARY_TXT, PRI_LITE, TEXT, MUTED, LABEL, GREEN, RED, RED_LT, ON_PRIMARY } = useTheme();
  const { themeName, setThemeName } = useThemeControls();
  const { hidden, toggle: toggleHidden } = useHiddenMode();
  const [statCardsHidden, setStatCardsHiddenPref] = useStatCardsHidden();
  const { logout, user } = useAuth();
  const { available: proAvailable, isPro, presentPaywall, presentCustomerCenter, restore, offerings } = useSubscription();
  // Trial-forward upgrade copy — only when a real ASC free trial exists
  // (offeringTrialDays reads live intro-offer data; never hardcoded).
  const trialDays = offeringTrialDays(offerings);
  const queryClient = useQueryClient();
  // iOS only presents one modal per view controller at a time, so opening the
  // paywall (a root-level Modal) while this Settings sheet is still presented
  // silently does nothing. On iOS we close Settings first and present the
  // paywall in this sheet's onDismiss (fires once dismissal fully completes).
  // Android stacks modals fine, so present directly there.
  const pendingUpgrade = useRef(false);
  const triggerUpgrade = () => {
    if (Platform.OS === 'ios') {
      pendingUpgrade.current = true;
      onClose();
    } else {
      presentPaywall();
    }
  };
  const [editingGoal, setEditingGoal] = useState<TimeframeType | null>(null);
  const { themePreference } = useThemeControls();
  const [showReport, setShowReport] = useState(false);
  const [goalInput, setGoalInput] = useState('');
  // In-flight guard + spinner for Restore Purchases (prevents double taps and
  // gives visible feedback while the store call runs).
  const [restoring, setRestoring] = useState(false);
  // Delete-account confirmation sheet (type DELETE to confirm).
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Daily motivation notifications toggle. Hydrated from the persisted flag on
  // open so it reflects the real OS/AsyncStorage state.
  const [notifOn, setNotifOn] = useState(false);
  const [notifBusy, setNotifBusy] = useState(false);
  // Ka-Ching sound effect toggle (defaults ON; persisted in AsyncStorage).
  const [soundOn, setSoundOn] = useState(true);
  // Cold-start intro animation toggle (defaults ON; persisted in AsyncStorage,
  // read by the root layout before the overlay ever mounts).
  const [introOn, setIntroOn] = useState(true);
  // Re-check on every open (not just first mount): reconciles the persisted flag
  // against live OS permission, so the toggle self-heals if the user revoked
  // notifications in the iOS Settings app while ours was left on.
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    syncNotifState().then((v) => { if (alive) setNotifOn(v); });
    getSoundEnabled().then((v) => { if (alive) setSoundOn(v); });
    getIntroEnabled().then((v) => { if (alive) setIntroOn(v); });
    return () => { alive = false; };
  }, [visible]);

  // Toggle the ka-ching sound effect. Play a sample when turning it ON so the
  // user immediately hears what they enabled.
  const onToggleSound = () => {
    hTap();
    setSoundOn((prev) => {
      const next = !prev;
      setSoundEnabled(next);
      if (next) playKaching();
      return next;
    });
  };

  // Toggle the cold-start mascot intro animation. Takes effect on the next
  // cold start (the overlay for THIS launch has already played or been skipped).
  const onToggleIntro = () => {
    hTap();
    setIntroOn((prev) => {
      const next = !prev;
      setIntroEnabled(next);
      return next;
    });
  };

  const onToggleNotif = async () => {
    if (notifBusy) return;
    hTap();
    setNotifBusy(true);
    try {
      if (notifOn) {
        await disableMotivation();
        setNotifOn(false);
      } else if (isDemoActive()) {
        // Demo Mode intentionally never schedules notifications (sample data
        // must not land on a real lock screen). Say so, instead of the
        // misleading "turn it on in Settings" alert below.
        Alert.alert(
          'Not available in Demo Mode',
          'Create a free account to get your daily motivation and evening recap notifications.',
        );
      } else {
        const ok = await enableMotivation(hidden);
        if (ok) {
          setNotifOn(true);
        } else {
          // Permission denied at the OS level. Copy must be platform-neutral
          // (this runs on Android too) and give a one-tap path to the system
          // settings screen instead of a dead end.
          Alert.alert(
            'Notifications are off',
            `Allow notifications for Earnings Ninja in your ${Platform.OS === 'android' ? 'phone' : 'iPhone'} Settings to get your daily motivation and evening recap.`,
            [
              { text: 'Not now', style: 'cancel' },
              { text: 'Open Settings', onPress: () => Linking.openSettings() },
            ],
          );
        }
      }
    } finally {
      setNotifBusy(false);
    }
  };

  // The Settings "Daily Goal" row edits TODAY'S per-date goal (which also
  // rolls the inherited default forward server-side for future dates).
  const settingsDailyKey = `DAILY:${fmtUTCDate(estTodayUTC())}`;
  const goalToday = useQuery({ queryKey: ['goal', settingsDailyKey], queryFn: () => api.getDailyGoal(fmtUTCDate(estTodayUTC())) });
  const goalWeek  = useQuery({ queryKey: ['goal', 'THIS_WEEK'],  queryFn: () => api.getGoal('THIS_WEEK') });
  const goalMonth = useQuery({ queryKey: ['goal', 'THIS_MONTH'], queryFn: () => api.getGoal('THIS_MONTH') });
  const goalQueries = [goalToday, goalWeek, goalMonth];

  const upsertGoal = useMutation({
    mutationFn: ({ tf, target }: { tf: TimeframeType; target: number }) =>
      tf === 'TODAY' ? api.upsertDailyGoal(fmtUTCDate(estTodayUTC()), target) : api.upsertGoal(tf, target),
    // Optimistically patch this timeframe's goal query so the typed value shows
    // instantly — and STICKS when offline (the change queues and the onSuccess
    // refetch fails/retains, so this patch is what the user keeps seeing until
    // the queued upsert drains on reconnect). Mirrors the dashboard goal editor.
    // Logic lives in lib/goalOptimistic so it can be unit-tested in isolation.
    onMutate: ({ tf, target }) =>
      applyOptimisticGoal(queryClient, tf === 'TODAY' ? settingsDailyKey : tf, target),
    onError: (_err, _vars, ctx) => {
      rollbackOptimisticGoal(queryClient, ctx);
      Alert.alert('Goal not saved', 'Your goal could not be saved. Please try again.');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['goal'] });
      setEditingGoal(null);
      hNotifyOk();
      markGettingStartedMilestone('goal');
      // A new/changed goal target alters "remaining to goal" in the recap.
      notifyEarningsChanged();
    },
  });

  const goalRows: { tf: TimeframeType; label: string; emoji: string }[] = [
    { tf: 'TODAY',      label: 'Daily Goal',   emoji: '☀️' },
    { tf: 'THIS_WEEK',  label: 'Weekly Goal',  emoji: '📅' },
    { tf: 'THIS_MONTH', label: 'Monthly Goal', emoji: '🗓️' },
  ];

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      onDismiss={() => {
        if (pendingUpgrade.current) {
          pendingUpgrade.current = false;
          presentPaywall();
        }
      }}
    >
      <ScrollView style={{ flex: 1, backgroundColor: BG }} contentContainerStyle={{ padding: 20, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
          <Text style={{ color: TEXT, fontSize: 20, fontWeight: '800' }}>⚙️ Settings</Text>
          <Pressable onPress={onClose} style={{ padding: 6 }} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close-circle" size={28} color={MUTED} />
          </Pressable>
        </View>

        {/* Account */}
        <View style={{
          backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1, borderColor: BORDER,
          padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 24,
          shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4,
        }}>
          <View style={{
            width: 48, height: 48, borderRadius: 24,
            backgroundColor: PRI_LITE, borderWidth: 2, borderColor: PRIMARY,
            alignItems: 'center', justifyContent: 'center',
          }}>
            <Text style={{ fontSize: 22 }}>🥷</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 16, fontWeight: '700' }}>{user?.username || user?.first_name || 'Driver'}</Text>
            <Text style={{ color: MUTED, fontSize: 12 }}>{user?.email || ''}</Text>
          </View>
        </View>

        {/* Support */}
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🛟 Support
        </Text>
        <Pressable
          onPress={() => { hTap(); setShowReport(true); }}
          accessibilityRole="button"
          accessibilityLabel="Report a Problem"
          style={({ pressed }) => ({
            flexDirection: 'row', alignItems: 'center', gap: 12,
            backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
            borderColor: pressed ? PRIMARY : BORDER, padding: 14, marginBottom: 24,
            minHeight: 44,
          })}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name="bug-outline" size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Report a Problem</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Found a bug or have a feature idea? Let us know.</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={MUTED} />
        </Pressable>

        {/* Build / version — always visible (NOT gated by RevenueCat) so the
            running build is identifiable during testing. If this doesn't read
            "build 11"+, the device is on an older install. */}
        <Text style={{ color: MUTED, fontSize: 11, textAlign: 'center', marginBottom: 12 }}>
          Earnings Ninja v{Application.nativeApplicationVersion ?? '—'} (build {Application.nativeBuildVersion ?? '—'})
        </Text>

        {/* Legal links — Apple 3.1.2 requires functional Privacy Policy +
            Terms of Use links inside the app. Both point at the branded
            production domain (earningsninja.com/privacy and /terms); the
            single source of truth is PRIVACY_URL/TERMS_URL in lib/api.ts. */}
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 18, marginBottom: 24 }}>
          <Pressable onPress={() => Linking.openURL(PRIVACY_URL)} hitSlop={8}>
            <Text style={{ color: MUTED, fontSize: 11, fontWeight: '700', textDecorationLine: 'underline' }}>
              Privacy Policy
            </Text>
          </Pressable>
          <Pressable
            onPress={() => Linking.openURL(TERMS_URL)}
            hitSlop={8}
          >
            <Text style={{ color: MUTED, fontSize: 11, fontWeight: '700', textDecorationLine: 'underline' }}>
              Terms of Use
            </Text>
          </Pressable>
        </View>

        {/* Refresh data — moved out of the header to make room for the
            settings icon. Invalidates the same queries pull-to-refresh does. */}
        <Pressable
          onPress={async () => {
            hTap();
            await invalidateEntryData(queryClient);
            hNotifyOk();
          }}
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 12,
            backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER,
            padding: 14, marginBottom: 24,
            shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3,
          }}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name="refresh" size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Refresh data</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Re-pull earnings, expenses, and goals</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={MUTED} />
        </Pressable>

        {/* Privacy */}
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🕶️ Privacy
        </Text>
        <Pressable
          onPress={() => { hTap(); toggleHidden(); }}
          style={[
            {
              flexDirection: 'row', alignItems: 'center', gap: 12,
              backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
              borderColor: hidden ? PRIMARY : BORDER,
              padding: 14, marginBottom: 12,
            },
            hidden ? neonGlow(PRIMARY, 10, 0.25) : undefined,
          ].filter(Boolean) as ViewStyle[]}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name={hidden ? 'eye-off' : 'eye'} size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Enable Hidden Mode</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Hide all dollar amounts across the app</Text>
          </View>
          {/* Pill-style toggle (no native Switch — keeps Dark Neon look) */}
          <View style={{
            width: 48, height: 28, borderRadius: 14, padding: 3,
            backgroundColor: hidden ? PRIMARY : BORDER,
            alignItems: hidden ? 'flex-end' : 'flex-start', justifyContent: 'center',
          }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: hidden ? ON_PRIMARY : SURFACE }} />
          </View>
        </Pressable>

        {/* Driving stats cards ($/Mile + Miles row) — ON shows the row on the
            dashboard; users hide it by long-pressing the cards. */}
        <Pressable
          onPress={() => { hTap(); setStatCardsHiddenPref(!statCardsHidden); }}
          accessibilityRole="switch"
          accessibilityState={{ checked: !statCardsHidden }}
          accessibilityLabel="Driving stats cards"
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 12,
            backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
            borderColor: BORDER,
            padding: 14, marginBottom: 24,
          }}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name="car" size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Driving stats cards</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Show the $/Mile and Miles cards on your dashboard</Text>
          </View>
          {/* Pill-style toggle (no native Switch — keeps Dark Neon look) */}
          <View style={{
            width: 48, height: 28, borderRadius: 14, padding: 3,
            backgroundColor: !statCardsHidden ? PRIMARY : BORDER,
            alignItems: !statCardsHidden ? 'flex-end' : 'flex-start', justifyContent: 'center',
          }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: !statCardsHidden ? ON_PRIMARY : SURFACE }} />
          </View>
        </Pressable>

        {/* Notifications */}
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🔔 Notifications
        </Text>
        <Pressable
          onPress={onToggleNotif}
          disabled={notifBusy}
          style={[
            {
              flexDirection: 'row', alignItems: 'center', gap: 12,
              backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
              borderColor: notifOn ? PRIMARY : BORDER,
              padding: 14, marginBottom: 24,
              opacity: notifBusy ? 0.6 : 1,
            },
            notifOn ? neonGlow(PRIMARY, 10, 0.25) : undefined,
          ].filter(Boolean) as ViewStyle[]}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name={notifOn ? 'notifications' : 'notifications-off'} size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Daily Motivation</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Morning hype + an evening recap of your day</Text>
          </View>
          {/* Pill-style toggle (no native Switch — keeps Dark Neon look) */}
          <View style={{
            width: 48, height: 28, borderRadius: 14, padding: 3,
            backgroundColor: notifOn ? PRIMARY : BORDER,
            alignItems: notifOn ? 'flex-end' : 'flex-start', justifyContent: 'center',
          }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: notifOn ? ON_PRIMARY : SURFACE }} />
          </View>
        </Pressable>

        {/* Sound */}
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🔊 Sound
        </Text>
        <Pressable
          onPress={onToggleSound}
          style={[
            {
              flexDirection: 'row', alignItems: 'center', gap: 12,
              backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
              borderColor: soundOn ? PRIMARY : BORDER,
              padding: 14, marginBottom: 24,
            },
            soundOn ? neonGlow(PRIMARY, 10, 0.25) : undefined,
          ].filter(Boolean) as ViewStyle[]}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name={soundOn ? 'volume-high' : 'volume-mute'} size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Ka-Ching Sound</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Cash-register sound when you log an entry</Text>
          </View>
          {/* Pill-style toggle (no native Switch — keeps Dark Neon look) */}
          <View style={{
            width: 48, height: 28, borderRadius: 14, padding: 3,
            backgroundColor: soundOn ? PRIMARY : BORDER,
            alignItems: soundOn ? 'flex-end' : 'flex-start', justifyContent: 'center',
          }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: soundOn ? ON_PRIMARY : SURFACE }} />
          </View>
        </Pressable>

        {/* Intro animation */}
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🎬 Startup
        </Text>
        <Pressable
          onPress={onToggleIntro}
          accessibilityRole="switch"
          accessibilityState={{ checked: introOn }}
          accessibilityLabel="Show intro animation"
          style={[
            {
              flexDirection: 'row', alignItems: 'center', gap: 12,
              backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
              borderColor: introOn ? PRIMARY : BORDER,
              padding: 14, marginBottom: 24,
            },
            introOn ? neonGlow(PRIMARY, 10, 0.25) : undefined,
          ].filter(Boolean) as ViewStyle[]}
        >
          <View style={{
            width: 36, height: 36, borderRadius: 18,
            backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name={introOn ? 'play-circle' : 'play-circle-outline'} size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Show intro animation</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Play the ninja intro when the app starts</Text>
          </View>
          {/* Pill-style toggle (no native Switch — keeps Dark Neon look) */}
          <View style={{
            width: 48, height: 28, borderRadius: 14, padding: 3,
            backgroundColor: introOn ? PRIMARY : BORDER,
            alignItems: introOn ? 'flex-end' : 'flex-start', justifyContent: 'center',
          }}>
            <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: introOn ? ON_PRIMARY : SURFACE }} />
          </View>
        </Pressable>

        {/* Profit Goals */}
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🏆 Profit Goals
        </Text>
        {goalRows.map((row, i) => {
          const goal   = goalQueries[i].data;
          const target = Number(goal?.target_profit ?? 0) || 0;
          // Opens the focus-mode editor for this row (long-press on the card,
          // tap on the button, or screen-reader action).
          const openEditor = () => {
            if (editingGoal !== null) return; // one editor at a time
            setGoalInput(target > 0 ? target.toString() : '');
            setEditingGoal(row.tf);
          };
          return (
            <Pressable
              key={`${row.tf}-${themeName}`}
              onLongPress={() => { hTapMed(); openEditor(); }}
              delayLongPress={450}
              accessibilityActions={[{ name: 'activate', label: 'Edit Goal' }]}
              onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') openEditor(); }}
              accessibilityHint="Press and hold to edit this goal"
              android_ripple={{ color: 'rgba(255,255,255,0.06)' }}
              style={({ pressed }) => ({
                backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1,
                borderColor: pressed ? PRIMARY + '66' : BORDER, padding: 14, marginBottom: 10,
                shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3,
                transform: [{ scale: pressed ? 0.97 : 1 }],
              })}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ fontSize: 18 }}>{row.emoji}</Text>
                  <Text style={{ color: TEXT, fontSize: 15, fontWeight: '600' }}>{row.label}</Text>
                </View>
                <Text style={{ color: PRIMARY_TXT, fontSize: 18, fontWeight: '800' }}>
                  {target > 0 ? (hidden ? MASK : `$${target.toFixed(0)}`) : 'Not set'}
                </Text>
              </View>
              {/* Editing happens in the GoalEditorSheet focus-mode modal below. */}
              <Pressable
                onPress={() => { hTap(); openEditor(); }}
                // Holds that start on the button must behave like holds on the
                // card (child Pressable claims the responder from the parent).
                onLongPress={() => { hTapMed(); openEditor(); }}
                delayLongPress={450}
                accessibilityRole="button"
                accessibilityLabel={target > 0 ? `Edit ${row.label}` : `Set ${row.label}`}
                style={{
                  marginTop: 10, borderWidth: 1, borderColor: PRIMARY + '44', borderRadius: 10,
                  minHeight: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: PRI_LITE,
                }}
              >
                <Text style={{ color: PRIMARY_TXT, fontSize: 13, fontWeight: '700' }}>
                  {target > 0 ? '✏️ Edit Goal' : '+ Set Goal'}
                </Text>
              </Pressable>
            </Pressable>
          );
        })}

        {/* Focus-mode goal editor (nested Modal — presents above this sheet and
            locks all interaction with the settings list beneath). */}
        <GoalEditorSheet
          visible={editingGoal !== null}
          title={editingGoal
            ? `${goalRows.find((r) => r.tf === editingGoal)?.label ?? 'Goal'}`
            : 'Goal'}
          subtitle="Profit target for this timeframe"
          initialValue={goalInput}
          placeholder="Enter amount..."
          saving={upsertGoal.isPending}
          onSave={(val) => { if (editingGoal) upsertGoal.mutate({ tf: editingGoal, target: val }); }}
          onCancel={() => setEditingGoal(null)}
        />

        {/* Report a Problem (nested Modal — presents above this sheet) */}
        <ReportProblemModal
          visible={showReport}
          onClose={() => setShowReport(false)}
          defaultEmail={user?.email || undefined}
          themeName={themeName}
        />

        {/* Theme switcher */}
        <Text style={{
          color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase',
          letterSpacing: 1.5, marginTop: 24, marginBottom: 12,
        }}>
          🎨 Appearance
        </Text>
        {([
          { pref: 'light' as const, label: '☀️ Light', desc: 'Clean white with neon accents', swatch: THEMES.light },
          { pref: 'dark' as const, label: '🌙 Dark', desc: 'True-black with neon glow', swatch: THEMES.dark },
        ]).map(({ pref, label, desc, swatch }) => {
          const active = themePreference === pref;
          return (
            <Pressable
              key={pref}
              onPress={() => { hTap(); setThemeName(pref); }}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${label} theme`}
              style={{
                backgroundColor: SURFACE,
                borderRadius: 14,
                borderWidth: active ? 2 : 1,
                borderColor: active ? PRIMARY : BORDER,
                padding: 14,
                marginBottom: 10,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 44,
              }}
            >
              {/* Color swatch row showing the theme's surface + accent + green */}
              <View style={{ flexDirection: 'row', borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: BORDER }}>
                <View style={{ width: 18, height: 36, backgroundColor: swatch.BG }} />
                <View style={{ width: 18, height: 36, backgroundColor: swatch.SURFACE }} />
                <View style={{ width: 18, height: 36, backgroundColor: swatch.PRIMARY }} />
                <View style={{ width: 18, height: 36, backgroundColor: swatch.GREEN }} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>{label}</Text>
                <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>{desc}</Text>
              </View>
              {active && (
                <Ionicons name="checkmark-circle" size={22} color={PRIMARY_TXT} />
              )}
            </Pressable>
          );
        })}

        {/* ── Timezone ──────────────────────────────────────────────────── */}
        <View style={{ height: 28 }} />
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🌍  Timezone
        </Text>
        <TimezoneRow />

        {/* ── Subscription (Earnings Ninja Pro) ─────────────────────────── */}
        {proAvailable && (
          <>
            <View style={{ height: 28 }} />
            <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
              ⭐  Earnings Ninja Pro
            </Text>
            {!isPro && (
              <Pressable
                onPress={() => { hTap(); triggerUpgrade(); }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1.5, borderColor: PRIMARY, padding: 14, marginBottom: 12 }}
              >
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name="rocket" size={18} color={PRIMARY_TXT} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>
                    {trialDays ? `Try Pro Free for ${trialDays} Days` : 'Upgrade to Pro'}
                  </Text>
                  <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>
                    {trialDays
                      ? 'Analytics, AI & tax exports — cancel anytime'
                      : 'Analytics, AI, tax exports & more'}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={PRIMARY_TXT} />
              </Pressable>
            )}
            <Pressable
              onPress={async () => { hTap(); await presentCustomerCenter(); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 14, marginBottom: 12 }}
            >
              <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={isPro ? 'card' : 'star'} size={18} color={PRIMARY_TXT} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Manage Subscription</Text>
                {isPro && <Text style={{ color: GREEN, fontSize: 12, marginTop: 1, fontWeight: '700' }}>Pro active</Text>}
              </View>
              <Ionicons name="chevron-forward" size={18} color={MUTED} />
            </Pressable>
            <Pressable
              disabled={restoring}
              onPress={async () => {
                if (restoring) return;
                hTap();
                setRestoring(true);
                try {
                  const result = await restore();
                  const { title, message } = restoreAlertCopy(result);
                  Alert.alert(title, message);
                } finally {
                  setRestoring(false);
                }
              }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 14, opacity: restoring ? 0.6 : 1 }}
            >
              <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="refresh" size={18} color={PRIMARY_TXT} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Restore Purchases</Text>
                {restoring && <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>Contacting the store…</Text>}
              </View>
              {restoring ? <ActivityIndicator color={PRIMARY_TXT} /> : <Ionicons name="chevron-forward" size={18} color={MUTED} />}
            </Pressable>
          </>
        )}

        {/* ── Help ──────────────────────────────────────────────────────── */}
        <View style={{ height: 28 }} />
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          ❓  Help
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Replay the app walkthrough"
          onPress={() => {
            hTap();
            // Close Settings first — the walkthrough overlay lives on the
            // dashboard, underneath this sheet. Small delay lets the sheet
            // dismiss before the tour dims the screen.
            onClose();
            setTimeout(() => requestWalkthroughStart({ replay: true }), 450);
          }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 14 }}
        >
          <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="play-circle-outline" size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Replay App Walkthrough</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>Take the 60-second feature tour again</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={MUTED} />
        </Pressable>

        {/* Replay the Add Entry guided tutorial — queues the tour for the next
            time the Add Entry sheet opens (never presented over this sheet,
            per the iOS modal-stacking rule). */}
        <Pressable
          onPress={() => {
            hTap();
            if (user?.id) resetAddEntryWalkthrough(user.id);
            if (user?.id != null) queueAddEntryWalkthroughReplay(user.id);
            onClose();
          }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 14, marginTop: 10 }}
        >
          <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="school-outline" size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Replay Add Entry Walkthrough</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>Learn to log income & expenses — starts when you next open Add Entry</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={MUTED} />
        </Pressable>

        {/* Restore the Getting Started checklist if it was hidden with ✕.
            (No-op once all three goals are complete — it retires forever.) */}
        <Pressable
          onPress={() => {
            hTap();
            if (user?.id) restoreGettingStarted(user.id);
            onClose();
          }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: SURFACE, borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 14, marginTop: 10 }}
        >
          <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="star-outline" size={18} color={PRIMARY_TXT} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Show Getting Started Checklist</Text>
            <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>Bring back the new-user checklist on your dashboard</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={MUTED} />
        </Pressable>

        {/* ── Refer a Driver ────────────────────────────────────────────── */}
        <View style={{ height: 28 }} />
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🎁  Refer a Driver
        </Text>
        <InviteDriverRow />

        {/* Import / Export — CSV bulk import via expo-document-picker.
            Parses inline (no external dep). Expected headers (case-insensitive):
            date, time, type, app, amount, distance_miles, duration_minutes,
            category, note. Order doesn't matter; unknown columns are ignored. */}
        <View style={{ height: 28 }} />
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          📂  Import / Export Data
        </Text>
        <ImportCsvRow
          onDone={() => invalidateEntryData(queryClient)}
          onNeedUpgrade={triggerUpgrade}
        />
        <View style={{ height: 12 }} />
        <ExportCsvRow onNeedUpgrade={triggerUpgrade} />

        {/* Account Security — opt-in email two-factor at sign-in. */}
        <View style={{ height: 28 }} />
        <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
          🔒  Account Security
        </Text>
        <TwoFactorRow />

        {/* Sign Out — the easy-to-reach account action at the bottom of
            Settings. Delete Account sits BELOW it as a deliberately
            low-prominence text link (see next block). */}
        <View style={{ height: 28 }} />
        <Pressable
          onPress={() => Alert.alert('Sign Out', 'Are you sure?', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign Out', style: 'destructive', onPress: logout },
          ])}
          accessibilityRole="button"
          accessibilityLabel="Sign Out"
          style={({ pressed }) => ({
            backgroundColor: SURFACE,
            borderWidth: 1,
            borderColor: pressed ? RED : BORDER,
            borderRadius: 14,
            padding: 16,
            alignItems: 'center',
          })}
        >
          <Text style={{ color: RED, fontWeight: '800', fontSize: 14 }}>Sign Out</Text>
        </Pressable>

        {/* Delete Account — Apple Guideline 5.1.1(v) requires in-app account
            deletion, but it must not read as a primary CTA. Compact centered
            text link at the very bottom, visually subordinate to Sign Out;
            the padded pressable keeps a ≥44pt accessible touch target. Tapping
            opens the existing type-DELETE confirmation flow (unchanged). */}
        <Pressable
          onPress={() => setShowDeleteConfirm(true)}
          accessibilityRole="button"
          accessibilityLabel="Delete Account"
          hitSlop={8}
          style={({ pressed }) => ({
            alignSelf: 'center',
            paddingVertical: 14,
            paddingHorizontal: 24,
            marginTop: 10,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ color: RED, fontWeight: '600', fontSize: 13 }}>Delete Account</Text>
        </Pressable>
      </ScrollView>
      <DeleteAccountConfirmModal
        visible={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        logout={logout}
      />
    </Modal>
  );
}

// ─── Delete Account Confirmation ──────────────────────────────────────────────
// Deliberate, Apple 5.1.1(v)-friendly delete flow: the user must type DELETE to
// enable the button, and we surface that Apple-managed subscriptions are NOT
// cancelled by account deletion (with a working Manage Subscription link).
// Nested inside the Settings Modal, so it needs its own KeyboardAvoidingView —
// a parent KAV never reaches inside a nested RN Modal.
const APPLE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';

function DeleteAccountConfirmModal({
  visible, onClose, logout,
}: { visible: boolean; onClose: () => void; logout: () => Promise<void> }) {
  const { SURFACE, BORDER, TEXT, MUTED, RED, RED_LT, PRIMARY_TXT } = useTheme();
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  // Ref guard in addition to state: blocks a second tap that lands before the
  // state update re-renders the disabled button.
  const inFlight = useRef(false);

  // Reset the typed confirmation every time the sheet opens so a previous
  // "DELETE" never pre-arms the button.
  useEffect(() => {
    if (visible) {
      setConfirmText('');
      setDeleting(false);
      inFlight.current = false;
    }
  }, [visible]);

  const armed = confirmText.trim().toUpperCase() === 'DELETE';

  const onDelete = async () => {
    if (!armed || deleting || inFlight.current) return;
    inFlight.current = true;
    setDeleting(true);
    try {
      await api.deleteAccount();
      // Success: sign out — clears the JWT (SecureStore), AsyncStorage-backed
      // local stores/queues/mirrors, and the persisted React Query cache, then
      // drops the user back to the welcome screen via auth state.
      await logout();
    } catch (e: any) {
      inFlight.current = false;
      setDeleting(false);
      Alert.alert('Could not delete account', e?.message || 'Please try again.');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => { if (!deleting) onClose(); }}>
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 20 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={{ backgroundColor: SURFACE, borderRadius: 18, borderWidth: 1, borderColor: BORDER, padding: 20 }}>
          <Text style={{ color: RED, fontSize: 18, fontWeight: '800', marginBottom: 10 }}>Delete Account</Text>
          <Text style={{ color: TEXT, fontSize: 13, lineHeight: 19, marginBottom: 10 }}>
            Deleting your Earnings Ninja account permanently removes your account and app data.
            This cannot be undone.
          </Text>
          <Text style={{ color: MUTED, fontSize: 13, lineHeight: 19, marginBottom: 12 }}>
            It does not automatically cancel subscriptions managed through Apple. To avoid future
            charges, cancel your subscription in your Apple ID settings.
          </Text>
          <Pressable
            onPress={() => Linking.openURL(APPLE_SUBSCRIPTIONS_URL)}
            disabled={deleting}
            style={{ borderWidth: 1, borderColor: BORDER, borderRadius: 12, padding: 12, alignItems: 'center', marginBottom: 16 }}
          >
            <Text style={{ color: PRIMARY_TXT, fontWeight: '700', fontSize: 13 }}>Manage Subscription</Text>
          </Pressable>

          <Text style={{ color: MUTED, fontSize: 12, marginBottom: 6 }}>
            Type <Text style={{ color: RED, fontWeight: '800' }}>DELETE</Text> to confirm:
          </Text>
          <TextInput
            value={confirmText}
            onChangeText={setConfirmText}
            editable={!deleting}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="DELETE"
            placeholderTextColor={MUTED}
            style={{
              borderWidth: 1, borderColor: armed ? RED : BORDER, borderRadius: 12,
              padding: 12, color: TEXT, fontSize: 15, fontWeight: '700', letterSpacing: 2,
              marginBottom: 16,
            }}
          />

          <Pressable
            onPress={onDelete}
            disabled={!armed || deleting}
            style={{
              backgroundColor: RED_LT,
              borderWidth: 1,
              borderColor: RED + (armed ? 'AA' : '33'),
              borderRadius: 14,
              padding: 15,
              alignItems: 'center',
              opacity: armed || deleting ? 1 : 0.5,
            }}
          >
            {deleting
              ? <ActivityIndicator color={RED} />
              : <Text style={{ color: RED, fontWeight: '800', fontSize: 14 }}>Delete My Account Forever</Text>}
          </Pressable>
          <Pressable onPress={onClose} disabled={deleting} style={{ padding: 12, alignItems: 'center', marginTop: 4 }}>
            <Text style={{ color: MUTED, fontWeight: '700', fontSize: 13 }}>Cancel</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ─── Dashboard Screen ─────────────────────────────────────────────────────────
// ─── Goal Progress Bar ─────────────────────────────────────────────────────
// When profit ≥ 0: green/yellow fill at goalPct%, neon glow when at goal.
// When profit  < 0: empty bar with a subtle red pulse on the track to flag
// that the user is currently in the red on this period's goal.
function GoalProgressBar({
  goalPct, isLoss, color, fallbackTrack,
}: { goalPct: number; isLoss: boolean; color: string; fallbackTrack: string }) {
  const pulse = useSharedValue(1);

  useEffect(() => {
    if (isLoss) {
      pulse.value = withRepeat(
        withSequence(
          withTiming(0.35, { duration: 700, easing: Easing.inOut(Easing.ease) }),
          withTiming(1,    { duration: 700, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
    } else {
      pulse.value = withTiming(1, { duration: 200 });
    }
  }, [isLoss, pulse]);

  const pulseStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));

  return (
    <View
      style={{
        backgroundColor: isLoss ? 'transparent' : fallbackTrack,
        borderRadius: 6,
        height: 8,
        overflow: 'hidden',
        borderWidth: isLoss ? 1 : 0,
        borderColor: isLoss ? '#ef4444' : 'transparent',
      }}
    >
      {isLoss ? (
        // Empty bar (0% fill) with a pulsing red wash to draw the eye.
        <Animated.View
          style={[
            { ...StyleSheet.absoluteFillObject, backgroundColor: '#ef444433' },
            pulseStyle,
          ]}
        />
      ) : (
        <View
          style={{
            width: `${Math.min(goalPct, 100)}%`,
            height: '100%',
            backgroundColor: color,
            borderRadius: 6,
            shadowColor: color,
            shadowOpacity: goalPct >= 100 ? 0.8 : 0.35,
            shadowRadius: goalPct >= 100 ? 8 : 4,
            shadowOffset: { width: 0, height: 0 },
          }}
        />
      )}
    </View>
  );
}

// How many History rows to add to the rendered window per "page". The expanded
// list grows by this amount as the user scrolls toward the bottom, so we never
// mount the entire (potentially 1000+) set in a single frame.
const ENTRY_PAGE = 50;

// ─── Transaction sorting ─────────────────────────────────────────────────────
type SortKey = 'newest' | 'oldest' | 'highest' | 'lowest' | 'platform';
const SORT_OPTIONS: { key: SortKey; label: string; short: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'newest',   label: 'Newest First',      short: 'Newest',   icon: 'arrow-down' },
  { key: 'oldest',   label: 'Oldest First',      short: 'Oldest',   icon: 'arrow-up' },
  { key: 'highest',  label: 'Highest Amount',    short: 'Highest',  icon: 'trending-up' },
  { key: 'lowest',   label: 'Lowest Amount',     short: 'Lowest',   icon: 'trending-down' },
  { key: 'platform', label: 'By Platform (A–Z)', short: 'Platform', icon: 'apps' },
];

// ─── Analytics ───────────────────────────────────────────────────────────────
// Analytics is a full-screen modal opened from a prominent dashboard button
// (the app has no bottom tab bar). It reuses the pure-View ProfitChart and
// theme tokens so it stays 100% OTA-deployable (no native chart libraries).
type AnalyticsPeriod = 'today' | 'yesterday' | 'week' | 'month' | 'last30' | 'all' | 'custom';
const ANALYTICS_PERIODS: { key: AnalyticsPeriod; label: string }[] = [
  { key: 'today',     label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week',      label: 'This Week' },
  { key: 'month',     label: 'This Month' },
  { key: 'last30',    label: 'Last 30 Days' },
  { key: 'all',       label: 'All Time' },
];

// Map the dashboard's currently-viewed period onto the closest Analytics period
// so Analytics opens to whatever the user is looking at on the dashboard.
// today/yesterday/week/month map 1:1; the dashboard-only periods fall back to
// the nearest-magnitude Analytics window (last7→This Week, lastMonth→This Month,
// custom→All Time since Analytics has no custom range).
const dashboardToAnalyticsPeriod = (p: Period): AnalyticsPeriod => {
  switch (p) {
    case 'today':     return 'today';
    case 'yesterday': return 'yesterday';
    case 'week':      return 'week';
    case 'last7':     return 'week';
    case 'month':     return 'month';
    case 'lastMonth': return 'month';
    case 'custom':    return 'all';
    default:          return 'today';
  }
};

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hourTick = (h: number) => {
  const am = h < 12;
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}${am ? 'am' : 'pm'}`;
};
const fmtDayLabel = (d: Date) =>
  d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

// Local YYYY-MM-DD (backend interprets these as inclusive EST calendar days).
const ymdLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Signed vertical neon bar chart, reused for the hourly-earnings, weekday and
// expense-trend distributions. Pure-View (no native chart lib) so it's OTA-safe.
// Bars draw from a centre baseline; the tallest bar gets a brighter neon glow.
function VBarChart({
  buckets,
  positiveColor,
  negativeColor,
  height = 110,
  labels,
  masked = false,
  showGrid = false,
  showAverage = false,
  tooltipLabels,
  resetKey,
}: {
  buckets: number[];
  positiveColor: string;
  negativeColor: string;
  height?: number;
  labels?: (string | null)[];
  masked?: boolean;
  showGrid?: boolean;
  showAverage?: boolean;
  tooltipLabels?: (string | null)[];
  // Changes (e.g. the selected analytics period) clear the tooltip and replay
  // the grow-in even when the bucket COUNT stays the same (24 hours, 7 days).
  resetKey?: string;
}) {
  const { LABEL, DIVIDER } = useTheme();
  const maxAbs = Math.max(1, ...buckets.map(b => Math.abs(b)));
  const hasAny = buckets.some(b => b !== 0);
  const peak = buckets.reduce((mi, v, i, a) => (Math.abs(v) > Math.abs(a[mi]) ? i : mi), 0);
  const avg = buckets.length > 0 ? buckets.reduce((a, b) => a + b, 0) / buckets.length : 0;
  const N = buckets.length;
  const GAP = N > 14 ? 1 : 3;
  const HALF = height / 2;

  // Tap-a-bar tooltip; reset when the bucket count changes (period switch).
  const [sel, setSel] = useState<number | null>(null);
  // Grow-in animation from the zero baseline on (re)mount / period switch.
  const grow = useSharedValue(0);
  useEffect(() => {
    setSel(null);
    grow.value = 0;
    grow.value = withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [N, height, resetKey]);
  const growStyle = useAnimatedStyle(() => ({ transform: [{ scaleY: grow.value }] }));

  if (!hasAny) {
    return (
      <View style={{ height, justifyContent: 'center' }}>
        <View style={{ height: 1.5, backgroundColor: DIVIDER, opacity: 0.4 }} />
        <Text style={{
          color: LABEL, fontSize: 11, textAlign: 'center', marginTop: 10,
          letterSpacing: 1, textTransform: 'uppercase', fontWeight: '700', opacity: 0.6,
        }}>
          No data yet
        </Text>
      </View>
    );
  }

  const amp = HALF - 6;
  const gridSign: 1 | -1 = buckets.some(v => v > 0) ? 1 : -1;

  return (
    <View>
      <View style={{ height }}>
        <Animated.View style={[{ height, flexDirection: 'row', alignItems: 'center', gap: GAP }, growStyle]}>
          {buckets.map((v, i) => {
            const ratio = Math.abs(v) / maxAbs;
            const h = Math.max(v !== 0 ? 3 : 0, ratio * amp);
            const positive = v >= 0;
            const color = positive ? positiveColor : negativeColor;
            const isPeak = i === peak && v !== 0;
            return (
              <Pressable
                key={i}
                onPress={() => setSel(s => (s === i ? null : i))}
                style={{ flex: 1, height: '100%', justifyContent: 'center', position: 'relative' }}
              >
                <View style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 1, backgroundColor: DIVIDER, opacity: 0.35 }} />
                {v !== 0 && (
                  <View style={[
                    {
                      position: 'absolute', left: 0, right: 0,
                      top: positive ? `${50 - (h / height) * 100}%` : '50%',
                      height: h, backgroundColor: color,
                      opacity: isPeak || sel === i ? 1 : 0.65, borderRadius: 3,
                    },
                    isPeak ? neonGlow(color, 8, 0.55) : null,
                  ].filter(Boolean) as ViewStyle[]} />
                )}
              </Pressable>
            );
          })}
        </Animated.View>
        {showGrid && <ChartGrid rowH={height} amp={amp} sign={gridSign} maxAbs={maxAbs} masked={masked} />}
        {showAverage && avg !== 0 && (
          <ChartValueLine rowH={height} amp={amp} maxAbs={maxAbs} value={avg} color={LABEL} opacity={0.55} />
        )}
        {sel !== null && buckets[sel] !== undefined && (
          <ChartTooltip
            label={tooltipLabels?.[sel] ?? labels?.[sel] ?? `#${sel + 1}`}
            value={masked ? MASK : `${buckets[sel] < 0 ? '-' : ''}$${Math.abs(buckets[sel]).toFixed(2)}`}
            index={sel}
            count={N}
          />
        )}
      </View>
      {labels && (
        <View style={{ flexDirection: 'row', marginTop: 7, gap: GAP }}>
          {labels.map((l, i) => (
            <View key={i} style={{ flex: 1, alignItems: 'center', overflow: 'visible' }}>
              {l != null && l !== '' && (
                <Text style={{ color: LABEL, fontSize: 10, fontWeight: '700', width: 38, textAlign: 'center' }}>
                  {l}
                </Text>
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

// Editorial Story design: serif display face for the narrative headline and
// big stat numbers. Georgia ships with iOS; Android falls back to the system
// serif (Noto Serif).
const EDITORIAL_SERIF = Platform.select({ ios: 'Georgia', default: 'serif' });

function AnalyticsModal({ visible, onClose, initialPeriod = 'today' }: { visible: boolean; onClose: () => void; initialPeriod?: AnalyticsPeriod }) {
  const {
    BG, SURFACE, BORDER, PRIMARY, PRIMARY_TXT, PRI_LITE, TEXT, TEXT_MID, MUTED, LABEL,
    GREEN, GREEN_LT, RED, RED_LT, DIVIDER, ON_PRIMARY, isDark,
  } = useTheme();
  const { hidden } = useHiddenMode();
  const insets = useSafeAreaInsets();
  const [aPeriod, setAPeriod] = useState<AnalyticsPeriod>(initialPeriod);
  const [showAllDays, setShowAllDays] = useState(false);
  // Custom day/range picker — reuses the dashboard's CalendarModal. A single
  // tapped day gives an hourly view (from === to), a swept range gives daily.
  const [aCustomRange, setACustomRange] = useState<{ from: string; to: string } | null>(null);
  const [showACalendar, setShowACalendar] = useState(false);

  // ── Free-plan upsell preview ────────────────────────────────────────────
  // Free users see the ENTIRE analytics page — every card, chart, trend and
  // animation — but with the financial values blurred, plus a sticky upgrade
  // CTA. Fails OPEN when RevenueCat is unavailable on this build (matches
  // requirePro / the CSV gates). Non-financial stats (orders, days, miles)
  // stay readable.
  const { available: proAvailable, isPro, presentPaywall } = useSubscription();
  const locked = proAvailable && !isPro;
  // Blur that keeps the EXACT glyph metrics of the real string: the text is
  // rendered transparent and only its soft shadow (in the value's own theme
  // color) is visible. Same string + same font ⇒ zero layout shift, and the
  // shadow inherits whatever color the value uses in Light or Dark mode.
  const blur = (c: string): TextStyle | undefined =>
    locked
      ? { color: 'transparent', textShadowColor: c, textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 12 }
      : undefined;

  // Open to the timeframe the user is currently viewing on the dashboard: sync
  // the selected period to `initialPeriod` each time the modal becomes visible
  // (the component stays mounted, so state would otherwise persist the last-used
  // period across opens). The user can still freely switch periods once open.
  useEffect(() => {
    if (visible) setAPeriod(initialPeriod);
  }, [visible, initialPeriod]);

  // NOTE: the free-user paywall gate now runs at the "View Analytics" button
  // (before this sheet ever opens). Auto-presenting the fullScreen paywall on
  // top of this pageSheet and then unwinding both was leaving the dashboard
  // ScrollView unresponsive on iOS, so the two modals must never stack. The
  // blurred preview + inline Upgrade CTAs below stay as a fallback for the
  // rare case where entitlement lapses while the sheet is already open — but
  // those CTAs must ALSO avoid stacking: on iOS they close this sheet first
  // and only present the paywall from the Modal's onDismiss (after the sheet
  // has fully finished dismissing). Android modals don't have this problem
  // (and RN's Modal onDismiss is iOS-only), so it presents directly there.
  // Off-screen branded share card — captured to a PNG by the header Share button.
  const shareRef = useRef<View | null>(null);

  const pendingPaywall = useRef(false);
  const upgradeFromLockedPreview = useCallback(() => {
    hTap();
    if (Platform.OS === 'ios') {
      pendingPaywall.current = true;
      onClose();
    } else {
      presentPaywall();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, presentPaywall]);
  const onSheetDismissed = useCallback(() => {
    if (pendingPaywall.current) {
      pendingPaywall.current = false;
      presentPaywall();
    }
  }, [presentPaywall]);

  // `todayStamp` (local YYYY-MM-DD) is part of every query key so the cached
  // range refetches automatically after a midnight rollover while the app
  // stays open. The actual range is resolved fresh inside each queryFn so the
  // from/to dates can never be frozen to a stale day.
  const todayStamp = ymdLocal(new Date());

  // Map the selected analytics period onto either a named backend timeframe
  // (week/month — guarantees the numbers match the dashboard) or an explicit
  // from/to range (last30/all). Aggregation is all done client-side.
  const resolveRange = (p: AnalyticsPeriod): { timeframe: string | null; fromIso: string | null; toIso: string | null } => {
    const today = new Date();
    if (p === 'today')     return { timeframe: 'TODAY',     fromIso: null, toIso: null };
    if (p === 'yesterday') return { timeframe: 'YESTERDAY', fromIso: null, toIso: null };
    if (p === 'week')  return { timeframe: 'THIS_WEEK',  fromIso: null, toIso: null };
    if (p === 'month') return { timeframe: 'THIS_MONTH', fromIso: null, toIso: null };
    if (p === 'last30') {
      const from = new Date(today); from.setDate(today.getDate() - 29);
      return { timeframe: null, fromIso: ymdLocal(from), toIso: ymdLocal(today) };
    }
    if (p === 'custom' && aCustomRange) {
      return { timeframe: null, fromIso: aCustomRange.from, toIso: aCustomRange.to };
    }
    return { timeframe: null, fromIso: '2020-01-01', toIso: ymdLocal(today) };
  };

  // Custom ranges must be part of the query key or switching between two
  // different picked ranges would serve the first range's cached data.
  const rangeKey = aPeriod === 'custom' ? `${aCustomRange?.from ?? ''}_${aCustomRange?.to ?? ''}` : '';
  // A bare 'custom' with no picked range yet never fires a query.
  const queryReady = visible && (aPeriod !== 'custom' || !!aCustomRange);

  const rollupQuery = useQuery({
    queryKey: ['analytics-rollup', aPeriod, rangeKey, todayStamp],
    queryFn: () => {
      const r = resolveRange(aPeriod);
      return r.timeframe ? api.getRollup(r.timeframe) : api.getRollupInRange(r.fromIso!, r.toIso!);
    },
    enabled: queryReady,
  });
  const entriesQuery = useQuery({
    queryKey: ['analytics-entries', aPeriod, rangeKey, todayStamp],
    queryFn: () => {
      const r = resolveRange(aPeriod);
      return r.timeframe ? api.getEntries(r.timeframe, 5000) : api.getEntriesInRange(r.fromIso!, r.toIso!, 5000);
    },
    enabled: queryReady,
  });

  const rollup = rollupQuery.data;
  const entries = entriesQuery.data ?? [];
  const loading = rollupQuery.isLoading || entriesQuery.isLoading;

  // Today's daily profit goal — powers the dashed goal line on the multi-day
  // Profit Trend chart. Shares its query key with the Settings goal editor.
  const dailyGoalQuery = useQuery({
    queryKey: ['goal', fmtUTCDate(estTodayUTC())],
    queryFn: () => api.getDailyGoal(fmtUTCDate(estTodayUTC())),
    enabled: visible,
  });
  const dailyGoal = Number(dailyGoalQuery.data?.target_profit ?? 0) || 0;

  // Spend per category — expenses only (stored as negative amounts), summed by
  // their category as positive totals, with each share of the total spend.
  const categoryData = useMemo(() => {
    // Key by display label — a custom category name when present, else the
    // built-in enum value — so custom categories get their own row instead of
    // all collapsing into OTHER.
    const map = new Map<string, number>();
    for (const e of entries) {
      if (e.type !== 'EXPENSE') continue;
      const cat = entryCategoryLabel(e);
      map.set(cat, (map.get(cat) ?? 0) + Math.abs(Number(e.amount) || 0));
    }
    const total = Array.from(map.values()).reduce((a, b) => a + b, 0);
    const rows = Array.from(map.entries())
      .map(([cat, amt]) => ({ cat, amt, pct: total > 0 ? (amt / total) * 100 : 0 }))
      .sort((a, b) => b.amt - a.amt);
    return { total, rows };
  }, [entries]);

  // Top platforms by NET earnings (signed sum per app — mirrors the backend's
  // by_app rollup, so expenses/cancellations logged under a platform net out).
  const platformData = useMemo(() => {
    // Group by DISPLAY identity so a user-created platform (app=OTHER +
    // custom_app) gets its own bar instead of lumping into "Other".
    const map = new Map<string, { label: string; color: string; amt: number }>();
    for (const e of entries) {
      const label = entryAppLabel(e);
      const key = label.toLowerCase();
      const prev = map.get(key);
      const amt = (prev?.amt ?? 0) + (Number(e.amount) || 0);
      map.set(key, { label, color: prev?.color ?? entryAppColor(e), amt });
    }
    const rows = Array.from(map.values()).sort((a, b) => b.amt - a.amt);
    const maxAbs = Math.max(1, ...rows.map(r => Math.abs(r.amt)));
    return { rows, maxAbs };
  }, [entries]);

  // Miles per active day — divide total miles by the number of distinct
  // calendar days that actually have a revenue (positive-amount) entry, so
  // expense/cancellation-only and idle days don't deflate the average. This
  // keeps the "active day" definition consistent with the per-day averages.
  const milesPerDay = useMemo(() => {
    const totalMiles = rollup?.miles ?? 0;
    const dayKeys = new Set<string>();
    for (const e of entries) {
      if ((Number(e.amount) || 0) <= 0) continue;
      // Eastern calendar day — must match dayAgg's day definition.
      dayKeys.add(easternDayKey(parseServerDate(e.timestamp)));
    }
    const activeDays = Math.max(1, dayKeys.size);
    return totalMiles / activeDays;
  }, [entries, rollup]);

  // The profit-trend chart shows the last 7 days (week) or last 30 days
  // (everything else), reusing the dashboard's pure-View ProfitChart.
  const trendCustomRange = useMemo(() => {
    if (aPeriod === 'custom' && aCustomRange) return aCustomRange;
    const today = new Date();
    const from = new Date(today); from.setDate(today.getDate() - 29);
    return { from: ymdLocal(from), to: ymdLocal(today) };
  }, [aPeriod, aCustomRange]);

  const isSingleDay =
    aPeriod === 'today' || aPeriod === 'yesterday' ||
    (aPeriod === 'custom' && !!aCustomRange && aCustomRange.from === aCustomRange.to);

  // Per-day aggregation across the loaded entries — the backbone for the daily
  // breakdown list, top-earning-days ranking and the per-day averages.
  const dayAgg = useMemo(() => {
    const map = new Map<string, { date: Date; net: number; revenue: number; expenses: number; miles: number; minutes: number; orders: number }>();
    for (const e of entries) {
      // Bucket by the entry's EASTERN calendar day (matches the EST-based
      // rollups) — never the device-local day. The rec.date is built from the
      // eastern Y/M/D as a local-midnight Date purely for display/sorting.
      const { y, m, d: dd } = easternParts(parseServerDate(e.timestamp));
      const key = `${y}-${m - 1}-${dd}`;
      let rec = map.get(key);
      if (!rec) {
        rec = { date: new Date(y, m - 1, dd), net: 0, revenue: 0, expenses: 0, miles: 0, minutes: 0, orders: 0 };
        map.set(key, rec);
      }
      // Sign-based so the daily invariant always holds: revenue = positive
      // inflows, expenses = magnitude of ALL negative outflows (EXPENSE AND
      // CANCELLATION), so net === revenue - expenses for every day.
      const amt = Number(e.amount) || 0;
      rec.net += amt;
      if (amt >= 0) rec.revenue += amt;
      else rec.expenses += -amt;
      rec.miles += Number(e.distance_miles) || 0;
      rec.minutes += Number(e.duration_minutes) || 0;
      if (e.type === 'ORDER') rec.orders += 1;
    }
    return Array.from(map.values()).sort((a, b) => b.date.getTime() - a.date.getTime());
  }, [entries]);

  // Active days = calendar days with at least one revenue (positive-amount)
  // entry. Expense/cancellation-only days are NOT working days and would
  // otherwise deflate the per-day averages. Floored at 1 to avoid divide-by-zero.
  const activeDays = Math.max(1, dayAgg.filter(d => d.revenue > 0).length);
  const totalOrders = useMemo(() => entries.filter(e => e.type === 'ORDER').length, [entries]);

  // Per-active-day averages (idle days excluded so they don't deflate the mean).
  const dailyAverages = useMemo(() => ({
    profit: (rollup?.profit ?? 0) / activeDays,
    revenue: (rollup?.revenue ?? 0) / activeDays,
    orders: totalOrders / activeDays,
  }), [rollup, activeDays, totalOrders]);

  // Best / worst days by net profit, and the top-earning-days ranking.
  const topDays = useMemo(() => [...dayAgg].sort((a, b) => b.net - a.net).slice(0, 5), [dayAgg]);
  const bestDay = topDays[0];

  // Hourly earnings distribution — sum of POSITIVE earning entries by hour of
  // day (gross income, expenses excluded), revealing the most lucrative hours.
  const hourly = useMemo(() => {
    const arr = Array<number>(24).fill(0);
    for (const e of entries) {
      if (e.type === 'EXPENSE') continue;
      const amt = Number(e.amount) || 0;
      if (amt <= 0) continue;
      arr[easternHourOfDay(parseServerDate(e.timestamp))] += amt;
    }
    return arr;
  }, [entries]);
  const peakHour = useMemo(() => hourly.reduce((mi, v, i, a) => (v > a[mi] ? i : mi), 0), [hourly]);
  const hasHourly = hourly.some(v => v > 0);

  // Net profit by weekday (Sun..Sat) across the whole loaded period.
  const weekday = useMemo(() => {
    const arr = Array<number>(7).fill(0);
    for (const e of entries) arr[easternWeekday(parseServerDate(e.timestamp))] += Number(e.amount) || 0;
    return arr;
  }, [entries]);
  const bestWeekday = useMemo(() => weekday.reduce((mi, v, i, a) => (v > a[mi] ? i : mi), 0), [weekday]);

  // Daily expense trend — continuous calendar days (gaps shown as zero) so the
  // shape reads as a real time series, capped at 31 bars for legibility.
  const expenseTrendData = useMemo(() => {
    if (isSingleDay) return { values: [] as number[], labels: [] as string[] };
    // Eastern-day span + Eastern-day bucketing (lib/chartBuckets.ts) so the
    // trend lines up with the EST-based dayAgg/rollups above it.
    let { days, endUTC } = dailySpan(aPeriod === 'week' ? 'week' : aPeriod === 'month' ? 'month' : aPeriod === 'custom' && aCustomRange ? 'custom' : 'lastMonth', aCustomRange);
    if (aPeriod !== 'week' && aPeriod !== 'month' && !(aPeriod === 'custom' && aCustomRange)) {
      // Fallback periods used to span 30 days ending today.
      days = 30; endUTC = estTodayUTC();
    }
    days = Math.min(days, 31);
    const idx = new Map<string, number>();
    const values = Array<number>(days).fill(0);
    // Labels come from the SAME day sequence as the buckets, so the axis
    // always shows the Eastern day the money was actually bucketed into.
    const labels = Array<string>(days).fill('');
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(endUTC); d.setUTCDate(endUTC.getUTCDate() - i);
      idx.set(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`, days - 1 - i);
      labels[days - 1 - i] = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    }
    for (const e of entries) {
      // All negative outflows (EXPENSE + CANCELLATION), matching dayAgg.
      const amt = Number(e.amount) || 0;
      if (amt >= 0) continue;
      const j = idx.get(easternDayKey(parseServerDate(e.timestamp)));
      if (j !== undefined) values[j] += -amt;
    }
    return { values, labels };
  }, [entries, aPeriod, aCustomRange, isSingleDay]);
  const expenseTrend = expenseTrendData.values;
  const hasExpenseTrend = expenseTrend.some(v => v > 0);

  // Business (tax-deductible) expense summary — magnitude + count of EXPENSE
  // entries flagged is_business_expense. Also reports the deductible share of
  // total spend so drivers can see how much of their outflow is write-off-able.
  const businessExpenses = useMemo(() => {
    let total = 0, count = 0, allOutflow = 0;
    for (const e of entries) {
      const amt = Number(e.amount) || 0;
      if (amt >= 0) continue;
      allOutflow += -amt;
      if (e.is_business_expense) { total += -amt; count += 1; }
    }
    const share = allOutflow > 0 ? (total / allOutflow) * 100 : 0;
    return { total, count, share };
  }, [entries]);

  // Profit-trend chart driver — reuses the dashboard's pure-View ProfitChart.
  const chartPeriod: 'today' | 'yesterday' | 'week' | 'month' | 'custom' =
    aPeriod === 'today' ? 'today'
    : aPeriod === 'yesterday' ? 'yesterday'
    : aPeriod === 'week' ? 'week'
    : aPeriod === 'month' ? 'month'
    : 'custom';
  const chartTitle =
    isSingleDay ? '📈 Profit by Hour'
    : aPeriod === 'week' ? '📈 Profit Trend (this week)'
    : aPeriod === 'month' ? '📈 Profit Trend (this month)'
    : aPeriod === 'custom' ? '📈 Profit Trend (picked days)'
    : '📈 Profit Trend (last 30 days)';

  const profit  = rollup?.profit ?? 0;
  const isProfit = profit >= 0;
  const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;

  // Total logged driving hours in the period (from entry durations) — powers
  // the editorial "$/hour" narrative stat. Null when nothing has a duration.
  const totalHours = useMemo(() => dayAgg.reduce((a, d) => a + d.minutes, 0) / 60, [dayAgg]);
  const perHour = totalHours > 0 ? profit / totalHours : null;

  // Friendly label for the picked calendar day/range, e.g. "Jul 4" or
  // "Jul 4 – Jul 10" (ymd strings parsed as LOCAL dates, never UTC-shifted).
  const parseYmd = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const fmtShort = (s: string) =>
    parseYmd(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const customLabel = aCustomRange
    ? (aCustomRange.from === aCustomRange.to
        ? fmtShort(aCustomRange.from)
        : `${fmtShort(aCustomRange.from)} – ${fmtShort(aCustomRange.to)}`)
    : 'Pick Days';
  const periodLabel =
    aPeriod === 'custom' ? customLabel
    : (ANALYTICS_PERIODS.find(p => p.key === aPeriod)?.label ?? '');

  const periodNoun =
    aPeriod === 'today' ? 'today'
    : aPeriod === 'yesterday' ? 'yesterday'
    : aPeriod === 'week' ? 'this week'
    : aPeriod === 'month' ? 'this month'
    : aPeriod === 'last30' ? 'these 30 days'
    : aPeriod === 'custom' ? (aCustomRange
        ? (aCustomRange.from === aCustomRange.to ? `on ${fmtShort(aCustomRange.from)}` : `${fmtShort(aCustomRange.from)} – ${fmtShort(aCustomRange.to)}`)
        : 'in this range')
    : 'all time';

  // ── Editorial Story design language ─────────────────────────────────────
  // Serif display headline + stats, sans micro-kickers, hairline dividers,
  // thin data bars. The neon amount reads as yellow text in Dark and as a
  // yellow highlighter behind black text in Light (neon on white is
  // unreadable as text — brand rule: accents are strictly black or #facc15).
  const kicker = (text: string) => (
    <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 2, marginBottom: 16 }}>
      {text}
    </Text>
  );
  const hr = () => <View style={{ height: 1, backgroundColor: DIVIDER, marginVertical: 28 }} />;
  const highlightAmount: TextStyle = isDark
    ? { color: PRIMARY }
    : { backgroundColor: PRIMARY, color: '#000000' };

  const bigStats: { value: string; caption: string; color?: string; hide?: boolean }[] = [
    ...(perHour !== null ? [{ value: money(perHour), caption: 'Average per hour on the road.', hide: true }] : []),
    { value: `$${(rollup?.dollars_per_mile ?? 0).toFixed(2)}`, caption: 'Average per mile driven.', hide: true },
    { value: `$${(rollup?.average_order_value ?? 0).toFixed(2)}`, caption: 'Average order value.', hide: true },
    { value: `${totalOrders}`, caption: 'Deliveries completed.' },
    { value: `${(rollup?.miles ?? 0).toFixed(1)}`, caption: `Miles driven — about ${milesPerDay.toFixed(1)} per active day.` },
    ...(!isSingleDay ? [{ value: money(dailyAverages.profit), caption: 'Average profit per active day.', color: isProfit ? GREEN : RED, hide: true }] : []),
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} onDismiss={onSheetDismissed}>
      <View style={{ flex: 1, backgroundColor: BG }}>
      <ScrollView style={{ flex: 1, backgroundColor: BG }} contentContainerStyle={{ paddingHorizontal: 28, paddingTop: 24, paddingBottom: insets.bottom + 48 + (locked ? 84 : 0) }}>
        {/* Header — editorial kicker + close */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 22 }}>
          <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 2, flex: 1 }} numberOfLines={1}>
            Earnings Report — {periodLabel}
          </Text>
          {!locked && !loading && !rollupQuery.isError && !entriesQuery.isError && (
            <Pressable
              onPress={() => { hTap(); shareCardImage(shareRef); }}
              style={{ padding: 6, minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Share earnings report"
            >
              <Ionicons name="share-outline" size={24} color={PRIMARY_TXT} />
            </Pressable>
          )}
          <Pressable onPress={onClose} style={{ padding: 6, minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }} hitSlop={6} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close-circle" size={28} color={MUTED} />
          </Pressable>
        </View>

        {/* Period filter — sleek segmented bar: one hairline-bordered track,
            neon active pill, single row (scrolls horizontally if needed) */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginBottom: 26, marginHorizontal: -28 }}
          contentContainerStyle={{ paddingHorizontal: 28 }}
        >
          <View style={{
            flexDirection: 'row', backgroundColor: SURFACE, borderRadius: 999,
            borderWidth: 1, borderColor: BORDER, padding: 4,
          }}>
            {ANALYTICS_PERIODS.map(p => {
              const active = aPeriod === p.key;
              return (
                <PressScale
                  key={p.key}
                  onPress={() => { hTap(); setAPeriod(p.key); }}
                  scale={0.96}
                  style={[
                    {
                      paddingHorizontal: 16, minHeight: 44, justifyContent: 'center',
                      borderRadius: 999, backgroundColor: active ? PRIMARY : 'transparent',
                    },
                    active ? neonGlow(PRIMARY, 8, isDark ? 0.35 : 0.2) : undefined,
                  ].filter(Boolean) as ViewStyle[]}
                >
                  <Text style={{ color: active ? ON_PRIMARY : MUTED, fontSize: 13, fontWeight: active ? '800' : '600' }}>
                    {p.label}
                  </Text>
                </PressScale>
              );
            })}
            {/* Day picker chip — opens the calendar to pick a single day or a
                range; the chip label shows the current selection when active. */}
            {(() => {
              const active = aPeriod === 'custom';
              return (
                <PressScale
                  onPress={() => { hTap(); setShowACalendar(true); }}
                  scale={0.96}
                  style={[
                    {
                      flexDirection: 'row', alignItems: 'center', gap: 5,
                      paddingHorizontal: 16, minHeight: 44, justifyContent: 'center',
                      borderRadius: 999, backgroundColor: active ? PRIMARY : 'transparent',
                    },
                    active ? neonGlow(PRIMARY, 8, isDark ? 0.35 : 0.2) : undefined,
                  ].filter(Boolean) as ViewStyle[]}
                  accessibilityLabel="Pick specific days"
                >
                  <Ionicons name="calendar-outline" size={15} color={active ? ON_PRIMARY : MUTED} />
                  <Text style={{ color: active ? ON_PRIMARY : MUTED, fontSize: 13, fontWeight: active ? '800' : '600' }}>
                    {active ? customLabel : 'Pick Days'}
                  </Text>
                </PressScale>
              );
            })()}
          </View>
        </ScrollView>

        {/* Free-plan banner: lock + message + inline upgrade CTA, always visible
            above the (blurred) analytics so the page reads as a premium preview
            rather than broken/empty data. */}
        {locked && (
          <View style={{
            backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1.5, borderColor: PRIMARY,
            padding: 16, marginBottom: 20, alignItems: 'center',
          }}>
            <Ionicons name="lock-closed" size={26} color={PRIMARY_TXT} style={{ marginBottom: 8 }} />
            <Text style={{ color: TEXT, fontSize: 16, fontWeight: '900', textAlign: 'center' }}>
              Unlock Premium Analytics
            </Text>
            <Text style={{ color: MUTED, fontSize: 12, textAlign: 'center', marginTop: 6, lineHeight: 18 }}>
              Upgrade to view your real earnings, trends, hourly income and advanced insights.
              Your full dashboard is below — the numbers unlock with Pro.
            </Text>
            <PressScale
              onPress={upgradeFromLockedPreview}
              scale={0.97}
              style={[{
                marginTop: 12, backgroundColor: PRIMARY, borderRadius: 12,
                paddingVertical: 12, paddingHorizontal: 24,
              }, neonGlow(PRIMARY, 10, 0.35)]}
            >
              <Text style={{ color: ON_PRIMARY, fontSize: 14, fontWeight: '900' }}>Upgrade to Premium</Text>
            </PressScale>
          </View>
        )}

        {loading ? (
          <View style={{ paddingVertical: 80, alignItems: 'center' }}>
            <ActivityIndicator color={PRIMARY_TXT} />
          </View>
        ) : (rollupQuery.isError || entriesQuery.isError) ? (
          /* Never show a blank page: on a failed load, keep the layout with an
             explicit message + retry instead of empty cards. */
          <View style={{ paddingVertical: 60, alignItems: 'center', gap: 12 }}>
            <Ionicons name="cloud-offline-outline" size={34} color={MUTED} />
            <Text style={{ color: TEXT, fontSize: 15, fontWeight: '700' }}>Couldn't load your analytics</Text>
            <Text style={{ color: MUTED, fontSize: 12, textAlign: 'center' }}>
              Check your connection and try again.
            </Text>
            <PressScale
              onPress={() => { hTap(); rollupQuery.refetch(); entriesQuery.refetch(); }}
              scale={0.96}
              style={{ backgroundColor: PRIMARY, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 28, marginTop: 4 }}
            >
              <Text style={{ color: ON_PRIMARY, fontWeight: '900', fontSize: 14 }}>Retry</Text>
            </PressScale>
          </View>
        ) : (
          <>
            {/* Editorial headline — the whole story in one serif sentence */}
            <View style={{ marginBottom: 6 }}>
              <Text style={{ fontFamily: EDITORIAL_SERIF, color: TEXT, fontSize: 34, lineHeight: 42, letterSpacing: -0.5 }}>
                {isProfit ? 'You earned' : "You're down"}{'\n'}
                <Text style={[{ fontFamily: EDITORIAL_SERIF, fontWeight: '700' }, highlightAmount, blur(isDark ? PRIMARY : '#000000')]}>
                  {hidden ? MASK : money(Math.abs(profit))}
                </Text>
                {'\n'}{periodNoun}.
              </Text>
              <Text style={{ color: MUTED, fontSize: 14, lineHeight: 22, marginTop: 14 }}>
                {totalOrders} {totalOrders === 1 ? 'delivery' : 'deliveries'} across {(rollup?.miles ?? 0).toFixed(1)} miles
                {totalHours > 0 ? ` and ${totalHours.toFixed(1)} hours` : ''}.{' '}
                {!hidden && (
                  <>
                    <Text style={blur(GREEN)}>{`$${(rollup?.revenue ?? 0).toFixed(0)} in`}</Text>
                    <Text>, </Text>
                    <Text style={blur(RED)}>{`$${Math.abs(rollup?.expenses ?? 0).toFixed(0)} out`}</Text>
                    <Text>.</Text>
                  </>
                )}
              </Text>
            </View>

            {hr()}

            {/* Efficiency — big serif numbers with quiet captions */}
            {kicker('Efficiency')}
            <View style={{ gap: 22, marginBottom: 2 }}>
              {bigStats.map(s => (
                <View key={s.caption}>
                  <Text style={[
                    { fontFamily: EDITORIAL_SERIF, color: s.color ?? TEXT, fontSize: 30, lineHeight: 36, letterSpacing: -0.5 },
                    s.hide ? blur(s.color ?? TEXT) : undefined,
                  ]}>
                    {hidden && s.hide ? MASK : s.value}
                  </Text>
                  <Text style={{ color: MUTED, fontSize: 13, marginTop: 3 }}>{s.caption}</Text>
                </View>
              ))}
            </View>

            {hr()}

            {/* By Platform — thin editorial bars in each platform's color */}
            {kicker('By Platform')}
            {platformData.rows.length === 0 ? (
              <Text style={{ color: MUTED, fontSize: 13 }}>No entries in this period.</Text>
            ) : (
              <View style={{ gap: 18 }}>
                {platformData.rows.map(r => {
                  const pos = r.amt >= 0;
                  const width = Math.max(2, (Math.abs(r.amt) / platformData.maxAbs) * 100);
                  return (
                    <View key={r.label}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 7 }}>
                        <Text style={{ color: TEXT, fontSize: 14, fontWeight: '600' }}>{r.label}</Text>
                        <Text style={[{ color: pos ? TEXT : RED, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }, blur(pos ? TEXT : RED)]}>
                          {hidden ? MASK : `${pos ? '' : '-'}$${Math.abs(r.amt).toFixed(2)}`}
                        </Text>
                      </View>
                      <View style={{ height: 6, borderRadius: 3, backgroundColor: DIVIDER, overflow: 'hidden' }}>
                        <View style={{ height: '100%', width: `${width}%`, borderRadius: 3, backgroundColor: pos ? (r.color ?? GREEN) : RED }} />
                      </View>
                    </View>
                  );
                })}
              </View>
            )}

            {/* Narrative highlights — best day / peak hour as a sentence */}
            {!isSingleDay && ((bestDay && bestDay.net > 0) || hasHourly) && (
              <Text style={{ color: MUTED, fontSize: 14, lineHeight: 22, marginTop: 22 }}>
                {bestDay && bestDay.net > 0 && (
                  <>
                    Your best day was <Text style={{ color: TEXT, fontWeight: '700' }}>{fmtDayLabel(bestDay.date)}</Text>
                    {!hidden && <Text> at <Text style={[{ color: GREEN, fontWeight: '700' }, blur(GREEN)]}>{money(bestDay.net)}</Text></Text>}
                    <Text>. </Text>
                  </>
                )}
                {hasHourly && (
                  <>
                    Most earnings landed between <Text style={{ color: TEXT, fontWeight: '700' }}>{hourTick(peakHour)}–{hourTick((peakHour + 1) % 24)}</Text>.
                  </>
                )}
              </Text>
            )}

            {hr()}

            {/* Profit trend */}
            {kicker(chartTitle.replace('📈 ', ''))}
            <ProfitChart
              entries={entries}
              period={chartPeriod}
              customRange={chartPeriod === 'custom' ? trendCustomRange : null}
              dayOffset={0}
              positiveColor={GREEN}
              negativeColor={RED}
              showLabels
              masked={hidden || locked}
              goalValue={dailyGoal}
              showGrid
              showAverage
            />

            {hr()}

            {/* Earnings by hour of day */}
            {kicker('Earnings by Hour')}
            {!hasHourly ? (
              <Text style={{ color: MUTED, fontSize: 13 }}>No earnings logged in this period.</Text>
            ) : (
              <>
                <Text style={{ color: MUTED, fontSize: 13, marginBottom: 14 }}>
                  Best hour: <Text style={{ color: TEXT, fontWeight: '700' }}>{hourTick(peakHour)}–{hourTick((peakHour + 1) % 24)}</Text>
                  {!hidden && <Text>  ·  <Text style={blur(MUTED)}>{money(hourly[peakHour])}</Text></Text>}
                </Text>
                <VBarChart
                  buckets={hourly}
                  positiveColor={PRIMARY}
                  negativeColor={RED}
                  height={110}
                  labels={hourly.map((_, h) => (h % 6 === 0 ? hourTick(h) : null))}
                  masked={hidden || locked}
                  showGrid
                  tooltipLabels={hourly.map((_, h) => `${hourTick(h)}–${hourTick((h + 1) % 24)}`)}
                  resetKey={aPeriod}
                />
              </>
            )}

            {/* Earnings by weekday (multi-day only) */}
            {!isSingleDay && (
              <>
                {hr()}
                {kicker('Profit by Weekday')}
                {weekday.every(v => v === 0) ? (
                  <Text style={{ color: MUTED, fontSize: 13 }}>Not enough data yet.</Text>
                ) : (
                  <>
                    <Text style={{ color: MUTED, fontSize: 13, marginBottom: 14 }}>
                      Strongest day: <Text style={{ color: GREEN, fontWeight: '700' }}>{WEEKDAY_LABELS[bestWeekday]}</Text>
                    </Text>
                    <VBarChart
                      buckets={weekday}
                      positiveColor={GREEN}
                      negativeColor={RED}
                      height={110}
                      labels={WEEKDAY_LABELS}
                      masked={hidden || locked}
                      showGrid
                      resetKey={aPeriod}
                    />
                  </>
                )}
              </>
            )}

            {/* Top earning days (multi-day only) */}
            {!isSingleDay && dayAgg.length > 0 && (
              <>
                {hr()}
                {kicker('Top Earning Days')}
                {topDays.map((d, i) => {
                  const pos = d.net >= 0;
                  return (
                    <View key={d.date.getTime()} style={{
                      flexDirection: 'row', alignItems: 'center', paddingVertical: 12,
                      borderTopWidth: i === 0 ? 0 : 1, borderTopColor: DIVIDER,
                    }}>
                      <Text style={{
                        fontFamily: EDITORIAL_SERIF, color: i === 0 ? (isDark ? PRIMARY : TEXT) : LABEL,
                        fontSize: 20, width: 32,
                      }}>
                        {i + 1}
                      </Text>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: TEXT, fontSize: 14, fontWeight: '600' }}>{fmtDayLabel(d.date)}</Text>
                        <Text style={{ color: MUTED, fontSize: 12, marginTop: 1 }}>{d.orders} orders · {d.miles.toFixed(1)} mi</Text>
                      </View>
                      <Text style={[{ color: pos ? GREEN : RED, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] }, blur(pos ? GREEN : RED)]}>{hidden ? MASK : money(d.net)}</Text>
                    </View>
                  );
                })}
              </>
            )}

            {/* Daily breakdown (multi-day only) */}
            {!isSingleDay && dayAgg.length > 0 && (
              <>
                {hr()}
                {kicker('Daily Breakdown')}
                {(showAllDays ? dayAgg : dayAgg.slice(0, 7)).map((d, i) => {
                  const pos = d.net >= 0;
                  return (
                    <View
                      key={d.date.getTime()}
                      style={{
                        flexDirection: 'row', alignItems: 'center', paddingVertical: 11,
                        borderTopWidth: i === 0 ? 0 : 1, borderTopColor: DIVIDER,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: TEXT, fontSize: 13, fontWeight: '600' }}>{fmtDayLabel(d.date)}</Text>
                        <Text style={{ color: MUTED, fontSize: 11, marginTop: 2 }}>
                          <Text style={blur(MUTED)}>{hidden ? MASK : `$${d.revenue.toFixed(0)} in`}</Text>
                          {d.expenses > 0 && <Text style={[{ color: RED }, blur(RED)]}>{hidden ? '' : `  ·  $${d.expenses.toFixed(0)} out`}</Text>}
                          <Text>{`  ·  ${d.orders} ord`}</Text>
                        </Text>
                      </View>
                      <Text style={[{ color: pos ? GREEN : RED, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }, blur(pos ? GREEN : RED)]}>{hidden ? MASK : money(d.net)}</Text>
                    </View>
                  );
                })}
                {dayAgg.length > 7 && (
                  <PressScale
                    onPress={() => { hTap(); setShowAllDays(v => !v); }}
                    scale={0.97}
                    style={{ marginTop: 10, alignItems: 'center', paddingVertical: 12, minHeight: 44, justifyContent: 'center' }}
                  >
                    <Text style={{ color: PRIMARY_TXT, fontSize: 13, fontWeight: '800', textDecorationLine: 'underline' }}>
                      {showAllDays ? 'Show less' : `Show all ${dayAgg.length} days`}
                    </Text>
                  </PressScale>
                )}
              </>
            )}

            {hr()}

            {/* Expenses — soft surface panel, editorial list */}
            <View style={{ backgroundColor: SURFACE, borderRadius: 18, borderWidth: 1, borderColor: BORDER, padding: 20, marginBottom: 4 }}>
              <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 2, marginBottom: 14 }}>
                Expenses{!hidden && categoryData.rows.length > 0 && (
                  <Text> (<Text style={blur(RED)}>{`$${categoryData.total.toFixed(2)}`}</Text>)</Text>
                )}
              </Text>
              {categoryData.rows.length === 0 ? (
                <Text style={{ color: MUTED, fontSize: 13 }}>No expenses logged in this period.</Text>
              ) : (
                <>
                  {categoryData.rows.map((r, i) => (
                    <View key={r.cat} style={{
                      flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                      paddingVertical: 9, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: DIVIDER,
                    }}>
                      <Text style={{ color: TEXT_MID, fontSize: 14 }}>
                        {EXPENSE_EMOJIS[r.cat as ExpenseCategory] ?? '🏷️'} {r.cat === r.cat.toUpperCase() ? r.cat.charAt(0) + r.cat.slice(1).toLowerCase() : r.cat}
                      </Text>
                      <Text style={{ color: TEXT, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                        <Text style={blur(TEXT)}>{hidden ? MASK : `$${r.amt.toFixed(2)}`}</Text> <Text style={{ color: MUTED, fontSize: 11, fontWeight: '600' }}>· {r.pct.toFixed(0)}%</Text>
                      </Text>
                    </View>
                  ))}
                  {businessExpenses.count > 0 && (
                    <Text style={{ color: MUTED, fontSize: 12, lineHeight: 18, marginTop: 12 }}>
                      💼 <Text style={[{ color: TEXT, fontWeight: '700' }, blur(TEXT)]}>{hidden ? MASK : money(businessExpenses.total)}</Text> of this is tax-deductible — {businessExpenses.count} {businessExpenses.count === 1 ? 'expense' : 'expenses'}, {businessExpenses.share.toFixed(0)}% of total spend.
                    </Text>
                  )}
                  {!isSingleDay && hasExpenseTrend && (
                    <View style={{ marginTop: 16 }}>
                      <Text style={{ color: LABEL, fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 10 }}>
                        Daily Expense Trend
                      </Text>
                      <VBarChart
                        buckets={expenseTrend.map(v => -v)}
                        positiveColor={RED}
                        negativeColor={RED}
                        height={80}
                        labels={expenseTrendData.labels.map((lab, i) => {
                          const step = Math.max(1, Math.ceil(expenseTrendData.labels.length / 5));
                          return i % step === 0 ? lab : null;
                        })}
                        masked={hidden || locked}
                        showGrid
                        showAverage
                        tooltipLabels={expenseTrendData.labels}
                        resetKey={aPeriod}
                      />
                    </View>
                  )}
                </>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* Off-screen branded share card (captured on Share tap; never visible).
          Only rendered when sharing is actually possible — unlocked + loaded —
          so free/loading states carry zero hidden-render cost and there is no
          capturable card holding real numbers while the page is blurred. */}
      {!locked && !loading && !rollupQuery.isError && !entriesQuery.isError && (
      <View style={{ position: 'absolute', left: -1000, top: 0 }} pointerEvents="none">
        <ShareCard
          ref={shareRef}
          data={{
            periodLabel,
            profit,
            revenue: rollup?.revenue ?? 0,
            expenses: Math.abs(rollup?.expenses ?? 0),
            orders: totalOrders,
            miles: rollup?.miles ?? 0,
            perHour,
          }}
        />
      </View>
      )}

      {/* Sticky upgrade CTA — free-plan preview only. Overlays the scroll
          (extra contentContainer padding keeps the last card reachable). */}
      {locked && (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, paddingBottom: Math.max(insets.bottom, 12) + 8 }}>
          <PressScale
            onPress={upgradeFromLockedPreview}
            scale={0.97}
            style={[
              {
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
                backgroundColor: PRIMARY, borderRadius: 16, paddingVertical: 16,
              },
              neonGlow(PRIMARY, 14, 0.45),
            ]}
          >
            <Ionicons name="lock-closed" size={18} color={ON_PRIMARY} />
            <Text style={{ color: ON_PRIMARY, fontSize: 16, fontWeight: '900' }}>Upgrade to Unlock Your Numbers</Text>
          </PressScale>
        </View>
      )}
      </View>
      {/* Day/range picker — reuses the dashboard's CalendarModal (nested Modal
          inside this pageSheet presents on top on iOS). Read-only here: no
          onDeleteEntries, so the calendar's bulk-erase path stays hidden. */}
      <CalendarModal
        visible={showACalendar}
        onClose={() => setShowACalendar(false)}
        onApplyRange={(from, to) => {
          setACustomRange({ from, to });
          setAPeriod('custom');
        }}
      />
    </Modal>
  );
}

// ─── Expenses List ────────────────────────────────────────────────────────────
// Full-screen modal opened by tapping the dashboard's EXPENSES KPI. Lists every
// negative outflow for the selected period with a per-category filter, summing
// the shown rows in a neon header card. Reuses the SAME `['analytics-entries', …]`
// React-Query key as the Analytics modal so it shares the cache and the existing
// add/edit/delete invalidations keep it fresh (see analytics-cache-invalidation).
//
// "Outflows" = every entry with a negative amount, i.e. EXPENSE entries AND
// order CANCELLATIONs. This matches the dashboard EXPENSES KPI (rollup.expenses,
// computed server-side as the magnitude of ALL negative amounts), so the
// drill-down total reconciles exactly with the number the user tapped.
// Groups are display labels: built-in enum values, custom category names, or
// the synthetic 'CANCELLATION' bucket — custom categories get their own group.
type OutflowGroup = string;
type ExpenseCatFilter = OutflowGroup | 'ALL';
// Maps an outflow entry to its filter group: expenses keep their category
// (custom name wins); cancellations collapse into 'CANCELLATION'.
const outflowGroup = (e: Entry): OutflowGroup =>
  e.type === 'CANCELLATION' ? 'CANCELLATION' : entryCategoryLabel(e);
const groupEmoji = (g: OutflowGroup): string =>
  g === 'CANCELLATION' ? '❌' : (EXPENSE_EMOJIS[g as ExpenseCategory] ?? '🏷️');
const groupLabel = (g: OutflowGroup): string => (g === 'CANCELLATION' ? 'Cancellation' : g);
function ExpensesModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const {
    BG, SURFACE, BORDER, PRIMARY, PRIMARY_TXT, TEXT, TEXT_MID, MUTED, LABEL,
    RED, RED_LT, DIVIDER, ON_PRIMARY,
  } = useTheme();
  const { hidden } = useHiddenMode();
  const insets = useSafeAreaInsets();
  const [ePeriod, setEPeriod] = useState<AnalyticsPeriod>('today');
  const [catFilter, setCatFilter] = useState<ExpenseCatFilter>('ALL');

  // Always reopen on "Today": reset the selected period each time the modal
  // becomes visible (the component stays mounted, so state would otherwise
  // persist the last-used period across opens).
  useEffect(() => {
    if (visible) setEPeriod('today');
  }, [visible]);

  // Mirrors AnalyticsModal: todayStamp keys the query so it refetches after a
  // midnight rollover, and the range is resolved fresh inside the queryFn.
  const todayStamp = ymdLocal(new Date());
  const resolveRange = (p: AnalyticsPeriod): { timeframe: string | null; fromIso: string | null; toIso: string | null } => {
    const today = new Date();
    if (p === 'today')     return { timeframe: 'TODAY',     fromIso: null, toIso: null };
    if (p === 'yesterday') return { timeframe: 'YESTERDAY', fromIso: null, toIso: null };
    if (p === 'week')  return { timeframe: 'THIS_WEEK',  fromIso: null, toIso: null };
    if (p === 'month') return { timeframe: 'THIS_MONTH', fromIso: null, toIso: null };
    if (p === 'last30') {
      const from = new Date(today); from.setDate(today.getDate() - 29);
      return { timeframe: null, fromIso: ymdLocal(from), toIso: ymdLocal(today) };
    }
    return { timeframe: null, fromIso: '2020-01-01', toIso: ymdLocal(today) };
  };

  const entriesQuery = useQuery({
    queryKey: ['analytics-entries', ePeriod, todayStamp],
    queryFn: () => {
      const r = resolveRange(ePeriod);
      return r.timeframe ? api.getEntries(r.timeframe, 5000) : api.getEntriesInRange(r.fromIso!, r.toIso!, 5000);
    },
    enabled: visible,
  });
  const loading = entriesQuery.isLoading;

  // All negative outflows (EXPENSE + CANCELLATION, stored as negative amounts),
  // most-recent first — matches the dashboard EXPENSES KPI.
  const allExpenses = useMemo(() => {
    const list = (entriesQuery.data ?? []).filter(e => Number(e.amount) < 0);
    return [...list].sort(
      (a, b) => parseServerDate(b.timestamp).getTime() - parseServerDate(a.timestamp).getTime(),
    );
  }, [entriesQuery.data]);

  // Per-group totals (magnitude) drive the filter chips + their counts.
  const catStats = useMemo(() => {
    const m = new Map<OutflowGroup, { total: number; count: number }>();
    for (const e of allExpenses) {
      const g = outflowGroup(e);
      const cur = m.get(g) ?? { total: 0, count: 0 };
      cur.total += Math.abs(Number(e.amount));
      cur.count += 1;
      m.set(g, cur);
    }
    return [...m.entries()].sort((a, b) => b[1].total - a[1].total);
  }, [allExpenses]);

  const shown = useMemo(
    () => (catFilter === 'ALL' ? allExpenses : allExpenses.filter(e => outflowGroup(e) === catFilter)),
    [allExpenses, catFilter],
  );
  const shownTotal = useMemo(
    () => shown.reduce((s, e) => s + Math.abs(Number(e.amount)), 0),
    [shown],
  );

  const money = (v: number) => `$${Math.abs(v).toFixed(2)}`;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: BG }}>
        {/* Header */}
        <View style={{
          flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
          paddingHorizontal: 20, paddingTop: insets.top + 12, paddingBottom: 14,
          borderBottomWidth: 1, borderBottomColor: DIVIDER,
        }}>
          <Text style={{ color: TEXT, fontSize: 20, fontWeight: '800' }}>💸 Expenses</Text>
          <Pressable onPress={onClose} style={{ padding: 6 }} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close-circle" size={28} color={MUTED} />
          </Pressable>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 40 }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Period filter — single inline row, horizontally slidable */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginHorizontal: -20, marginBottom: 18 }}
            contentContainerStyle={{ flexDirection: 'row', gap: 8, paddingHorizontal: 20 }}
          >
            {ANALYTICS_PERIODS.map(p => {
              const active = ePeriod === p.key;
              return (
                <PressScale
                  key={p.key}
                  onPress={() => { hTap(); setEPeriod(p.key); }}
                  scale={0.95}
                  style={[
                    {
                      paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: 1,
                      backgroundColor: active ? PRIMARY : SURFACE,
                      borderColor: active ? PRIMARY : BORDER,
                    },
                    active ? neonGlow(PRIMARY, 8, 0.3) : undefined,
                  ].filter(Boolean) as ViewStyle[]}
                >
                  <Text style={{ color: active ? ON_PRIMARY : TEXT_MID, fontSize: 13, fontWeight: active ? '800' : '600' }}>
                    {p.label}
                  </Text>
                </PressScale>
              );
            })}
          </ScrollView>

          {loading ? (
            <View style={{ paddingVertical: 80, alignItems: 'center' }}>
              <ActivityIndicator color={PRIMARY_TXT} />
            </View>
          ) : (
            <>
              {/* Total card (neon, RED accent) */}
              <View style={[
                {
                  backgroundColor: SURFACE, borderRadius: 18, borderWidth: 1.5, borderColor: RED,
                  paddingVertical: 18, paddingHorizontal: 18, marginBottom: 18,
                },
                neonGlow(RED, 12, 0.28),
              ]}>
                <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.2 }}>
                  {catFilter === 'ALL' ? 'Total Spent' : `${groupEmoji(catFilter)} ${groupLabel(catFilter)}`}
                </Text>
                <Text style={{ color: RED, fontSize: 34, fontWeight: '900', marginTop: 4 }}>
                  {hidden ? MASK : money(shownTotal)}
                </Text>
                <Text style={{ color: MUTED, fontSize: 12, fontWeight: '600', marginTop: 2 }}>
                  {shown.length} {shown.length === 1 ? 'item' : 'items'}
                </Text>
              </View>

              {/* Category filter chips */}
              {catStats.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
                  <PressScale
                    onPress={() => { hTap(); setCatFilter('ALL'); }}
                    scale={0.95}
                    style={{
                      paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                      backgroundColor: catFilter === 'ALL' ? RED_LT : SURFACE,
                      borderColor: catFilter === 'ALL' ? RED : BORDER,
                    }}
                  >
                    <Text style={{ color: catFilter === 'ALL' ? RED : TEXT_MID, fontSize: 12, fontWeight: '700' }}>
                      All ({allExpenses.length})
                    </Text>
                  </PressScale>
                  {catStats.map(([g, s]) => {
                    const active = catFilter === g;
                    return (
                      <PressScale
                        key={g}
                        onPress={() => { hTap(); setCatFilter(active ? 'ALL' : g); }}
                        scale={0.95}
                        style={{
                          paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                          backgroundColor: active ? RED_LT : SURFACE,
                          borderColor: active ? RED : BORDER,
                        }}
                      >
                        <Text style={{ color: active ? RED : TEXT_MID, fontSize: 12, fontWeight: '700' }}>
                          {groupEmoji(g)} {groupLabel(g)} ({s.count})
                        </Text>
                      </PressScale>
                    );
                  })}
                </View>
              )}

              {/* Expense list */}
              {shown.length === 0 ? (
                <View style={{ paddingVertical: 60, alignItems: 'center' }}>
                  <Text style={{ fontSize: 40, marginBottom: 10 }}>🧾</Text>
                  <Text style={{ color: MUTED, fontSize: 14, fontWeight: '600', textAlign: 'center' }}>
                    No expenses or cancellations for this period.
                  </Text>
                </View>
              ) : (
                <View style={{
                  backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1, borderColor: BORDER,
                  overflow: 'hidden',
                }}>
                  {shown.map((e, i) => {
                    const g = outflowGroup(e);
                    const biz = !!e.is_business_expense;
                    const title = g === 'CANCELLATION' ? `Cancellation · ${entryAppLabel(e)}` : groupLabel(g);
                    const when = parseServerDate(e.timestamp);
                    return (
                      <View
                        key={e.id}
                        style={{
                          flexDirection: 'row', alignItems: 'center',
                          paddingVertical: 12, paddingHorizontal: 16,
                          borderTopWidth: i === 0 ? 0 : 1, borderTopColor: DIVIDER,
                        }}
                      >
                        <View style={{
                          width: 40, height: 40, borderRadius: 12,
                          backgroundColor: biz ? '#3b82f622' : RED + '18',
                          alignItems: 'center', justifyContent: 'center', marginRight: 12,
                        }}>
                          <Text style={{ fontSize: 18 }}>{biz ? '💼' : groupEmoji(g)}</Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: TEXT, fontSize: 14, fontWeight: '700' }} numberOfLines={1}>
                            {title}
                            {biz ? <Text style={{ color: '#3b82f6', fontWeight: '700' }}>  💼 Business</Text> : null}
                          </Text>
                          <Text style={{ color: LABEL, fontSize: 11, marginTop: 1 }} numberOfLines={1}>
                            {when.toLocaleDateString('en-US', { timeZone: getUserTz(), month: 'short', day: 'numeric' })}
                            {' · '}
                            {when.toLocaleTimeString('en-US', { timeZone: getUserTz(), hour: 'numeric', minute: '2-digit', hour12: true })}
                          </Text>
                          {e.note ? (
                            <Text style={{ color: MUTED, fontSize: 11, marginTop: 2, fontStyle: 'italic' }} numberOfLines={1}>
                              {e.note}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={{ color: RED, fontSize: 15, fontWeight: '800' }}>
                          {hidden ? MASK : `-${money(Number(e.amount))}`}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { sandbox, accounts, selected, switchAccount, addAccount, limits, spent, demoGetExpenseCats, type SpendingLimit } from '@/lib/demoStore';
import { templateNames, type TemplateName } from '@/lib/workspaces';
import { estDateIsoForOffset } from '@/lib/estRange';

function WorkspaceTools({header=false, change}:{header?:boolean;change:(id:string)=>void}) {
  const {SURFACE,TEXT,PRIMARY,PRIMARY_TXT,ON_PRIMARY,BORDER,MUTED,RED,GREEN}=useTheme();
  const {hidden}=useHiddenMode();
  const [open,setOpen]=useState(false);
  const [name,setName]=useState('');
  const [kind,setKind]=useState<TemplateName>('Personal');
  const [draft,setDraft]=useState<SpendingLimit>({category:'*',start:estDateIsoForOffset(),end:estDateIsoForOffset(6),cents:0});
  const [amount,setAmount]=useState('');
  const [edit,setEdit]=useState(-1);
  const all=selected==='all';
  const current=accounts.find(a=>a.id===selected);
  const rows=limits.get(selected)||[];
  const label=(key:string)=>key==='*'?'All expenses':key.startsWith('custom:')?key.slice(7):key[0]+key.slice(1).toLowerCase();
  const field={color:TEXT,borderWidth:1,borderColor:BORDER,borderRadius:12,padding:12,fontSize:16};
  const button=(title:string,action:()=>void,active=false)=>
    <PressScale key={title} onPress={()=>{hTap();action()}} style={{backgroundColor:active?PRIMARY:SURFACE,borderColor:active?PRIMARY:BORDER,borderWidth:1,padding:12,borderRadius:14}}>
      <Text style={{color:active?ON_PRIMARY:PRIMARY_TXT,fontWeight:'700',textAlign:'center'}}>{title}</Text>
    </PressScale>;
  function choose(id:string){setOpen(false);change(id)}
  function begin(i:number){
    setEdit(i);setAmount(i<0?'':(rows[i].cents/100).toFixed(2));
    setDraft(rows[i]||{category:'*',start:estDateIsoForOffset(),end:estDateIsoForOffset(6),cents:0});setOpen(true);
  }
  function save(){
    const cents=Math.round(Number(amount)*100);
    if(!/^\d+(\.\d{1,2})?$/.test(amount)||!Number.isSafeInteger(cents)||cents<=0)return Alert.alert('Enter a positive spending limit');
    if(draft.start>draft.end)return Alert.alert('End date must be on or after start date');
    const next=rows.slice();next[edit<0?next.length:edit]={...draft,cents};limits.set(selected,next);setOpen(false);
  }
  const money=(c:number)=>hidden?'••••':'$'+(c/100).toFixed(2);
  return <>
    {header?<Pressable accessibilityRole="button" onPress={()=>{hTap();setOpen(true)}} style={{flex:1,minHeight:44,justifyContent:'center'}}>
      <Text style={{color:PRIMARY_TXT,fontWeight:'800',fontSize:10}}>NINJA · TEST</Text>
      <Text numberOfLines={1} style={{color:TEXT,fontWeight:'900',fontSize:16}}>{current?.name??'All Accounts'} ▾</Text>
    </Pressable>:<View style={{gap:10}}>
      <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
        <Text style={{color:MUTED,fontSize:11,fontWeight:'700',letterSpacing:1.5}}>BUDGETS</Text>
        {button('+ Budget',()=>begin(-1))}
      </View>
      {rows.map((b,i)=>{
        const used=spent(b),left=b.cents-used,tone=left<0?RED:left<=b.cents*.2?PRIMARY_TXT:GREEN;
        return <PressScale key={String(i)} onPress={()=>begin(i)} style={{backgroundColor:SURFACE,borderRadius:20,borderWidth:1,borderColor:BORDER,padding:16,gap:8}}>
          <Text style={{color:TEXT,fontWeight:'800'}}>{label(b.category)} · {money(b.cents)}</Text>
          <Text style={{color:MUTED,fontSize:12}}>{b.start} – {b.end}</Text>
          {!hidden&&<GoalProgressBar goalPct={Math.min(100,100*used/b.cents)} isLoss={false} color={tone} fallbackTrack={BORDER}/>}
          <Text style={{color:tone,fontWeight:'700'}}>{money(used)} spent · {money(Math.abs(left))} {left<0?'over':'left'}</Text>
        </PressScale>
      })}
    </View>}
    <Modal visible={open} presentationStyle="pageSheet" animationType="slide" onRequestClose={()=>setOpen(false)}>
      <KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined} style={{flex:1,backgroundColor:SURFACE}}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:20,gap:14,paddingBottom:80}}>
        <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
          <Text style={{color:TEXT,fontSize:22,fontWeight:'900'}}>{header?'Accounts':edit<0?'New budget':'Edit budget'}</Text>
          {button('Close',()=>setOpen(false))}
        </View>
        {header?<><Text style={{color:MUTED}}>Test data resets when the app restarts.</Text>
          {button('All Accounts',()=>choose('all'),all)}
          {accounts.map(a=>button(a.name,()=>choose(a.id),selected===a.id))}
          <Text style={{color:TEXT,fontSize:17,fontWeight:'800'}}>Add account</Text>
          <TextInput style={field} value={name} onChangeText={setName} maxLength={30} placeholder="Account name" placeholderTextColor={MUTED}/>
          <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{templateNames.map(k=>button(k,()=>setKind(k),kind===k))}</View>
          {button('Create account',()=>{try{choose(addAccount(name,kind))}catch{Alert.alert('Enter a unique account name')}},true)}
        </>:<>
          <Text style={{color:MUTED}}>{current?.name??'All Accounts'} · Spending limit ($)</Text>
          <TextInput accessibilityLabel="Spending limit" style={field} keyboardType="decimal-pad" value={amount} onChangeText={v=>setAmount(v.replace(',','.'))} placeholder="0.00" placeholderTextColor={MUTED}/>
          {(['start','end'] as const).map(k=><View key={k} style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}>
            <Text style={{color:TEXT}}>{k==='start'?'Starts':'Ends'}</Text>
            <DateTimePicker mode="date" value={new Date(draft[k]+'T12:00:00')} onChange={(_,d)=>{if(d)setDraft({...draft,[k]:[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')})}}/>
          </View>)}
          <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>{['*',...Object.keys(EXPENSE_EMOJIS),...demoGetExpenseCats().map(c=>'custom:'+c.name)].map(k=>button(label(k),()=>setDraft({...draft,category:k}),draft.category===k))}</View>
          {button('Save budget',save,true)}
          {edit>=0&&button('Remove budget',()=>Alert.alert('Remove budget?','Expenses will stay in your account.',[{text:'Cancel'},{text:'Remove',style:'destructive',onPress:()=>{limits.set(selected,rows.filter((_,i)=>i!==edit));setOpen(false)}}]))}
        </>}
      </ScrollView></KeyboardAvoidingView>
    </Modal>
  </>;
}

export default function DashboardScreen(){
  const [revision,setRevision]=useState(0);
  const client=useMemo(()=>new QueryClient({defaultOptions:{queries:{networkMode:'always',retry:false},mutations:{networkMode:'always'}}}),[revision]);
  if(!sandbox)return <DashboardContent change={()=>{}}/>;
  return <QueryClientProvider client={client}><DashboardContent key={revision} change={id=>{
    if(client.isMutating())return Alert.alert('Wait for the current change to save');
    switchAccount(id);setRevision(v=>v+1);
  }}/></QueryClientProvider>;
}
function DashboardContent({change}:{change:(id:string)=>void}){
  const metrics=accounts.find(a=>a.id===selected)?.metrics;

  const {
    BG, SURFACE, CARD_BG, CARD, BORDER, PRIMARY, PRIMARY_TXT, ACCENT, PRI_LITE, PRI_DARK,
    TEXT, TEXT_MID, MUTED, LABEL, DIM, GREEN, GREEN_LT, RED, RED_LT, DIVIDER, ON_PRIMARY,
  } = useTheme();
  const { requirePro } = useSubscription();
  const { hidden, toggle: toggleHidden } = useHiddenMode();
  const { themeName, setThemeName } = useThemeControls();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState<Period>('today');
  const [refreshing, setRefreshing] = useState(false);
  // Inline drill-down: tap the EXPENSES KPI to expand an itemized list of the
  // current period's outflows right under the stats row (tap again to collapse).
  const [expensesExpanded, setExpensesExpanded] = useState(false);

  // ── Scroll-to-Top floating button ─────────────────────────────────────
  // Ref to the main History/dashboard ScrollView so the FAB can animate it
  // back to the top. `showScrollTop` only flips when the scroll offset crosses
  // the threshold (returning prev when unchanged lets React bail out of a
  // re-render on every scroll frame). A reanimated shared value drives the
  // fade/scale in-out so the heavy Dashboard tree isn't re-rendered per frame.
  const scrollRef = useRef<ScrollView>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const fabAnim = useSharedValue(0);
  // Live values the scroll handler reads without being re-created (keeps the
  // useCallback stable). Assigned during render once the real values exist.
  const sortedLenRef = useRef(0);
  const showAllRef = useRef(false);
  // Live scroll offset for the walkthrough's scroll-into-view (relative scroll).
  const scrollYRef = useRef(0);
  const onHistoryScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const y = contentOffset.y;
    scrollYRef.current = y;
    const next = y > 400;
    setShowScrollTop(prev => (prev === next ? prev : next));
    // Grow the rendered window as we approach the bottom of the expanded list.
    if (!showAllRef.current) return;
    const distanceToBottom = contentSize.height - (y + layoutMeasurement.height);
    if (distanceToBottom < 600) {
      // Bail out (return prev) once everything is rendered so a parked-at-bottom
      // scroll position can't spin setState every frame.
      setRenderLimit(prev => (prev >= sortedLenRef.current ? prev : prev + ENTRY_PAGE));
    }
  }, []);
  useEffect(() => {
    fabAnim.value = withTiming(showScrollTop ? 1 : 0, { duration: 200, easing: Easing.out(Easing.quad) });
  }, [showScrollTop, fabAnim]);
  const fabStyle = useAnimatedStyle(() => ({
    opacity: fabAnim.value,
    transform: [
      { scale: 0.7 + fabAnim.value * 0.3 },
      { translateY: (1 - fabAnim.value) * 10 },
    ],
  }));
  const scrollToTop = useCallback(() => {
    hTap();
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, []);

  // Let the walkthrough scroll cut-off anchors (goals, analytics, KPIs) into
  // view before spotlighting them.
  useEffect(() => {
    registerWalkthroughScroller((dy: number) => {
      const y = Math.max(0, scrollYRef.current + dy);
      scrollYRef.current = y; // scrollTo doesn't fire onScroll synchronously
      scrollRef.current?.scrollTo({ y, animated: true });
    });
    return () => registerWalkthroughScroller(null);
  }, []);

  const [showAdd, setShowAdd] = useState(false);
  const [addPrefill, setAddPrefill] = useState<AddEntryPrefill | undefined>(undefined);
  const [showSettings, setShowSettings] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  // Guards the async Pro-gate on the "View Analytics" button against
  // double-taps (two concurrent requirePro() calls can strand the paywall
  // promise — openFallback() has a single resolver slot).
  const analyticsGateBusy = useRef(false);
  // Off-screen branded share card — captured to a PNG by the hero Share button.
  const dashShareRef = useRef<View | null>(null);
  const [showExpenses, setShowExpenses] = useState(false);

  // History list multi-select state. `selectionMode` toggles the row UI into
  // checkbox-mode; `selectedIds` is the set of currently-selected entry IDs.
  // `editingEntry` opens AddEntryModal in edit mode when non-null.
  const [selectionMode, setSelectionMode] = useState(false);
  const [detailEntry, setDetailEntry] = useState<Entry | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [exportingSel, setExportingSel] = useState(false);
  const [editingEntry, setEditingEntry] = useState<Entry | undefined>(undefined);
  const toggleSelect = useCallback((id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  // Watch for `?openEntry=1[&type=…&amount=…]` from the iOS widget deep link.
  // Open the AddEntry modal with prefill, then immediately strip the params
  // so the modal doesn't reopen on subsequent navigations.
  const searchParams = useLocalSearchParams<{ openEntry?: string; type?: string; amount?: string }>();
  useEffect(() => {
    if (searchParams.openEntry === '1') {
      const t = searchParams.type === 'EXPENSE' ? 'EXPENSE' : searchParams.type === 'REVENUE' ? 'REVENUE' : undefined;
      setAddPrefill({ type: t, amount: searchParams.amount });
      setShowAdd(true);
      router.setParams({ openEntry: undefined, type: undefined, amount: undefined } as never);
    }
  }, [searchParams.openEntry, searchParams.type, searchParams.amount]);
  const [editingGoal, setEditingGoal] = useState(false);
  // Transient "✓ Goal saved" confirmation shown on the goal card after a save.
  const [goalSaved, setGoalSaved] = useState(false);
  const goalSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (goalSavedTimer.current) clearTimeout(goalSavedTimer.current); }, []);
  const [goalInput, setGoalInput] = useState('');
  const [showAllEntries, setShowAllEntries] = useState(false);
  // Incremental render window for the expanded History list. Tapping "Show all"
  // used to mount EVERY row in a single frame — at 1000+ entries that froze the
  // UI. We now render in `ENTRY_PAGE`-sized chunks and grow the window as the
  // user scrolls near the bottom, so the worst case is one screenful at a time.
  const [renderLimit, setRenderLimit] = useState(ENTRY_PAGE);
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // Transaction sort order for the History list. Defaults to newest-first
  // (the order the backend already returns). `showSortMenu` toggles the
  // bottom-sheet picker.
  const [sortBy, setSortBy] = useState<SortKey>('newest');
  const [showSortMenu, setShowSortMenu] = useState(false);
  // Clear the query whenever the search bar closes. Decoupled from the tap
  // handler so the toggle stays a pure functional update — no side effects
  // inside the setState updater (avoids React 19 strict-mode double-fire).
  useEffect(() => {
    if (!showSearchBar && searchQuery) setSearchQuery('');
  }, [showSearchBar]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showCalendar, setShowCalendar] = useState(false);
  // When the user picks a range from the calendar, period === 'custom' and this
  // holds the YYYY-MM-DD bounds (inclusive, EST).
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);
  // Swipe navigation offset. 0 = the live, current window for the selected chip.
  // Steps by the chip's natural unit: ±1 day for Today/Yesterday, ±1 week for
  // This Week / Last 7 Days, ±1 calendar month for This Month / Last Month.
  // Reset to 0 whenever the user switches chips. Unused for the custom range.
  const [navOffset, setNavOffset] = useState(0);

  const tf = period === 'custom'
    ? 'TODAY' // unused — but keeps query keys typed cleanly
    : PERIODS.find(p => p.key === period)!.tf;

  // Day-granular periods navigate via the backend's day_offset param (only valid
  // for the TODAY timeframe). Today: offset N → day_offset N. Yesterday: the live
  // window is already -1, so offset N → day_offset N-1.
  const isDayPeriod = period === 'today' || period === 'yesterday';
  const dayApiOffset = period === 'today' ? navOffset
    : period === 'yesterday' ? navOffset - 1
    : 0;

  // Aggregate periods (week/month) at a non-zero offset resolve to an explicit
  // EST date range queried via the range endpoints. null → use the timeframe path
  // (offset 0, day-periods, or custom), which preserves goal semantics.
  const navRange = navRangeFor(period, navOffset);

  // effectiveDayOffset stays the single-day offset actually shown (used by the
  // widget-sync "is this really today?" guard and the chart's hourly view).
  const effectiveDayOffset = isDayPeriod ? dayApiOffset : 0;

  // Default date for NEW entries added while viewing a PAST day (offset < 0 =>
  // yesterday/back). File a new entry under the EST calendar day the user is
  // looking at. We shift the EST calendar date (not the absolute instant) by the
  // offset and anchor to 16:00 UTC — that lands at 11:00 EST / 12:00 EDT, firmly
  // mid-day either way, so easternDateTime always reports the intended EST date.
  // (Naive `now + offset*86_400_000` drifts a day near EST midnight on DST
  // transition days, e.g. the 23h spring-forward day.) Today (0) or aggregate
  // periods => undefined (use live now).
  // Set when the user taps "+ Add Entry" on an empty calendar day — overrides
  // the offset-derived default below for that one open, cleared on close.
  const [calendarAddDate, setCalendarAddDate] = useState<Date | undefined>(undefined);
  const addEntryDefaultDate = useMemo(() => {
    if (!(isDayPeriod && effectiveDayOffset < 0)) return undefined;
    const { date } = easternDateTime(new Date());
    const [y, m, d] = date.split('-').map(Number);
    // Anchor to NOON in the ACCOUNT zone of the viewed day (a fixed-UTC hour
    // could land on the wrong account-zone day for far-from-Eastern zones).
    const target = new Date(Date.UTC(y, m - 1, d + effectiveDayOffset));
    return new Date(estWallToUTCms(
      target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate(), 12,
    ));
  }, [isDayPeriod, effectiveDayOffset]);

  // Which period tab to HIGHLIGHT. Data is always driven by `period`; when swiping
  // through individual days we keep showing that single day's numbers but move the
  // highlighted tab to reflect how far back the viewed day is (calendar-based).
  // For aggregate/custom periods the highlight is just the active period itself.
  const displayChip: Period = isDayPeriod ? dayOffsetToChip(effectiveDayOffset) : period;

  // Canonical day offset (0 = today, -1 = yesterday, …) kept in a ref so the
  // swipe/chevron handler can step it synchronously. This makes rapid repeated
  // taps that cross the Today↔Yesterday boundary accumulate correctly instead
  // of dropping steps to a stale `period`/`navOffset` closure. Re-synced after
  // every commit (covers chip taps, which set period/navOffset directly).
  const dayOffsetRef = useRef(0);
  useEffect(() => {
    dayOffsetRef.current = isDayPeriod ? dayApiOffset : 0;
  }, [isDayPeriod, dayApiOffset]);

  // Day-periods resolve an INDEPENDENT per-date daily goal keyed by the EST
  // calendar date being viewed (DAILY:YYYY-MM-DD), so editing one day's goal
  // never affects another day. Dates never explicitly edited inherit the
  // legacy TODAY default server-side. Aggregate periods keep their own
  // weekly/monthly goal. Read + edit use the same key.
  const goalTf = isDayPeriod ? 'TODAY' : tf;
  // EST "today" as state so the per-date goal key rolls over at EST midnight
  // even if the app stays open (interval tick + foreground re-check). Without
  // this, a memo keyed only on the offset would keep reading/writing
  // yesterday's goal after the day boundary.
  const [estTodayIso, setEstTodayIso] = useState(() => fmtUTCDate(estTodayUTC()));
  useEffect(() => {
    const tick = () => {
      const now = fmtUTCDate(estTodayUTC());
      setEstTodayIso(prev => (prev === now ? prev : now));
    };
    const id = setInterval(tick, 60_000);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') tick(); });
    return () => { clearInterval(id); sub.remove(); };
  }, []);
  const dayDateIso = useMemo(() => {
    const base = estTodayUTC();
    base.setUTCDate(base.getUTCDate() + effectiveDayOffset);
    return fmtUTCDate(base);
  }, [effectiveDayOffset, estTodayIso]);
  const goalKey = isDayPeriod ? `DAILY:${dayDateIso}` : tf;

  // Stable cache keys: custom range, nav range (aggregate offset), or the plain
  // timeframe+day_offset path. Each distinct window gets its own cache slot.
  const rollupKey  = period === 'custom'
    ? ['rollup', 'custom', customRange?.from, customRange?.to]
    : navRange
    ? ['rollup', tf, 'nav', navRange.from, navRange.to]
    : ['rollup', isDayPeriod ? 'TODAY' : tf, effectiveDayOffset];
  const entriesKey = period === 'custom'
    ? ['entries', 'custom', customRange?.from, customRange?.to]
    : navRange
    ? ['entries', tf, 'nav', navRange.from, navRange.to]
    : ['entries', isDayPeriod ? 'TODAY' : tf, effectiveDayOffset];

  const { data: rollup, isLoading: rollupLoading } = useQuery({
    queryKey: rollupKey,
    queryFn: () => period === 'custom' && customRange
      ? api.getRollupInRange(customRange.from, customRange.to)
      : navRange
      ? api.getRollupInRange(navRange.from, navRange.to)
      : api.getRollup(isDayPeriod ? 'TODAY' : tf, effectiveDayOffset),
    enabled: period !== 'custom' || !!customRange,
  });

  const { data: entries = [] } = useQuery({
    queryKey: entriesKey,
    queryFn: () => period === 'custom' && customRange
      ? api.getEntriesInRange(customRange.from, customRange.to)
      : navRange
      ? api.getEntriesInRange(navRange.from, navRange.to)
      : api.getEntries(isDayPeriod ? 'TODAY' : tf, 200, effectiveDayOffset),
    enabled: period !== 'custom' || !!customRange,
  });

  // Goals only exist for the fixed timeframes — disable the goal query in custom mode.
  const { data: goal, refetch: refetchGoal } = useQuery({
    queryKey: ['goal', goalKey],
    queryFn: () => (isDayPeriod ? api.getDailyGoal(dayDateIso) : api.getGoal(goalTf)),
    enabled: period !== 'custom',
  });

  // ── Optimistic delete plumbing (shared by single / multi-select / calendar) ──
  // Deleting an entry must IMMEDIATELY reset the dashboard KPIs and the goal
  // progress bar to reflect the remaining entries — without waiting for the
  // network round-trip. The goal % is derived from `rollup.profit`
  // (rawGoalPct = profit / target), so the key move is patching `profit` in the
  // cached rollup the instant a row is removed. That also drives the negative
  // case: when the remaining profit drops below 0, `isGoalLoss` flips and the
  // bar switches to the empty red-pulse state. Snapshots are kept for rollback
  // and the server is invalidated afterwards to converge on the truth.
  type DeleteCtx = {
    prevRollup: Array<[readonly unknown[], Rollup | undefined]>;
    prevEntries: Array<[readonly unknown[], Entry[] | undefined]>;
  };

  const optimisticRemove = useCallback(async (ids: number[]): Promise<DeleteCtx> => {
    // Guarded cancels (see queryInvalidation.ts): cancelling a data-less first
    // fetch here stranded the active window pending-forever when the delete
    // errored — the dashboard rendered empty until a full restart.
    await cancelQueriesWithData(queryClient, ['rollup']);
    await cancelQueriesWithData(queryClient, ['entries']);
    // Snapshot ALL rollup/entries caches for an exact rollback, but only PATCH
    // the ACTIVE period's rollup. The deleted rows belong to the list the user
    // is deleting from (the active entries cache), so applying the delta to the
    // active rollup is correct; applying it to every cached window (TODAY/WEEK/
    // MONTH/dayOffset/custom) could write wrong values into windows that don't
    // contain these rows. The reconcile invalidation below refreshes the rest.
    const prevRollup  = queryClient.getQueriesData<Rollup>({ queryKey: ['rollup'] });
    const prevEntries = queryClient.getQueriesData<Entry[]>({ queryKey: ['entries'] });
    const idSet = new Set(ids);

    // The rows being deleted, taken from the active entries cache. If NONE of
    // the deleted ids are in the active period (e.g. a calendar delete of an
    // out-of-period row), we leave the active rollup untouched and let the
    // reconcile refetch handle it — patching here would recompute values from a
    // 200-row-capped cache and introduce drift for a window that didn't change.
    const activeEntries = queryClient.getQueryData<Entry[]>(entriesKey) ?? [];
    const removed = activeEntries.filter(e => idSet.has(e.id));

    if (removed.length > 0) {
      // Sum the removed rows' contribution. Amount is SIGNED (expenses /
      // cancellations are negative), so key off the sign rather than the type:
      // amount >= 0 reduces revenue, amount < 0 reduces expenses.
      let dRevenue = 0, dExpenses = 0, dMiles = 0, dHours = 0;
      for (const e of removed) {
        const amt = Number(e.amount) || 0;
        if (amt >= 0) dRevenue += amt; else dExpenses += Math.abs(amt);
        dMiles += Number(e.distance_miles) || 0;
        dHours += (Number(e.duration_minutes) || 0) / 60;
      }

      // average_order_value mirrors the backend: sum of ORDER-type amounts
      // divided by the ORDER-type count (NOT all positive rows — BONUS is
      // excluded). Recompute from the entries that REMAIN in the active period.
      const remainingOrders = activeEntries.filter(e => !idSet.has(e.id) && e.type === 'ORDER');
      const remainingOrderRevenue = remainingOrders.reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const remainingOrderCount = remainingOrders.length;

      queryClient.setQueryData<Rollup>(rollupKey, (old) => {
        if (!old) return old;
        const revenue  = old.revenue  - dRevenue;
        const expenses = old.expenses - dExpenses;
        const profit   = revenue - expenses;
        const miles    = old.miles - dMiles;
        const hours    = old.hours - dHours;
        return {
          ...old,
          revenue,
          expenses,
          profit,
          miles,
          hours,
          dollars_per_mile: miles > 0 ? profit / miles : 0,
          average_order_value: remainingOrderCount > 0 ? remainingOrderRevenue / remainingOrderCount : 0,
          goal_progress: old.goal?.target_profit
            ? profit / old.goal.target_profit
            : old.goal_progress ?? null,
        };
      });
    }

    // Removing rows by id from EVERY entries cache is always safe — a row only
    // lives in caches whose window contains it — so the History list stays in
    // sync regardless of which period view is mounted.
    queryClient.setQueriesData<Entry[]>({ queryKey: ['entries'] }, (old) =>
      Array.isArray(old) ? old.filter(e => !idSet.has(e.id)) : old,
    );

    return { prevRollup, prevEntries };
  }, [queryClient, rollupKey, entriesKey]);

  const rollbackRemove = useCallback((ctx?: DeleteCtx) => {
    if (!ctx) return;
    for (const [key, data] of ctx.prevRollup)  queryClient.setQueryData(key, data);
    for (const [key, data] of ctx.prevEntries) queryClient.setQueryData(key, data);
  }, [queryClient]);

  // Reconcile every dashboard-feeding cache with the server after a delete
  // (single / bulk / calendar erase). Uses the shared "entry data changed"
  // helper so the Analytics modal's separate cache keys stay in sync too.
  const reconcileAfterDelete = useCallback(() => {
    invalidateEntryData(queryClient);
  }, [queryClient]);

  const deleteMutation = useMutation({
    mutationFn: api.deleteEntry,
    onMutate: (id: number) => optimisticRemove([id]),
    onError: (_e, _id, ctx) => {
      rollbackRemove(ctx);
      reconcileAfterDelete();
      Alert.alert('Error', 'Failed to delete entry.');
    },
    onSuccess: () => { reconcileAfterDelete(); notifyEarningsChanged(); },
  });

  // Bulk delete — fires DELETE requests in parallel, then invalidates once
  // at the end so the list re-renders a single time. The backend has no
  // batch endpoint, so this is just Promise.allSettled over the per-id
  // delete. Failures are surfaced as a count in an Alert. The optimistic patch
  // removes ALL ids up front; if some deletes fail, the reconcile refetch
  // brings the surviving rows (and their KPI contribution) back.
  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      const results = await Promise.allSettled(ids.map(id => api.deleteEntry(id)));
      const failed = results.filter(r => r.status === 'rejected').length;
      return { total: ids.length, failed };
    },
    onMutate: (ids: number[]) => optimisticRemove(ids),
    onSuccess: ({ total, failed }) => {
      reconcileAfterDelete();
      notifyEarningsChanged();
      exitSelectionMode();
      if (failed > 0) {
        Alert.alert('Partial delete', `Deleted ${total - failed} of ${total}. ${failed} failed.`);
      } else {
        hNotifyOk();
      }
    },
    onError: (_e, _ids, ctx) => {
      rollbackRemove(ctx);
      reconcileAfterDelete();
      Alert.alert('Error', 'Bulk delete failed.');
    },
  });

  const upsertGoalMutation = useMutation({
    mutationFn: ({ target }: { target: number }) =>
      isDayPeriod ? api.upsertDailyGoal(dayDateIso, target) : api.upsertGoal(goalTf, target),
    // Optimistically patch the goal query AND the active rollup's goal /
    // goal_progress so a saved goal shows instantly — and STICKS when offline
    // (the onSuccess refetch fails and is retained, so this patch is what the
    // user keeps seeing until the queued upsert drains on reconnect).
    onMutate: async ({ target }) => {
      // Guarded cancels (see queryInvalidation.ts): the rollup cancel is the
      // dangerous one — onSuccess here never invalidates ['rollup'], so a
      // cancelled data-less first fetch of the active rollup had NOTHING to
      // restart it and the KPIs stayed empty until a full restart.
      await cancelQueriesWithData(queryClient, ['goal', goalKey]);
      await cancelQueriesWithData(queryClient, rollupKey);
      const prevGoal = queryClient.getQueryData<Goal | null>(['goal', goalKey]);
      const prevRollup = queryClient.getQueryData<Rollup>(rollupKey);
      queryClient.setQueryData(['goal', goalKey], (old: any) => ({
        id: old?.id ?? -1,
        timeframe: goalTf,
        goal_name: old?.goal_name ?? 'Goal',
        target_profit: target,
      }));
      queryClient.setQueryData<Rollup>(rollupKey, (old) =>
        old
          ? {
              ...old,
              goal: { target_profit: target, goal_name: old.goal?.goal_name ?? 'Goal' },
              goal_progress: target > 0 ? old.profit / target : null,
            }
          : old,
      );
      return { prevGoal, prevRollup };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx) {
        queryClient.setQueryData(['goal', goalKey], ctx.prevGoal);
        queryClient.setQueryData(rollupKey, ctx.prevRollup);
      }
      // Permanent failure (transient ones are queued and resolve as success) —
      // never fail silently, or Save looks like it did nothing.
      Alert.alert('Goal not saved', 'Your goal could not be saved. Please try again.');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['goal'] });
      refetchGoal();
      setEditingGoal(false);
      hNotifyOk();
      markGettingStartedMilestone('goal');
      // Transient "✓ Goal saved" confirmation on the goal card.
      setGoalSaved(true);
      if (goalSavedTimer.current) clearTimeout(goalSavedTimer.current);
      goalSavedTimer.current = setTimeout(() => setGoalSaved(false), 2500);
      // A new/changed goal target alters "remaining to goal" in the recap.
      notifyEarningsChanged();
    },
  });

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await invalidateEntryData(queryClient);
    setRefreshing(false);
  }, [queryClient]);

  const n = (v: unknown) => Number(v) || 0;
  const profit    = n(rollup?.profit);
  const revenue   = n(rollup?.revenue);
  const expenses  = n(rollup?.expenses);
  const miles     = n(rollup?.miles);
  const perMile   = n(rollup?.dollars_per_mile);
  const avgOrder  = n(rollup?.average_order_value);

  // Itemized outflows for the current period (EXPENSE + CANCELLATION, stored as
  // negative amounts), most-recent first — powers the inline expandable list
  // under the EXPENSES KPI. Reconciles with the EXPENSES KPI (rollup.expenses).
  const periodExpenses = useMemo(
    () => (entries ?? [])
      .filter(e => Number(e.amount) < 0)
      .sort((a, b) => parseServerDate(b.timestamp).getTime() - parseServerDate(a.timestamp).getTime()),
    [entries],
  );

  // Push today's net profit AND gross revenue to the iOS widget whenever we're
  // actually viewing today (period === 'today' && dayOffset === 0). Other
  // periods would lie to the widget about "today".
  useEffect(() => {
    if (period === 'today' && effectiveDayOffset === 0 && rollup) {
      widgetSync.pushProfit(profit);
      widgetSync.pushRevenue(revenue);
    }
  }, [profit, revenue, period, effectiveDayOffset, rollup]);
  const rawGoal   = goal?.target_profit;
  const goalTarget = (rawGoal !== undefined && rawGoal !== null) ? Number(rawGoal) || null : null;
  // Filter entries by search query (matches app label, type, category, note, amount)
  const q = searchQuery.trim().toLowerCase();
  const isSearching = q !== '';
  // Memoized so the per-entry search scan only re-runs when the entry set or
  // query actually change — not on every render. This also gives `sortedEntries`
  // (below) a stable input identity so ITS memo can bail out too. Matters at
  // scale (1000+ entries) where re-filtering every render would be wasteful.
  const filteredEntries = useMemo(() => (
    !isSearching
      ? entries
      : entries.filter(e => {
          const amt = Number(e.amount);
          const fields = [
            e.app,
            entryAppLabel(e),
            e.type,
            e.category ?? '',
            e.custom_category ?? '',
            e.note ?? '',
            String(e.amount),
            amt.toFixed(2),
            `$${amt.toFixed(2)}`,
          ].join(' ').toLowerCase();
          return fields.includes(q);
        })
  ), [entries, q, isSearching]);
  // Sort the (already search-filtered) entries. Sorting is applied after
  // filtering so search + sort compose, and counts/totals stay correct
  // (sorting never changes the set, only the order).
  const sortedEntries = useMemo(() => {
    const arr = [...filteredEntries];
    switch (sortBy) {
      case 'oldest':
        arr.sort((a, b) => parseServerDate(a.timestamp).getTime() - parseServerDate(b.timestamp).getTime());
        break;
      case 'highest':
        arr.sort((a, b) => Number(b.amount) - Number(a.amount));
        break;
      case 'lowest':
        arr.sort((a, b) => Number(a.amount) - Number(b.amount));
        break;
      case 'platform':
        arr.sort((a, b) => {
          const la = entryAppLabel(a).toLowerCase();
          const lb = entryAppLabel(b).toLowerCase();
          if (la !== lb) return la < lb ? -1 : 1;
          // Tie-break alphabetical platforms by newest-first.
          return parseServerDate(b.timestamp).getTime() - parseServerDate(a.timestamp).getTime();
        });
        break;
      case 'newest':
      default:
        arr.sort((a, b) => parseServerDate(b.timestamp).getTime() - parseServerDate(a.timestamp).getTime());
        break;
    }
    return arr;
  }, [filteredEntries, sortBy]);
  // Expanded: render only the current incremental window (grown on scroll).
  // Collapsed: the usual 8-row preview.
  const displayedEntries = showAllEntries ? sortedEntries.slice(0, renderLimit) : sortedEntries.slice(0, 8);
  // Keep the scroll handler's refs current without re-creating the callback.
  sortedLenRef.current = sortedEntries.length;
  showAllRef.current = showAllEntries;

  // Safety: whenever the currently-visible entry set changes (period switch,
  // day swipe, search filter, custom-range pick), prune `selectedIds` to the
  // intersection of what's actually shown. Keyed to `filteredEntries` (the
  // search-filtered set) so refining a search can't leave hidden rows
  // selected — bulk-delete operates on `selectedIds`, so we must never retain
  // an id the user can no longer see. Sorting doesn't change membership, so
  // it isn't a dependency. We don't auto-exit selection mode, because the
  // user may genuinely want to keep selecting across a search refinement.
  useEffect(() => {
    if (!selectionMode || selectedIds.size === 0) return;
    const visibleIds = new Set(filteredEntries.map(e => e.id));
    let changed = false;
    const next = new Set<number>();
    selectedIds.forEach(id => {
      if (visibleIds.has(id)) next.add(id); else changed = true;
    });
    if (changed) setSelectedIds(next);
  }, [filteredEntries, selectionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset the incremental render window when the *view* changes (period switch,
  // day swipe, search query). Keyed to those signals — NOT to entries content —
  // so a routine refetch after add/edit doesn't yank the user's scrolled-open
  // window back to the first page.
  useEffect(() => { setRenderLimit(ENTRY_PAGE); }, [period, effectiveDayOffset, q, customRange?.from, customRange?.to]);

  const orderCount = entries.filter(e => Number(e.amount) > 0).length;

  const isProfit   = profit >= 0;
  const profitColor = isProfit ? GREEN : RED;
  const profitBg    = isProfit ? GREEN_LT : RED_LT;

  // Goal progress. Clamp to [0, 100]: a negative profit is rendered as an
  // empty bar (with a red pulse — see GoalProgressBar) rather than a
  // negative-width fill, which RN would error on anyway.
  const safeGoal  = goalTarget ? Number(goalTarget) : 0;
  const rawGoalPct = safeGoal > 0 ? (profit / safeGoal) * 100 : 0;
  const goalPct   = Math.max(0, Math.min(rawGoalPct, 100));
  const isGoalLoss = safeGoal > 0 && profit < 0;
  const goalColor = goalPct >= 100 ? GREEN : PRIMARY;

  // Period label for the date bar. Day-periods show the actual weekday/date being
  // viewed (e.g. "Yesterday • Apr 29"); a navigated aggregate window shows its
  // date span (e.g. "Apr 21 – Apr 27"); the live window shows the chip label.
  const navActive = period !== 'custom';
  const dateLabelForOffset = (off: number) => {
    // Anchor to the EST calendar day (estTodayUTC = EST-today as UTC midnight),
    // NOT the device clock — the data windows are US/Eastern, so a device in
    // another timezone near midnight would otherwise label the wrong day.
    const d = estTodayUTC();
    d.setUTCDate(d.getUTCDate() + off);
    const md = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    if (off === 0)  return `Today • ${md}`;
    if (off === -1) return `Yesterday • ${md}`;
    if (off === 1)  return `Tomorrow • ${md}`;
    const wd = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    return `${wd}, ${md}`;
  };
  const periodLabel = period === 'custom'
    ? `${PERIOD_LABELS[period]} earnings`
    : isDayPeriod
    ? dateLabelForOffset(dayApiOffset)
    : navRange
    ? `${formatShortDate(navRange.from)} – ${formatShortDate(navRange.to)}`
    : `${PERIOD_LABELS[period]} earnings`;

  // ── Swipe-to-navigate gesture ────────────────────────────────────────────
  // Swipe LEFT  → forward in time (offset + 1: later day / next week / next month)
  // Swipe RIGHT → back in time    (offset - 1: earlier day / prev week / prev month)
  // Threshold: |dx| > 50 AND |dx| > |dy|. Disabled only on the custom range.
  // cardShift drives a brief slide so the hero card feels like it moves with the
  // swipe while the KPIs/Goal bar recompute for the new window.
  const cardShift = useSharedValue(0);
  const cardSlideStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: cardShift.value }],
  }));
  const goToOffset = useCallback((delta: number) => {
    if (isDayPeriod) {
      // For day-periods, the canonical day shown (0 = today, -1 = yesterday, …)
      // is independent of which chip is active. Step it by `delta` (via a ref so
      // rapid taps accumulate). The DATA period stays today/yesterday (offset >= 0
      // → today/navOffset; < 0 → yesterday/navOffset+1) so the day_offset — and
      // therefore the cache key + daily goal — is identical regardless of which
      // chip we arrive through. The HIGHLIGHTED tab is derived separately from the
      // single-day offset via `displayChip`/`dayOffsetToChip` (Today → Yesterday →
      // This Week → This Month by EST calendar) so it tracks how far back you've
      // swiped while the numbers stay on that one day.
      const nextDayOffset = dayOffsetRef.current + delta;
      dayOffsetRef.current = nextDayOffset;
      if (nextDayOffset >= 0) {
        setPeriod('today');
        setNavOffset(nextDayOffset);
      } else {
        setPeriod('yesterday');
        setNavOffset(nextDayOffset + 1);
      }
    } else {
      setNavOffset(prev => prev + delta);
    }
    cardShift.value = delta > 0 ? 28 : -28;
    cardShift.value = withTiming(0, { duration: 240 });
    hTap();
  }, [cardShift, isDayPeriod]);
  const swipeGesture = Gesture.Pan()
    .enabled(navActive)
    .activeOffsetX([-15, 15])
    .failOffsetY([-20, 20])
    .onEnd((e) => {
      'worklet';
      const dx = e.translationX;
      const dy = e.translationY;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        runOnJS(goToOffset)(dx < 0 ? 1 : -1);
      }
    });

  // ── Hero metric toggle (tap small number to swap with big number) ──
  const [heroMetric, setHeroMetric] = useState<'profit' | 'revenue'>(sandbox&&metrics&&!metrics.includes('profit')?'revenue':'profit');
  // Tap-to-conceal for the $/Mile + Miles stat cards (device-level display
  // preference, like theme — persists across restarts, applies to any account).
  const [statsConcealed, setStatsConcealed] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem('stat_cards_concealed_v1')
      .then(v => { if (v === '1') setStatsConcealed(true); })
      .catch(() => {});
  }, []);
  const toggleStatsConcealed = () => {
    hTap();
    setStatsConcealed(v => {
      AsyncStorage.setItem('stat_cards_concealed_v1', v ? '0' : '1').catch(() => {});
      return !v;
    });
  };
  // Hide the whole $/Mile + Miles row (not just the numbers). Long-press
  // either card → confirm → row disappears; restored via Settings → Privacy.
  const [statCardsHidden, setStatCardsHiddenPref] = useStatCardsHidden();
  const confirmHideStatCards = () => {
    hTap();
    Alert.alert(
      'Hide these cards?',
      'The $/Mile and Miles cards will be removed from your dashboard. You can bring them back anytime in Settings → Privacy.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Hide',
          style: 'destructive',
          onPress: () => {
            setStatCardsHiddenPref(true);
            // Post-hide hint so the unhide path is never a mystery.
            setTimeout(() => {
              Alert.alert('Cards hidden', 'Turn them back on in Settings → Privacy → Driving stats cards.');
            }, 400);
          },
        },
      ],
    );
  };
  const isProfitHero = heroMetric === 'profit';
  const heroValue   = isProfitHero ? profit  : revenue;
  const heroLabel   = isProfitHero ? 'NET PROFIT' : 'REVENUE';
  const heroColor   = isProfitHero ? profitColor : GREEN;
  const altValue    = isProfitHero ? revenue : profit;
  const altLabel    = isProfitHero ? 'Revenue' : 'Net Profit';

  // ── Animations ──
  const profitPopStyle = usePopOnChange(Math.round(heroValue * 100));   // pop on any cent change
  const ninjaGlowStyle = useMilestoneGlow(profit);                      // logo halo at $50/$100/...

  return (
    <View style={{ flex: 1, backgroundColor: BG }}>
      <ScrollView
        ref={scrollRef}
        onScroll={onHistoryScroll}
        scrollEventThrottle={16}
        // Focus mode: while the goal editor is open, the transparent Modal
        // already blocks new touches — this also kills any in-flight momentum
        // scroll so the background truly freezes. State-driven, so it can
        // never stick disabled after the editor closes.
        scrollEnabled={!editingGoal}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={PRIMARY} />}
        contentContainerStyle={{ paddingBottom: 110 }}
        showsVerticalScrollIndicator={false}
        // Without this, the FIRST tap on the goal editor's Save button while the
        // keyboard is open only dismisses the keyboard — the press never reaches
        // the button, which reads as "Save does nothing".
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Header ────────────────────────────────────────────────────────── */}
        <View style={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 16,
          paddingBottom: 12,
          backgroundColor: SURFACE,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottomWidth: 1,
          borderBottomColor: BORDER,
        }}>
          {/* Left title block: shrinkable so it never pushes the right icons
              off-screen on 320dp-class phones. minWidth:0 lets flex actually
              shrink the inner Text; numberOfLines+adjustsFontSizeToFit caps it. */}
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, marginRight: 8 }}>
            <Animated.View style={[{ borderRadius: 18 }, ninjaGlowStyle]}>
              <Image
                source={require('../../assets/ninja-logo.png')}
                style={{ width: 36, height: 36, resizeMode: 'contain' }}
              />
            </Animated.View>
{sandbox?<WorkspaceTools header change={change}/>:<Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={{ flexShrink: 1, fontSize: 18, fontWeight: '900', letterSpacing: 0.3, color: TEXT }}
            >
              EARNINGS{' '}
              <Text style={{ color: PRIMARY_TXT }}>NINJA</Text>
</Text>}
          </View>
          {/* Right icon group: fixed-size, never shrinks, always visible. */}
          <View style={{ flexDirection: 'row', gap: 8, flexShrink: 0 }}>
            <PressScale
              hitSlop={8}
              accessibilityLabel={showSearchBar ? 'Close search' : 'Search entries'}
              onPress={() => {
                hTap();
                // Functional updater is closure-safe under rapid taps. The
                // searchQuery clear runs in an effect below — keeping side
                // effects out of the updater avoids React 19 double-fire.
                setShowSearchBar(prev => !prev);
              }}
              style={{
                width: 36, height: 36, borderRadius: 10,
                backgroundColor: showSearchBar ? PRIMARY : BG,
                borderWidth: 1, borderColor: showSearchBar ? PRIMARY : BORDER,
                alignItems: 'center', justifyContent: 'center',
              }}
            >
              <Ionicons
                name={showSearchBar ? 'close' : 'search'}
                size={17}
                color={showSearchBar ? ON_PRIMARY : MUTED}
              />
            </PressScale>
            <View ref={registerWalkthroughTarget('calendar')} collapsable={false}>
            <PressScale
              hitSlop={8}
              accessibilityLabel="Open calendar"
              onPress={() => { hTap(); setShowCalendar(true); }}
              style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: BG, borderWidth: 1, borderColor: BORDER, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="calendar-outline" size={17} color={MUTED} />
            </PressScale>
            </View>
            <PressScale
              hitSlop={8}
              accessibilityLabel={hidden ? 'Show amounts' : 'Hide amounts'}
              onPress={() => { hTap(); toggleHidden(); }}
              style={[
                {
                  width: 36, height: 36, borderRadius: 10,
                  backgroundColor: hidden ? PRIMARY : BG,
                  borderWidth: 1, borderColor: hidden ? PRIMARY : BORDER,
                  alignItems: 'center', justifyContent: 'center',
                },
                hidden ? neonGlow(PRIMARY, 8, 0.45) : undefined,
              ].filter(Boolean) as ViewStyle[]}
            >
              <Ionicons name={hidden ? 'eye-off' : 'eye'} size={17} color={hidden ? ON_PRIMARY : MUTED} />
            </PressScale>
            <PressScale
              hitSlop={8}
              accessibilityLabel={themeName === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onPress={() => { hTap(); setThemeName(themeName === 'dark' ? 'light' : 'dark'); }}
              style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: BG, borderWidth: 1, borderColor: BORDER, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name={themeName === 'dark' ? 'sunny' : 'moon'} size={17} color={MUTED} />
            </PressScale>
            <PressScale
              hitSlop={8}
              accessibilityLabel="Open settings"
              onPress={() => { hTap(); setShowSettings(true); }}
              style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: BG, borderWidth: 1, borderColor: BORDER, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="settings-outline" size={17} color={MUTED} />
            </PressScale>
          </View>
        </View>

        {/* ── Numbers Hidden banner ─────────────────────────────────────────── */}
        {hidden && (
          <View style={[
            {
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
              backgroundColor: PRI_LITE, borderBottomWidth: 1, borderBottomColor: PRIMARY + '55',
              paddingVertical: 8, paddingHorizontal: 16,
            },
          ]}>
            <Ionicons name="eye-off" size={14} color={PRIMARY_TXT} />
            <Text style={{ color: PRIMARY_TXT, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 }}>
              Numbers Hidden — tap the eye to show
            </Text>
          </View>
        )}


        {/* ── Period Tabs ───────────────────────────────────────────────────── */}
        <View style={{ backgroundColor: SURFACE, borderBottomWidth: 1, borderBottomColor: BORDER }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 10, gap: 6, flexDirection: 'row' }}>
            {PERIODS.map(p => {
              const active = displayChip === p.key;
              return (
                <PressScale
                  key={p.key}
                  onPress={() => { hTap(); setPeriod(p.key); setNavOffset(0); }}
                  scale={0.92}
                  style={[
                    {
                      paddingHorizontal: 16, paddingVertical: 7, borderRadius: 20,
                      backgroundColor: active ? PRIMARY : 'transparent',
                      borderWidth: 1, borderColor: active ? PRIMARY : BORDER,
                    },
                    active ? neonGlow(PRIMARY, 5, 0.18) : undefined,
                  ].filter(Boolean) as ViewStyle[]}
                >
                  <Text style={{
                    color: active ? ON_PRIMARY : MUTED,
                    fontSize: 13, fontWeight: active ? '800' : '500',
                  }}>
                    {p.label}
                  </Text>
                </PressScale>
              );
            })}
            {/* Custom Range chip — only shown after the user picks a range from the calendar. */}
            {customRange && (
              <PressScale
                onPress={() => { hTap(); setPeriod('custom'); setNavOffset(0); }}
                scale={0.92}
                style={[
                  {
                    flexDirection: 'row', alignItems: 'center', gap: 6,
                    paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20,
                    backgroundColor: period === 'custom' ? PRIMARY : 'transparent',
                    borderWidth: 1, borderColor: period === 'custom' ? PRIMARY : BORDER,
                  },
                  period === 'custom' ? neonGlow(PRIMARY, 5, 0.18) : undefined,
                ].filter(Boolean) as ViewStyle[]}
              >
                <Ionicons
                  name="calendar"
                  size={12}
                  color={period === 'custom' ? ON_PRIMARY : MUTED}
                />
                <Text style={{
                  color: period === 'custom' ? ON_PRIMARY : MUTED,
                  fontSize: 13, fontWeight: period === 'custom' ? '800' : '500',
                }}>
                  {customRange.from === customRange.to
                    ? formatShortDate(customRange.from)
                    : `${formatShortDate(customRange.from)} – ${formatShortDate(customRange.to)}`}
                </Text>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation?.();
                    hTap();
                    setCustomRange(null);
                    if (period === 'custom') { setPeriod('today'); setNavOffset(0); }
                  }}
                  hitSlop={8}
                  style={{ marginLeft: 2 }}
                >
                  <Ionicons
                    name="close"
                    size={13}
                    color={period === 'custom' ? ON_PRIMARY : MUTED}
                  />
                </Pressable>
              </PressScale>
            )}
          </ScrollView>
        </View>

        {/* ── Confirm-email nudge (non-blocking) ────────────────────────────── */}
        <View style={{ paddingHorizontal: 16, paddingTop: 14 }}>
          <EmailVerifyBanner />
        </View>

        {/* ── Search Bar (collapsible) ──────────────────────────────────────── */}
        {showSearchBar && (
          <View style={{
            backgroundColor: SURFACE,
            borderBottomWidth: 1,
            borderBottomColor: BORDER,
            paddingHorizontal: 16,
            paddingVertical: 10,
          }}>
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: BG,
              borderWidth: 1,
              borderColor: PRIMARY,
              borderRadius: 12,
              paddingHorizontal: 12,
              paddingVertical: 10,
              gap: 10,
              ...neonGlow(PRIMARY, 6, 0.25),
            }}>
              <Ionicons name="search" size={18} color={PRIMARY_TXT} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search by app, type, category, note, or amount…"
                placeholderTextColor={MUTED}
                autoFocus
                returnKeyType="search"
                style={{
                  flex: 1,
                  color: TEXT,
                  fontSize: 14,
                  fontWeight: '600',
                  paddingVertical: 0,
                }}
              />
              {searchQuery.length > 0 && (
                <PressScale
                  onPress={() => { hTap(); setSearchQuery(''); }}
                  style={{ padding: 8 }}
                  hitSlop={10}
                  accessibilityLabel="Clear search"
                >
                  <Ionicons name="close-circle" size={18} color={MUTED} />
                </PressScale>
              )}
            </View>
            {q !== '' && (
              <Text style={{
                color: MUTED,
                fontSize: 11,
                fontWeight: '600',
                marginTop: 8,
                marginLeft: 4,
              }}>
                {filteredEntries.length} match{filteredEntries.length === 1 ? '' : 'es'}
              </Text>
            )}
          </View>
        )}

        <View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 12 }}>

          {rollupLoading ? (
            <DashboardSkeleton />
          ) : (
            <>
              {/* ── Main Hero Card with neon glow (toggle Profit↔Revenue) ──── */}
              {/* Horizontal swipe on this card steps the nav offset (± day/week/month). */}
              {/* collapsable={false} keeps the wrapper measurable for the walkthrough spotlight */}
              {/* key={themeName}: force a full remount of the hero subtree on a
                  theme flip (incl. the walkthrough's theme-demo revert). On
                  Android the Revenue/Profit pill was seen keeping its old
                  light-theme background under dark-theme text until a cold
                  restart — a remount makes any frozen native style impossible. */}
              <View key={`hero-${themeName}`} ref={registerWalkthroughTarget('hero')} collapsable={false}>
              <GestureDetector gesture={swipeGesture}>
              <Animated.View style={[
                {
                  backgroundColor: SURFACE,
                  borderRadius: 20,
                  borderWidth: 1,
                  borderColor: heroColor + '33',
                  padding: 20,
                },
                neonGlow(heroColor, 14, 0.22),
                profitPopStyle,
                cardSlideStyle,
              ]}>
                {/* Title row: label on the left, tappable alternate metric inline on the right */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, flex: 1 }}>
                    {heroLabel}
                  </Text>

                  {/* Tappable secondary metric — tap to swap with the big number */}
                  <PressScale
                    onPress={() => { hTap(); setHeroMetric(isProfitHero ? 'revenue' : 'profit'); }}
                    scale={0.96}
                    hitSlop={8}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      paddingVertical: 4,
                      paddingHorizontal: 8,
                      borderRadius: 8,
                      backgroundColor: BG,
                      borderWidth: 1,
                      borderColor: BORDER,
                      // Big values must squeeze, not push the share icon off
                      // the card. flexShrink lets this pill give up width.
                      flexShrink: 1,
                    }}
                  >
                    <Text style={{ color: MUTED, fontSize: 13, fontWeight: '600' }}>
                      {altLabel}:
                    </Text>
                    <AnimatedNumber
                      value={altValue}
                      format={(n) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(2)}
                      style={{ color: TEXT, fontSize: 14, fontWeight: '800' }}
                    />
                    <Ionicons name="swap-horizontal" size={14} color={LABEL} />
                  </PressScale>

                  {/* Share this period as a branded image — top-right corner */}
                  <Pressable
                    onPress={() => { hTap(); shareCardImage(dashShareRef); }}
                    hitSlop={8}
                    style={{ minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center', marginVertical: -10, marginRight: -6 }}
                    accessibilityRole="button"
                    accessibilityLabel="Share earnings"
                  >
                    <Ionicons name="share-outline" size={20} color={PRIMARY_TXT} />
                  </Pressable>
                </View>

                {/* Big number with count-up. Font steps down for 5/6+ digit
                    totals so the value never clips off the card edge. */}
                <AnimatedNumber
                  value={heroValue}
                  format={(n) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(2)}
                  style={{
                    color: heroColor,
                    fontSize: Math.abs(heroValue) >= 1000000 ? 30 : Math.abs(heroValue) >= 100000 ? 34 : Math.abs(heroValue) >= 10000 ? 40 : 48,
                    fontWeight: '900',
                    lineHeight: 56,
                    marginTop: 4,
                  }}
                />

                {/* Date range row — chevrons step the nav offset (back / forward in time). */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
                  <PressScale
                    onPress={() => goToOffset(-1)}
                    disabled={!navActive}
                    scale={0.85}
                    hitSlop={12}
                    style={{ padding: 4, opacity: navActive ? 1 : 0.35 }}
                  >
                    <Ionicons name="chevron-back" size={18} color={navActive ? PRIMARY : LABEL} />
                  </PressScale>
                  <Text style={{ color: MUTED, fontSize: 13, fontWeight: '500', flex: 1, textAlign: 'center' }}>
                    {periodLabel}
                  </Text>
                  <PressScale
                    onPress={() => goToOffset(1)}
                    disabled={!navActive}
                    scale={0.85}
                    hitSlop={12}
                    style={{ padding: 4, opacity: navActive ? 1 : 0.35 }}
                  >
                    <Ionicons name="chevron-forward" size={18} color={navActive ? PRIMARY : LABEL} />
                  </PressScale>
                </View>

                {/* Profit chart — hourly for single-day views, daily otherwise. A
                    navigated aggregate window renders as a custom daily range. */}
                <ProfitChart
                  entries={entries}
                  period={navRange ? 'custom' : period}
                  customRange={navRange ?? customRange}
                  dayOffset={effectiveDayOffset}
                  positiveColor={GREEN}
                  negativeColor={RED}
                  masked={hidden}
                />

                {/* Three stats with count-up */}
                <View ref={registerWalkthroughTarget('kpis')} collapsable={false} style={{ flexDirection: 'row' }}>
                  {[
                    { label: 'EXPENSES',  numeric: Math.abs(expenses), format: (n: number) => `$${Math.round(n)}`, hideable: true, expanded: expensesExpanded, onPress: () => { hTap(); setExpensesExpanded(v => !v); } },
                    { label: 'ORDERS',    numeric: orderCount,         format: (n: number) => `${Math.round(n)}`,  hideable: false },
                    { label: 'AVG ORDER', numeric: avgOrder,           format: (n: number) => `$${Math.round(n)}`, hideable: true },
                  ].filter(stat=>!sandbox||!metrics||metrics.includes('orders')||stat.label==='EXPENSES').map((stat, i) => {
                    const cell = (
                      <>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                          <Text style={{ color: stat.onPress ? PRIMARY : LABEL, fontSize: 9, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8 }}>
                            {stat.label}
                          </Text>
                          {stat.onPress && <Ionicons name={stat.expanded ? 'chevron-down' : 'chevron-forward'} size={9} color={PRIMARY_TXT} />}
                        </View>
                        <AnimatedNumber
                          value={stat.numeric}
                          format={stat.format}
                          hideable={stat.hideable}
                          style={{ color: TEXT, fontSize: 18, fontWeight: '800', marginTop: 2 }}
                        />
                      </>
                    );
                    const cellStyle = {
                      flex: 1,
                      alignItems: 'center' as const,
                      borderLeftWidth: i > 0 ? 1 : 0,
                      borderLeftColor: DIVIDER,
                      paddingVertical: 4,
                    };
                    return stat.onPress ? (
                      <PressScale key={stat.label} onPress={stat.onPress} scale={0.95} style={cellStyle}>
                        {cell}
                      </PressScale>
                    ) : (
                      <View key={stat.label} style={cellStyle}>
                        {cell}
                      </View>
                    );
                  })}
                </View>

              </Animated.View>
              </GestureDetector>
              </View>

              {/* ── Inline expandable EXPENSES drill-down ───────────────────────
                  Tap the EXPENSES KPI above to expand/collapse an itemized list
                  of this period's outflows. Reanimated enter/exit + LinearTransition
                  give a smooth open/close; all colors come from the theme tokens so
                  it stays consistent across Dark/Light. Pure JS → OTA-safe. */}
              {expensesExpanded && (
                <Animated.View
                  entering={FadeInDown.duration(220)}
                  exiting={FadeOutUp.duration(160)}
                  layout={LinearTransition.duration(220)}
                  style={{
                    backgroundColor: SURFACE,
                    borderWidth: 1, borderColor: BORDER, borderRadius: 16,
                    padding: 14, gap: 10,
                  }}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ color: LABEL, fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 1 }}>
                      💸 {PERIOD_LABELS[period]} Expenses
                    </Text>
                    <Text style={{ color: RED, fontSize: 13, fontWeight: '800' }}>
                      {hidden ? MASK : `-$${Math.abs(expenses).toFixed(2)}`}
                    </Text>
                  </View>

                  {periodExpenses.length === 0 ? (
                    <Text style={{ color: MUTED, fontSize: 13, paddingVertical: 8, textAlign: 'center' }}>
                      No expenses in this period 🎉
                    </Text>
                  ) : (
                    periodExpenses.map((e, idx) => {
                      const g = outflowGroup(e);
                      const t = parseServerDate(e.timestamp);
                      const when = t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: getUserTz() });
                      return (
                        <View
                          key={e.id ?? idx}
                          style={{
                            flexDirection: 'row', alignItems: 'center', gap: 10,
                            paddingTop: idx === 0 ? 0 : 8,
                            borderTopWidth: idx === 0 ? 0 : 1, borderTopColor: DIVIDER,
                          }}
                        >
                          <Text style={{ fontSize: 18 }}>{groupEmoji(g)}</Text>
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: TEXT, fontSize: 14, fontWeight: '700' }} numberOfLines={1}>
                              {e.note?.trim() || groupLabel(g)}
                            </Text>
                            <Text style={{ color: MUTED, fontSize: 11, marginTop: 1 }}>
                              {groupLabel(g)} · {when}
                            </Text>
                          </View>
                          <Text style={{ color: RED, fontSize: 14, fontWeight: '800' }}>
                            {hidden ? MASK : `-$${Math.abs(Number(e.amount)).toFixed(2)}`}
                          </Text>
                        </View>
                      );
                    })
                  )}

                  <PressScale
                    onPress={() => { hTap(); setShowExpenses(true); }}
                    scale={0.97}
                    style={{
                      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
                      marginTop: 4, paddingVertical: 8, borderRadius: 10, backgroundColor: PRIMARY,
                      borderWidth: 1, borderColor: PRIMARY,
                    }}
                  >
                    <Text style={{ color: ON_PRIMARY, fontSize: 12, fontWeight: '800' }}>Filter & view by period</Text>
                    <Ionicons name="open-outline" size={13} color={ON_PRIMARY} />
                  </PressScale>
                </Animated.View>
              )}

              {/* ── Secondary Stat Cards: $/Mile, Miles (centered row) ────────
                  Tap either card to conceal/reveal both values (•••).
                  Long-press to hide the whole row (restore in Settings → Privacy). */}
{!statCardsHidden && (!sandbox||!metrics||metrics.includes('miles')) && (
              <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'center' }}>
                <Pressable
                  onPress={toggleStatsConcealed}
                  onLongPress={confirmHideStatCards}
                  accessibilityRole="button"
                  accessibilityLabel={statsConcealed ? 'Show $/Mile' : 'Hide $/Mile'}
                  accessibilityHint="Long press to hide these cards completely"
                  style={{ flex: 1, maxWidth: '48%' }}
                >
                  {statsConcealed
                    ? <StatCard label="$/Mile" icon="📍" value={'•••'} />
                    : <StatCard label="$/Mile" icon="📍" value={`$${perMile.toFixed(2)}`} numericValue={perMile} format={(n) => `$${n.toFixed(2)}`} />}
                </Pressable>
                <Pressable
                  onPress={toggleStatsConcealed}
                  onLongPress={confirmHideStatCards}
                  accessibilityRole="button"
                  accessibilityLabel={statsConcealed ? 'Show Miles' : 'Hide Miles'}
                  accessibilityHint="Long press to hide these cards completely"
                  style={{ flex: 1, maxWidth: '48%' }}
                >
                  {statsConcealed
                    ? <StatCard label="Miles" icon="🚗" value={'•••'} hideable={false} />
                    : <StatCard label="Miles" icon="🚗" value={miles.toFixed(1)} numericValue={miles} format={(n) => n.toFixed(1)} hideable={false} />}
                </Pressable>
              </View>
              )}

              {/* ── Analytics entry point (full-screen modal) ──────────────── */}
              {/* Pro gate runs BEFORE the sheet opens: presenting the fullScreen
                  paywall on top of the Analytics pageSheet and then unwinding the
                  stack leaves the dashboard ScrollView unresponsive on iOS. With
                  the gate here, a free user only ever sees ONE modal (the
                  paywall) and Analytics opens exclusively for entitled users. */}
              <View ref={registerWalkthroughTarget('analytics')} collapsable={false}>
              <PressScale
                onPress={async () => {
                  hTap();
                  // Re-entrancy guard: a rapid double-tap would run two
                  // concurrent requirePro() calls, and openFallback()'s single
                  // resolver slot can strand the first caller unresolved.
                  if (analyticsGateBusy.current) return;
                  analyticsGateBusy.current = true;
                  try {
                    if (await requirePro()) setShowAnalytics(true);
                  } finally {
                    analyticsGateBusy.current = false;
                  }
                }}
                scale={0.97}
                style={[
                  {
                    flexDirection: 'row', alignItems: 'center', gap: 14,
                    backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1.5, borderColor: PRIMARY,
                    paddingVertical: 16, paddingHorizontal: 16,
                  },
                  neonGlow(PRIMARY, 12, 0.3),
                ]}
              >
                <View style={{
                  width: 40, height: 40, borderRadius: 12,
                  backgroundColor: PRI_LITE, alignItems: 'center', justifyContent: 'center',
                }}>
                  <Ionicons name="stats-chart" size={22} color={PRIMARY_TXT} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: TEXT, fontSize: 16, fontWeight: '800' }}>View Analytics</Text>
                  <Text style={{ color: MUTED, fontSize: 12, marginTop: 2 }}>Spend, miles & top platforms</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={PRIMARY_TXT} />
              </PressScale>
              </View>

              {/* ── Getting Started checklist — new-user activation card. Seeds
                  from data already in view so long-time accounts self-retire. */}
              <GettingStartedCard
                seedSignals={{
                  revenue: entries.some(e => (e.type === 'ORDER' || e.type === 'BONUS') && Number(e.amount) > 0),
                  expense: entries.some(e => e.type === 'EXPENSE'),
                  goal: !!rollup?.goal?.target_profit,
                }}
              />

              {/* ── Goals Section (hidden in custom-range mode — goals are tied to fixed timeframes) ──── */}
{sandbox&&<WorkspaceTools change={change}/>}
{period !== 'custom' && (!sandbox||metrics?.includes('goals')) && (
              <View ref={registerWalkthroughTarget('goals')} collapsable={false}>
                <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 10 }}>
                  GOALS
                </Text>
                {/* Goal editing happens in the GoalEditorSheet focus-mode modal
                    (rendered at the screen root). Press & hold anywhere on the
                    card to edit (iOS Home-Screen style); the Edit link stays as
                    the tap/screen-reader path. delayLongPress keeps scroll
                    gestures from ever triggering it (RN cancels the press as
                    soon as the ScrollView claims the responder). */}
                {(
                  <Pressable
                    key={`goalcard-${themeName}`}
                    onLongPress={() => {
                      if (editingGoal) return; // one editor at a time
                      hTapMed();
                      setGoalInput(goalTarget ? goalTarget.toString() : '');
                      setEditingGoal(true);
                    }}
                    delayLongPress={450}
                    accessibilityActions={[{ name: 'activate', label: 'Edit Goal' }]}
                    onAccessibilityAction={(e) => {
                      if (e.nativeEvent.actionName === 'activate') {
                        setGoalInput(goalTarget ? goalTarget.toString() : '');
                        setEditingGoal(true);
                      }
                    }}
                    accessibilityHint="Press and hold to edit this goal"
                    android_ripple={{ color: 'rgba(255,255,255,0.06)' }}
                    style={({ pressed }) => ({
                      backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1,
                      borderColor: pressed ? PRIMARY + '66' : BORDER, padding: 16,
                      shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3,
                      transform: [{ scale: pressed ? 0.97 : 1 }],
                    })}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Text style={{ color: LABEL, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1 }}>
                            {periodLabel} Target
                          </Text>
                          {goalSaved && (
                            <Text style={{ color: GREEN, fontSize: 11, fontWeight: '800' }}>✓ Goal saved</Text>
                          )}
                        </View>
                        <Text style={{
                          color: isGoalLoss ? RED : TEXT,
                          fontSize: 22, fontWeight: '800', marginTop: 2,
                        }}>
                          {safeGoal > 0
                            ? (hidden
                                ? MASK
                                : (isGoalLoss
                                    ? `−$${Math.abs(profit).toFixed(2)} loss / $${safeGoal.toFixed(0)}`
                                    : `$${profit.toFixed(2)} / $${safeGoal.toFixed(0)}`))
                            : 'No goal set'}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        {safeGoal > 0 && (
                          <Text style={{
                            color: isGoalLoss ? RED : goalColor,
                            fontSize: 20, fontWeight: '900',
                          }}>
                            {isGoalLoss ? '0%' : `${Math.round(goalPct)}%`}
                          </Text>
                        )}
                        <Pressable
                          onPress={() => { setGoalInput(goalTarget ? goalTarget.toString() : ''); setEditingGoal(true); }}
                          // A hold that starts on this link should still open the
                          // editor — the child claims the responder, so mirror
                          // the card's long-press here (same delay + haptic).
                          onLongPress={() => {
                            if (editingGoal) return;
                            hTapMed();
                            setGoalInput(goalTarget ? goalTarget.toString() : '');
                            setEditingGoal(true);
                          }}
                          delayLongPress={450}
                          accessibilityRole="button"
                          accessibilityLabel={safeGoal > 0 ? 'Edit goal' : 'Set goal'}
                          style={{ marginTop: 4 }}
                        >
                          <Text style={{ color: PRIMARY_TXT, fontSize: 12, fontWeight: '600' }}>
                            {safeGoal > 0 ? 'Edit' : '+ Set Goal'}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                    {/* Progress bar */}
                    {safeGoal > 0 ? (
                      <GoalProgressBar
                        goalPct={goalPct}
                        isLoss={isGoalLoss}
                        color={goalColor}
                        fallbackTrack={DIVIDER}
                      />
                    ) : (
                      <View style={{ backgroundColor: DIVIDER, borderRadius: 6, height: 8 }} />
                    )}
                    {isGoalLoss && (
                      <Text style={{ color: RED, fontSize: 12, fontWeight: '700', textAlign: 'center', marginTop: 8 }}>
                        ⚠ In the red — expenses exceed earnings this {periodLabel.toLowerCase()}.
                      </Text>
                    )}
                    {!isGoalLoss && goalPct >= 100 && (
                      <Text style={{ color: GREEN, fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 8 }}>
                        🎉 Goal Reached!
                      </Text>
                    )}
                  </Pressable>
                )}
              </View>
              )}

              {/* ── Entries List ─────────────────────────────────────────────── */}
              {entries.length > 0 && (
                <View style={{
                  backgroundColor: SURFACE, borderRadius: 16, borderWidth: 1, borderColor: BORDER, overflow: 'hidden',
                  shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 4,
                }}>
                  {selectionMode ? (
                    // Selection-mode header: replaces the revenue/expense pills
                    // with Select-All + Delete-N + Cancel controls. Operates on
                    // the currently-displayed (filtered) entries, so search +
                    // bulk-delete compose cleanly.
                    <View style={{
                      flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                      paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: DIVIDER,
                      backgroundColor: PRI_LITE,
                    }}>
                      <Pressable
                        onPress={() => {
                          hTap();
                          const allShownIds = displayedEntries.map(e => e.id);
                          const allSelected = allShownIds.every(id => selectedIds.has(id));
                          setSelectedIds(allSelected ? new Set() : new Set(allShownIds));
                        }}
                        style={{ paddingHorizontal: 10, paddingVertical: 6 }}
                      >
                        <Text style={{ color: PRIMARY_TXT, fontSize: 13, fontWeight: '800' }}>
                          {displayedEntries.every(e => selectedIds.has(e.id)) ? 'Clear all' : 'Select all'}
                        </Text>
                      </Pressable>
                      <Text style={{ color: TEXT, fontSize: 13, fontWeight: '700' }}>
                        {selectedIds.size} selected
                      </Text>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <Pressable
                          onPress={() => { hTap(); exitSelectionMode(); }}
                          style={{ paddingHorizontal: 10, paddingVertical: 6 }}
                        >
                          <Text style={{ color: LABEL, fontSize: 13, fontWeight: '700' }}>Cancel</Text>
                        </Pressable>
                        <Pressable
                          disabled={exportingSel}
                          onPress={async () => {
                            if (!(await requirePro())) return;
                            // Export the selected entries; if nothing is
                            // explicitly selected, fall back to the entire
                            // currently-filtered/visible set.
                            const set = selectedIds.size > 0
                              ? filteredEntries.filter(e => selectedIds.has(e.id))
                              : filteredEntries;
                            if (set.length === 0) {
                              Alert.alert('Nothing to export', 'There are no entries in the current view.');
                              return;
                            }
                            try {
                              setExportingSel(true);
                              hTap();
                              const result = await exportEntriesCsv(set, 'earnings-ninja-selection');
                              if (result === 'unavailable') {
                                Alert.alert('Sharing unavailable', 'Could not open the share sheet on this device.');
                              } else if (result === 'shared') {
                                hNotifyOk();
                              }
                            } catch (e: any) {
                              Alert.alert('Export failed', e?.message || 'Could not export these entries.');
                            } finally {
                              setExportingSel(false);
                            }
                          }}
                          style={({ pressed }) => ({
                            backgroundColor: PRI_LITE, borderRadius: 8,
                            paddingHorizontal: 12, paddingVertical: 6,
                            opacity: pressed || exportingSel ? 0.85 : 1,
                          })}
                        >
                          {exportingSel ? (
                            <ActivityIndicator size="small" color={PRIMARY_TXT} />
                          ) : (
                            <Text style={{ color: PRIMARY_TXT, fontSize: 13, fontWeight: '800' }}>
                              Export{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
                            </Text>
                          )}
                        </Pressable>
                        <Pressable
                          disabled={selectedIds.size === 0 || bulkDeleteMutation.isPending}
                          onPress={() => {
                            hTapHeavy();
                            const ids = Array.from(selectedIds);
                            Alert.alert(
                              `Delete ${ids.length} entr${ids.length === 1 ? 'y' : 'ies'}?`,
                              'This cannot be undone.',
                              [
                                { text: 'Cancel', style: 'cancel' },
                                { text: 'Delete', style: 'destructive', onPress: () => bulkDeleteMutation.mutate(ids) },
                              ],
                            );
                          }}
                          style={({ pressed }) => ({
                            backgroundColor: selectedIds.size === 0 ? RED_LT : RED,
                            borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6,
                            opacity: pressed ? 0.85 : 1,
                          })}
                        >
                          {bulkDeleteMutation.isPending ? (
                            <ActivityIndicator size="small" color="#fff" />
                          ) : (
                            <Text style={{ color: selectedIds.size === 0 ? RED : '#fff', fontSize: 13, fontWeight: '800' }}>
                              Delete{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
                            </Text>
                          )}
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                  <View style={{
                    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                    paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: DIVIDER,
                  }}>
                    {/* Left group: Entries/Select label (truncates first) + the
                        Sort control, moved here for quick access right above the
                        transaction list. Right group keeps just the two totals
                        badges, so the row never overflows on narrow screens. */}
                    <View style={{ flexShrink: 1, minWidth: 0, marginRight: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Pressable
                        onPress={() => { hTap(); setSelectionMode(true); }}
                        hitSlop={6}
                        style={{ flexShrink: 1, minWidth: 0 }}
                      >
                        <Text
                          numberOfLines={1}
                          ellipsizeMode="tail"
                          style={{ color: LABEL, fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 }}
                        >
                          {isSearching ? `Results (${filteredEntries.length})` : `Entries (${entries.length})`}
                          <Text style={{ color: PRIMARY_TXT }}> · Select</Text>
                        </Text>
                      </Pressable>
                      {/* Sort pill — opens the same Dark-Neon sort sheet; highlights when not Newest. */}
                      <PressScale
                        hitSlop={6}
                        onPress={() => { hTap(); setShowSortMenu(true); }}
                        style={[
                          {
                            flexShrink: 0,
                            flexDirection: 'row', alignItems: 'center', gap: 4,
                            paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999,
                            backgroundColor: sortBy !== 'newest' ? PRIMARY : BG,
                            borderWidth: 1, borderColor: sortBy !== 'newest' ? PRIMARY : BORDER,
                          },
                          sortBy !== 'newest' ? neonGlow(PRIMARY, 6, 0.3) : undefined,
                        ].filter(Boolean) as ViewStyle[]}
                      >
                        <Ionicons name="swap-vertical" size={13} color={sortBy !== 'newest' ? ON_PRIMARY : MUTED} />
                        <Text style={{ color: sortBy !== 'newest' ? ON_PRIMARY : TEXT_MID, fontSize: 10, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                          {SORT_OPTIONS.find(o => o.key === sortBy)?.short ?? 'Newest'}
                        </Text>
                      </PressScale>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <View style={{ backgroundColor: GREEN_LT, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3 }}>
                        <Text style={{ color: GREEN, fontSize: 10, fontWeight: '700' }}>{hidden ? MASK : `+$${revenue.toFixed(2)}`}</Text>
                      </View>
                      <View style={{ backgroundColor: RED_LT, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3 }}>
                        <Text style={{ color: RED, fontSize: 10, fontWeight: '700' }}>{hidden ? MASK : `-$${Math.abs(expenses).toFixed(2)}`}</Text>
                      </View>
                    </View>
                  </View>
                  )}
                  {filteredEntries.length === 0 ? (
                    <View style={{ paddingVertical: 28, alignItems: 'center', gap: 8 }}>
                      <Text style={{ fontSize: 28 }}>🔍</Text>
                      <Text style={{ color: TEXT, fontSize: 14, fontWeight: '700' }}>
                        No matches for "{searchQuery.trim()}"
                      </Text>
                      <Text style={{ color: MUTED, fontSize: 12 }}>
                        Try a different search term.
                      </Text>
                    </View>
                  ) : (
                    displayedEntries.map((e, i) => (
                      <View
                        key={e.id}
                        // The walkthrough's "View & edit any entry" step spotlights
                        // the FIRST entry row (falls back to a centered card when
                        // the list is empty).
                        ref={i === 0 ? registerWalkthroughTarget('entryRow') : undefined}
                        collapsable={false}
                      >
                      <EntryRow
                        entry={e}
                        onDelete={(id) => {
                          Alert.alert('Delete Entry', 'Remove this entry?', [
                            { text: 'Cancel', style: 'cancel' },
                            { text: 'Delete', style: 'destructive', onPress: () => deleteMutation.mutate(id) },
                          ]);
                        }}
                        onEdit={(entry) => {
                          hTap();
                          // Pending offline entries use a negative synthetic
                          // id. They remain editable: saving patches their
                          // queued payload, which is uploaded on reconnect.
                          setEditingEntry(entry); setShowAdd(true);
                        }}
                        onLongPress={selectionMode ? undefined : (entry) => setDetailEntry(entry)}
                        selectionMode={selectionMode}
                        selected={selectedIds.has(e.id)}
                        onToggleSelect={toggleSelect}
                      />
                      </View>
                    ))
                  )}
                  {filteredEntries.length > 8 && (
                    <Pressable
                      onPress={() => {
                        // Reset the window on every toggle so expand starts at one
                        // page and collapse doesn't leave a stale large limit.
                        setRenderLimit(ENTRY_PAGE);
                        setShowAllEntries(s => !s);
                      }}
                      style={{ padding: 14, alignItems: 'center', borderTopWidth: 1, borderTopColor: DIVIDER }}
                    >
                      <Text style={{ color: PRIMARY_TXT, fontSize: 13, fontWeight: '700' }}>
                        {showAllEntries
                          ? '▲ Show less'
                          : `▼ Show all ${filteredEntries.length} ${isSearching ? 'results' : 'entries'}`}
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}

              {/* Empty state */}
              {entries.length === 0 && (
                <View style={{ alignItems: 'center', paddingVertical: 40 }}>
                  <Text style={{ fontSize: 40 }}>🚗</Text>
                  <Text style={{ color: MUTED, fontSize: 15, marginTop: 12, textAlign: 'center' }}>
                    No entries yet for this period.{'\n'}Tap + to get started!
                  </Text>
                </View>
              )}
            </>
          )}
        </View>
      </ScrollView>

      {/* Android: the status bar is translucent, so scrolled content (e.g. the
          "Goal Reached!" line) draws underneath the clock/wifi icons. Mask the
          inset strip with the app background so content never collides with
          the system icons. iOS is untouched. */}
      {Platform.OS === 'android' && insets.top > 0 && (
        <View
          pointerEvents="none"
          style={{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top, backgroundColor: BG, zIndex: 997 }}
        />
      )}

      {/* ── Scroll-to-Top FAB (neon glow, floats above the Add Entry bar) ──── */}
      <Animated.View
        pointerEvents={showScrollTop ? 'auto' : 'none'}
        style={[
          {
            position: 'absolute',
            // Left side: the entry rows' edit/delete icons live on the right,
            // so a right-side FAB sat on top of them and blocked taps.
            left: 20,
            bottom: insets.bottom + 100,
            zIndex: 998,
          },
          fabStyle,
        ]}
      >
        <Pressable
          key={`fab-${themeName}`}
          onPress={scrollToTop}
          accessibilityRole="button"
          accessibilityLabel="Scroll to top"
          android_ripple={{ color: 'rgba(0,0,0,0.15)', borderless: true }}
          style={({ pressed }) => ({
            width: 52,
            height: 52,
            borderRadius: 26,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: SURFACE,
            borderWidth: 1.5,
            borderColor: PRIMARY,
            shadowColor: PRIMARY,
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: 0.9,
            shadowRadius: 12,
            elevation: 10,
            transform: [{ scale: pressed ? 0.9 : 1 }],
          })}
        >
          <Ionicons name="arrow-up" size={26} color={PRIMARY_TXT} />
        </Pressable>
      </Animated.View>

      {/* ── Sticky "Add Entry" bar (heavy neon yellow halo) ─────────────────── */}
      <View
        ref={registerWalkthroughTarget('addEntry')}
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: PRIMARY,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          paddingTop: 22,
          paddingBottom: insets.bottom > 0 ? insets.bottom + 14 : 22,
          paddingHorizontal: 28,
          shadowColor: PRIMARY,
          shadowOffset: { width: 0, height: -6 },
          shadowOpacity: 0.4,
          shadowRadius: 16,
          elevation: 12,
          zIndex: 999,
        }}
      >
        <Pressable
          key={`addentry-${themeName}`}
onPress={() => { if(sandbox&&selected==='all')return Alert.alert('Choose an account', 'Tap the account name at the top before adding an entry.'); hTapMed(); setShowAdd(true); }}
          android_ripple={{ color: 'rgba(0,0,0,0.15)' }}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.85 : 1,
            transform: [{ scale: pressed ? 0.96 : 1 }],
          })}
        >
          <Text style={{ color: ON_PRIMARY, fontWeight: '900', fontSize: 22, letterSpacing: 0.3 }}>
            + Add Entry
          </Text>
        </Pressable>
      </View>

      {/* ── Modals ───────────────────────────────────────────────────────────── */}
      <AddEntryModal
        visible={showAdd}
        prefill={addPrefill}
        editing={editingEntry}
        defaultDate={calendarAddDate ?? addEntryDefaultDate}
        onClose={() => { setShowAdd(false); setAddPrefill(undefined); setEditingEntry(undefined); setCalendarAddDate(undefined); }}
      />
      <SettingsModal visible={showSettings} onClose={() => setShowSettings(false)} />
      {/* Focus-mode goal editor: transparent Modal freezes the dashboard behind
          it (no scroll, no taps, position preserved) until save/cancel. */}
      <GoalEditorSheet
        visible={editingGoal}
        title={`${periodLabel} Goal`}
        subtitle="Profit target for this period"
        initialValue={goalInput}
        placeholder={`${periodLabel} Goal ($)`}
        saving={upsertGoalMutation.isPending}
        onSave={(val) => upsertGoalMutation.mutate({ target: val })}
        onCancel={() => setEditingGoal(false)}
      />
      {/* Off-screen branded share card (captured on Share tap; never visible) */}
      <View style={{ position: 'absolute', left: -1000, top: 0 }} pointerEvents="none">
        <ShareCard
          ref={dashShareRef}
          data={{
            periodLabel,
            profit,
            revenue,
            expenses: Math.abs(expenses),
            orders: orderCount,
            miles,
          }}
        />
      </View>

      <AnalyticsModal visible={showAnalytics} onClose={() => setShowAnalytics(false)} initialPeriod={dashboardToAnalyticsPeriod(period)} />
      <ExpensesModal visible={showExpenses} onClose={() => setShowExpenses(false)} />
      {/* ── First-time interactive walkthrough (spotlight tour) ─────────────
          Auto-shows once per account after onboarding (every launch for demo);
          replayable from Settings → Help. Must render ABOVE the sticky Add
          Entry bar (zIndex 999) — the overlay uses zIndex 2000. */}
      <WalkthroughOverlay />
      {/* ── Sort Menu (Dark Neon bottom sheet) ────────────────────────────── */}
      <Modal visible={showSortMenu} transparent animationType="fade" onRequestClose={() => setShowSortMenu(false)}>
        <Pressable
          onPress={() => setShowSortMenu(false)}
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' }}
        >
          <Pressable
            onPress={(e) => e.stopPropagation?.()}
            style={{
              backgroundColor: SURFACE,
              borderTopLeftRadius: 24, borderTopRightRadius: 24,
              borderTopWidth: 1, borderColor: BORDER,
              paddingTop: 10,
              paddingBottom: insets.bottom > 0 ? insets.bottom + 12 : 20,
              paddingHorizontal: 16,
            }}
          >
            <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: BORDER, marginBottom: 14 }} />
            <Text style={{ color: TEXT, fontSize: 18, fontWeight: '800', marginBottom: 2, marginLeft: 4 }}>Sort transactions</Text>
            {SORT_OPTIONS.map(opt => {
              const active = sortBy === opt.key;
              return (
                <PressScale
                  key={opt.key}
                  onPress={() => { hTap(); setSortBy(opt.key); setShowSortMenu(false); }}
                  scale={0.97}
                  style={[
                    {
                      flexDirection: 'row', alignItems: 'center', gap: 14,
                      paddingVertical: 14, paddingHorizontal: 14, marginTop: 8,
                      borderRadius: 14, borderWidth: 1,
                      backgroundColor: active ? PRI_LITE : BG,
                      borderColor: active ? PRIMARY : BORDER,
                    },
                    active ? neonGlow(PRIMARY, 5, 0.18) : undefined,
                  ].filter(Boolean) as ViewStyle[]}
                >
                  <Ionicons name={opt.icon} size={20} color={active ? PRIMARY : MUTED} />
                  <Text style={{ flex: 1, color: active ? TEXT : TEXT_MID, fontSize: 15, fontWeight: active ? '800' : '600' }}>
                    {opt.label}
                  </Text>
                  {active && <Ionicons name="checkmark-circle" size={22} color={PRIMARY_TXT} />}
                </PressScale>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>
      <CalendarModal
        visible={showCalendar}
        onClose={() => setShowCalendar(false)}
        onAddEntry={(ymd) => {
          // Empty-day CTA: open Add Entry prefilled to that EST day (noon EST
          // = 16:00 UTC, safely inside the day for any US timezone).
          const [y, m, d] = ymd.split('-').map(Number);
          setCalendarAddDate(new Date(Date.UTC(y, m - 1, d, 16, 0, 0)));
          setShowAdd(true);
        }}
        onApplyRange={(from, to) => {
          setCustomRange({ from, to });
          setPeriod('custom');
          setNavOffset(0);
        }}
        onDeleteEntries={async (ids) => {
          // Calendar's bulk-erase path. Reuses the per-id delete endpoint
          // (no batch route on backend) via Promise.allSettled. We optimistically
          // strip the rows from the rollup/entries caches first so the dashboard
          // KPIs + goal bar reset instantly, then reconcile with the server. On
          // any failure we roll the optimistic patch back and THROW so the
          // calendar keeps the selection visible for retry and shows error
          // haptic + alert instead of success (the reconcile refetch still runs).
          const ctx = await optimisticRemove(ids);
          const results = await Promise.allSettled(ids.map(id => api.deleteEntry(id)));
          const failed = results.filter(r => r.status === 'rejected').length;
          if (failed > 0) rollbackRemove(ctx);
          reconcileAfterDelete();
          if (failed > 0) {
            throw new Error(`Deleted ${ids.length - failed} of ${ids.length}. ${failed} could not be deleted.`);
          }
        }}
      />
      <TransactionDetailModal
        visible={!!detailEntry}
        entry={detailEntry}
        onClose={() => setDetailEntry(null)}
        onEdit={(entry) => {
          setDetailEntry(null);
          hTap();
          // Same as the list pencil: queued offline creates are editable.
          setEditingEntry(entry);
          setShowAdd(true);
        }}
        onDelete={(id) => {
          setDetailEntry(null);
          deleteMutation.mutate(id);
        }}
      />
    </View>
  );
}
