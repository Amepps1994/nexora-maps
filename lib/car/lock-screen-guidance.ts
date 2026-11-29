/**
 * Lock-screen / notification-shade guidance card.
 *
 * While guidance runs and the app is not in the foreground, one silent, ongoing
 * notification shows the next manoeuvre, distance and ETA. It is replaced in place (same
 * identifier) and removed when guidance ends or the app returns to the foreground.
 *
 * Limits (stated in Settings and docs/CAR_DISPLAYS.md):
 *  - No background location yet, so with the phone locked the card shows the last update
 *    the app made; it keeps updating only while the app is running (e.g. with Android Auto
 *    connected, which keeps the app alive as a foreground service).
 *  - Unverified for road use until tested in a real car.
 *  - Live GPS guidance only runs while the app is open, so a backgrounded live card says
 *    "Guidance paused. Open NEXORA to continue." instead of a turn that may be stale (UX-010).
 *
 * Permission (UX-010): the notification permission is requested only by
 * `requestGuidanceNotifications()`, which the app calls from onboarding's location step
 * and the live GPS acknowledgement, before guidance starts. Guidance updates never ask,
 * so no system dialog appears over an active guidance screen.
 */
import { AppState, Platform, type AppStateStatus } from "react-native";
import * as Notifications from "expo-notifications";
import {
  lockScreenContent,
  type CarGuidanceSnapshot,
} from "@/shared/nexora/car-guidance";
import { subscribeCarGuidance } from "./guidance-bus";
import { createLockCardController } from "./lock-screen-card";
import {
  backgroundCardContent,
  mayAskNotifications,
  type NotificationAskPoint,
} from "@/components/nexora/screen-logic";

export const GUIDANCE_CHANNEL_ID = "nexora-guidance";
const NOTIFICATION_ID = "nexora-guidance-card";

let started = false;
let permission: "unknown" | "granted" | "denied" = "unknown";

async function ensureChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(GUIDANCE_CHANNEL_ID, {
    name: "Navigation guidance",
    description: "Next turn and arrival time while NEXORA guidance runs",
    // TypeScript checks these members (pnpm check); eslint-plugin-import cannot follow
    // expo-notifications' `export *` re-exports, so it reports them as missing.
    // eslint-disable-next-line import/namespace -- false positive, see above
    importance: Notifications.AndroidImportance.LOW,
    // eslint-disable-next-line import/namespace -- false positive, see above
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    sound: null,
    vibrationPattern: null,
    enableVibrate: false,
    showBadge: false,
  });
}

/**
 * Whether the card may be shown. With `ask` false (guidance updates) this only reads the
 * current permission and never opens a system dialog.
 */
async function ensurePermission(ask: boolean): Promise<boolean> {
  if (permission === "granted") return true;
  if (permission === "denied" && !ask) return false;
  try {
    const current = await Notifications.getPermissionsAsync();
    let granted = current.granted;
    if (!granted && ask && current.canAskAgain) {
      granted = (await Notifications.requestPermissionsAsync()).granted;
    }
    if (granted) {
      permission = "granted";
      await ensureChannel();
    } else if (ask || !current.canAskAgain) {
      permission = "denied";
    }
  } catch {
    if (ask) permission = "denied";
  }
  return permission === "granted";
}

/**
 * Ask for the guidance-card notification permission. Call only from a screen shown before
 * guidance starts; returns false (without asking) on web or while guidance is active.
 */
export async function requestGuidanceNotifications(
  point: NotificationAskPoint,
  guidanceActive = false,
): Promise<boolean> {
  if (Platform.OS === "web") return false;
  if (!mayAskNotifications(point, guidanceActive))
    return ensurePermission(false);
  return ensurePermission(true);
}

/**
 * V6-NOTIF-01: show/dismiss go through one serial controller with a generation check after
 * every await (lib/car/lock-screen-card.ts), so ending guidance while the permission read or
 * the schedule call is still pending can no longer leave a stale card behind.
 */
const card = createLockCardController({
  mayShow: () => ensurePermission(false),
  schedule: async ({ title, body }) => {
    await Notifications.scheduleNotificationAsync({
      identifier: NOTIFICATION_ID,
      content: {
        title,
        body,
        sticky: true,
        autoDismiss: false,
        sound: false,
        priority: Notifications.AndroidNotificationPriority.LOW,
        data: { kind: "nexora-guidance" },
      },
      trigger:
        Platform.OS === "android" ? { channelId: GUIDANCE_CHANNEL_ID } : null,
    });
  },
  dismiss: async () => {
    await Notifications.dismissNotificationAsync(NOTIFICATION_ID);
  },
});

/** Resolves once the card matches the latest guidance state. For tests. */
export function lockScreenCardIdle(): Promise<void> {
  return card.idle();
}

/** Start mirroring guidance to the lock screen. Safe to call more than once. */
export function startLockScreenGuidance(): void {
  if (started || Platform.OS === "web") return;
  started = true;
  let latest: CarGuidanceSnapshot | null = null;
  let appState: AppStateStatus | string | null | undefined = AppState.currentState;

  const update = () => {
    const wanted = !!latest && (latest.active || latest.phase === "arrived");
    if (!wanted || appState === "active") {
      void card.want(null);
      return;
    }
    void card.want(backgroundCardContent(latest!, lockScreenContent(latest!)));
  };

  subscribeCarGuidance((s) => {
    // Never ask for permission here (UX-010): see requestGuidanceNotifications.
    latest = s;
    update();
  });
  AppState.addEventListener("change", (next) => {
    appState = next;
    update();
  });
}
