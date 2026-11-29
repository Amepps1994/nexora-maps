import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Constants from "expo-constants";
import { WebView, type WebViewProps } from "react-native-webview";
import { getApiBaseUrl } from "@/constants/oauth";
import {
  api,
  isAllowedMapNavigation,
  mapLoadTimers,
  useServerState,
} from "@/lib/nexora-api";
import type { Coord, Place } from "@/shared/nexora/domain";
import type { OfflineMapPack } from "@/hooks/use-offline-regions";
import {
  mapPageUrl,
  resolveMapView,
  type MapView,
  type VectorUnavailable,
} from "@/shared/nexora/map-view";
import { appIdentity } from "@/shared/nexora/app-identity";
import {
  createMapBridge,
  mapPageKey,
  packInstanceId,
  type MapCommand,
} from "@/shared/nexora/map-bridge";

/** V5-UX-02 / GEO-003: names this release and a contact page on every map and tile request. */
const MAP_USER_AGENT = appIdentity(Constants.expoConfig).userAgent;

// react-native-webview 14.0.1 (Expo SDK 58) declares `class WebView<P = undefined>` with
// props `WebViewProps & P`, which collapses to `never`. Re-type it with plain props.
type WebViewHandle = WebView<object>;
const MapWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebViewHandle> }
>;

export type MapData = {
  controlTop: number;
  dark: boolean;
  reducedMotion: boolean;
  places: Place[];
  destination?: Coord;
  /** Intermediate stops, in order. */
  stops?: Coord[];
  route?: Coord[];
  synthetic?: boolean;
  position?: Coord;
  gps?: Coord;
  center?: Coord;
  zoom?: number;
  /**
   * V6-MAP-02: a one-time map command (a zoom tap). JourneyMap sends it to the current page once,
   * then calls `onCommandSent` so the owner clears it; it is never resent to a later page.
   */
  command?: MapCommand | null;
  /** MAP-3D: guidance is running, so the 3D camera follows the position. */
  follow?: boolean;
  /** Direction of travel in degrees from north; the 3D camera turns with it. */
  heading?: number;
  /** Changes each time the person taps Recenter: the 3D camera follows again (V4-MAP-02). */
  recenter?: number;
  /** TfL disruptions to draw. Title is plain text; the map renders it as text, not HTML. */
  traffic?: {
    id: string;
    point: Coord;
    lines: Coord[][];
    closure: boolean;
    planned: boolean;
    title: string;
  }[];
};
export default function JourneyMap({
  data,
  onPin,
  onPlace,
  onNetwork,
  offlinePack,
  preferOffline,
  view = "2d",
  onViewNotice,
  onCommandSent,
}: {
  data: MapData;
  onPin: (c: Coord) => void;
  onPlace: (id: string) => void;
  onNetwork: (online: boolean) => void;
  /** Installed offline region (native only). Used when preferred or when the online map fails. */
  offlinePack?: OfflineMapPack | null;
  preferOffline?: boolean;
  /** MAP-3D: the view the person chose. The offline pack and devices without WebGL get a flat map. */
  view?: MapView;
  /** Says why a chosen 3D view is showing as 2D. */
  onViewNotice?: (message: string) => void;
  /** V6-MAP-02: the command with this id reached a page; the owner should clear it. */
  onCommandSent?: (id: number) => void;
}) {
  const web = useRef<HTMLIFrameElement>(null);
  const native = useRef<WebViewHandle>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Still loading after 8 s: the free server is probably waking up (BUG-001). */
  const [waiting, setWaiting] = useState(false);
  const serverState = useServerState();
  const [attempt, setAttempt] = useState(0);
  const [fellBack, setFellBack] = useState(false);
  // The MapLibre page could not run here: use the Leaflet raster page instead.
  const [vectorUnavailable, setVectorUnavailable] =
    useState<VectorUnavailable | null>(null);
  // Choosing a view again after a fallback tries MapLibre again.
  const [seenView, setSeenView] = useState(view);
  if (seenView !== view) {
    setSeenView(view);
    setVectorUnavailable(null);
  }
  const pack = Platform.OS !== "web" ? offlinePack : null;
  const useOffline = Boolean(pack && (preferOffline || fellBack));
  const resolved = resolveMapView({
    requested: view,
    offline: useOffline,
    vectorUnavailable,
  });
  const vector = resolved.engine === "vector";
  const url = mapPageUrl(getApiBaseUrl(), resolved, attempt);
  // V5-MAP-01 residual: a re-downloaded region is a new pack object with a new shell, so it is
  // a new page too (same regionId), not an update of the old one. POSTV6-MAP-01: Retry is a new
  // page for the offline pack as well, so the same pack's shell really reloads.
  const mode = mapPageKey({
    offline: useOffline,
    regionId: pack?.regionId,
    packId: pack ? packInstanceId(pack) : 0,
    view: resolved.view,
    engine: resolved.engine,
    attempt,
  });
  // A new map source starts fresh (adjusting state during render, not in an effect).
  const [seenMode, setSeenMode] = useState(mode);
  if (seenMode !== mode) {
    setSeenMode(mode);
    setReady(false);
    setFailed(false);
    setWaiting(false);
  }
  // The MapLibre page could not load: show the Leaflet page before anything else.
  if (failed && vector) setVectorUnavailable("load");
  // The online map could not load: switch to the installed offline region instead.
  else if (failed && pack && !useOffline && !fellBack) setFellBack(true);
  const noticeRef = useRef(onViewNotice);
  useEffect(() => {
    noticeRef.current = onViewNotice;
  }, [onViewNotice]);
  useEffect(() => {
    if (resolved.reason) noticeRef.current?.(resolved.reason);
  }, [resolved.reason]);
  // Without an offline pack, wait up to 60 s for a sleeping server instead of giving
  // up at 10 s; with one, keep falling back to it after 10 s as before.
  const timers = mapLoadTimers({
    offlinePack: Boolean(pack),
    usingOffline: useOffline,
  });
  useEffect(() => {
    if (ready) return;
    if (!useOffline) api.warmUp().catch(() => {});
    const waking =
      timers.wakingAfterMs === null
        ? null
        : setTimeout(() => setWaiting(true), timers.wakingAfterMs);
    const timeout = setTimeout(() => setFailed(true), timers.failAfterMs);
    return () => {
      if (waking) clearTimeout(waking);
      clearTimeout(timeout);
    };
  }, [ready, mode, useOffline, timers.wakingAfterMs, timers.failAfterMs]);
  // The 60 s warm-up gave up: no point waiting for the map page either.
  if (serverState === "unreachable" && !ready && !failed && !useOffline)
    setFailed(true);
  // An early load error (e.g. Render's 502 page while booting) is retried, not shown,
  // until the wait above runs out.
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function clearReload() {
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
    reloadTimer.current = null;
  }
  // V4-MAP-05: a reload scheduled for one map page never fires on the next one.
  useEffect(
    () => () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = null;
    },
    [mode],
  );
  function loadError() {
    // With a pack installed, fail now so the existing fallback switches to it.
    if (useOffline || pack || Platform.OS === "web") return setFailed(true);
    if (reloadTimer.current) return;
    reloadTimer.current = setTimeout(() => {
      reloadTimer.current = null;
      native.current?.reload();
    }, 3000);
  }
  const packRef = useRef(pack);
  useEffect(() => {
    packRef.current = pack;
  }, [pack]);
  const origin = (() => {
    try {
      return new URL(url).origin;
    } catch {
      return "";
    }
  })();
  const latest = useRef({ onPin, onPlace, onNetwork });
  useEffect(() => {
    latest.current = { onPin, onPlace, onNetwork };
  }, [onPin, onPlace, onNetwork]);
  // V5-MAP-01 residual / V6-MAP-02: page identity and sent commands, for this map's whole life.
  // The layout effect makes the new page current in the same commit that shows it, before any
  // task can deliver a late message from the old one; those are then dropped.
  const [bridge] = useState(createMapBridge);
  useLayoutEffect(() => {
    bridge.setPage(mode);
  }, [bridge, mode]);
  function handle(raw: unknown, pageMode: string) {
    const message = bridge.accept(raw, pageMode);
    if (!message) return;
    if (message.type === "ready") {
      clearReload();
      setReady(true);
      setFailed(false);
      setWaiting(false);
    }
    if (message.type === "no3d") setVectorUnavailable(message.reason);
    // Pins are finite, in-range [lng, lat] pairs (parseMapMessage).
    if (message.type === "pin") latest.current.onPin(message.coordinate);
    if (message.type === "place") latest.current.onPlace(message.id);
    if (message.type === "network") latest.current.onNetwork(message.online);
    if (message.type === "bytes") {
      let reply: string;
      try {
        const b64 = packRef.current?.read(message.offset, message.length);
        reply =
          b64 == null
            ? `window.nexoraBytes(${message.id},null,"Offline pack closed");true;`
            : `window.nexoraBytes(${message.id},${JSON.stringify(b64)});true;`;
      } catch {
        reply = `window.nexoraBytes(${message.id},null,"Offline pack unreadable");true;`;
      }
      native.current?.injectJavaScript(reply);
    }
  }
  // The window listener calls the newest handle() without re-subscribing on every render.
  const handleRef = useRef(handle);
  useEffect(() => {
    handleRef.current = handle;
  });
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const receive = (event: MessageEvent) => {
      if (
        event.source !== web.current?.contentWindow ||
        event.origin !== origin ||
        !event.data?.nexora
      )
        return;
      // The iframe is keyed by mode, so its contentWindow belongs to the current page.
      handleRef.current(event.data, bridge.currentPage);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [origin, bridge]);
  // V6-MAP-02: the bridge sends each command once across page changes, so Retry, a 2D/3D
  // switch or the offline fallback never replays a command already sent.
  const commandSentRef = useRef(onCommandSent);
  useEffect(() => {
    commandSentRef.current = onCommandSent;
  }, [onCommandSent]);
  useEffect(() => {
    if (!ready) return;
    const { payload, sent } = bridge.update(data);
    if (Platform.OS === "web")
      web.current?.contentWindow?.postMessage(
        { nexoraMap: true, data: payload },
        origin,
      );
    else
      native.current?.injectJavaScript(
        `window.nexoraUpdate(${JSON.stringify(payload)});true;`,
      );
    if (sent !== null) commandSentRef.current?.(sent);
  }, [data, ready, origin, bridge]);
  const frame =
    Platform.OS === "web" ? (
      React.createElement("iframe", {
        // V5-MAP-01: a new frame per map page, as the native WebView gets. Reusing one
        // iframe keeps its contentWindow across src changes, so a late "ready" or "no3d"
        // from the old page would pass the source check below and act on the new page.
        key: mode,
        ref: web,
        src: url,
        title:
          "Interactive London planning map. Tap to drop a destination pin.",
        style: { border: 0, width: "100%", height: "100%" },
        onError: () => setFailed(true),
      })
    ) : (
      <MapWebView
        key={mode}
        ref={native}
        source={
          useOffline && pack
            ? { html: pack.html, baseUrl: "about:blank" }
            : { uri: url }
        }
        userAgent={MAP_USER_AGENT}
        javaScriptEnabled
        onMessage={(e) => {
          try {
            // This WebView is keyed by mode, so `mode` here is the page that sent it.
            handleRef.current(JSON.parse(e.nativeEvent.data), mode);
          } catch {
            /* ignore invalid bridge payload */
          }
        }}
        onError={loadError}
        onHttpError={(e) => {
          if (e.nativeEvent.statusCode >= 500) loadError();
        }}
        // Only the API origin and the in-memory offline page (SEC-009).
        originWhitelist={[origin || "https://*", "about:*"]}
        onShouldStartLoadWithRequest={(req) =>
          isAllowedMapNavigation(req.url, url, useOffline)
        }
        style={styles.map}
      />
    );
  return (
    <View style={styles.map}>
      {frame}
      {waiting && !ready && !failed && (
        <View
          style={styles.waking}
          accessibilityRole="progressbar"
          accessibilityLiveRegion="polite"
          accessibilityLabel={
            serverState === "ready"
              ? "Loading the map"
              : "Waking the map server"
          }
        >
          <ActivityIndicator color="#087F73" />
          <Text style={styles.wakingText}>
            {serverState === "ready"
              ? "Loading the map…"
              : "Waking the map server… This can take up to a minute."}
          </Text>
        </View>
      )}
      {failed && (
        <View style={styles.error}>
          <Text style={styles.errorText}>
            {useOffline
              ? "Offline map pack could not be opened. Re-download it in Settings."
              : "Map unavailable. Check your connection, or download the London offline map in Settings."}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry map"
            onPress={() => {
              setReady(false);
              setFailed(false);
              setWaiting(false);
              setFellBack(false);
              setVectorUnavailable(null);
              // A failed warm-up is tried again with the map.
              if (api.getState() === "unreachable")
                api.warmUp().catch(() => {});
              setAttempt((a) => a + 1);
            }}
            style={{
              minHeight: 48,
              backgroundColor: "#087F73",
              borderRadius: 12,
              marginTop: 12,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: "#fff", fontWeight: "700" }}>Retry map</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  map: { flex: 1, backgroundColor: "#E8EEE9" },
  error: {
    position: "absolute",
    top: "42%",
    left: 30,
    right: 30,
    padding: 20,
    backgroundColor: "#fff",
    borderRadius: 20,
  },
  errorText: { color: "#0B1220", fontSize: 16 },
  waking: {
    position: "absolute",
    top: "42%",
    left: 30,
    right: 30,
    padding: 20,
    backgroundColor: "#fff",
    borderRadius: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  wakingText: { color: "#0B1220", fontSize: 16, flex: 1 },
});
