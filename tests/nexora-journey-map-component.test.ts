/**
 * V6-QA-01: the real JourneyMap component (components/nexora/JourneyMap.tsx), driven through
 * its props and the native WebView's callbacks, under the small hooks runtime in
 * tests/support/mini-react.ts. tests/nexora-map-retry.test.ts and nexora-map-bridge.test.ts
 * replay the same lifecycle over the pure helpers; this runs the component's own state,
 * effects, timers, keys and handlers, so a wiring mistake in JourneyMap itself fails here.
 *
 * Not covered here (still needs the device plan): the native WebView, the real map pages
 * (tests/map3d-runtime.test.ts and map-lifecycle-runtime.test.ts run those in Chromium) and
 * React Native's own renderer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findAll, mount, textOf, type Element } from "./support/mini-react";
import JourneyMap, { type MapData } from "../components/nexora/JourneyMap";
import type { OfflineMapPack } from "../hooks/use-offline-regions";
import type { Coord } from "../shared/nexora/domain";

vi.mock("react", async () => await import("./support/mini-react"));
vi.mock("react/jsx-runtime", async () => await import("./support/mini-react"));
vi.mock("react/jsx-dev-runtime", async () => await import("./support/mini-react"));
vi.mock("react-native", () => ({
  Platform: { OS: "android", select: (o: Record<string, unknown>) => o.android ?? o.default },
  StyleSheet: { create: <T,>(s: T) => s },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  ActivityIndicator: "ActivityIndicator",
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-webview", () => ({ WebView: "WebView" }));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1.5.1", extra: { commit: "9fe36ca" } } },
}));
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => "https://api.test" }));
// The app's "@/" alias (Metro / tsconfig paths) is not set up for vitest, and adding it globally
// would merge modules other suites mock by path. These load the real modules.
vi.mock("@/lib/nexora-api", () => vi.importActual("../lib/nexora-api"));
vi.mock("@/lib/nexora-api-core", () => vi.importActual("../lib/nexora-api-core"));
vi.mock("@/shared/nexora/map-view", () => vi.importActual("../shared/nexora/map-view"));
vi.mock("@/shared/nexora/app-identity", () => vi.importActual("../shared/nexora/app-identity"));
vi.mock("@/shared/nexora/map-bridge", () => vi.importActual("../shared/nexora/map-bridge"));

type Props = Parameters<typeof JourneyMap>[0];
type Handle = { id: number; key: string | null; injected: string[]; reloads: number };

/** One fake native WebView per key, as React Native gives a keyed view a new instance. */
function harness(initial: Partial<Props> = {}) {
  const handles = new Map<string | null, Handle>();
  let next = 0;
  const pins: Coord[] = [];
  const sent: number[] = [];
  const data: MapData = {
    controlTop: 0,
    dark: false,
    reducedMotion: false,
    places: [],
  };
  const props: Props = {
    data,
    onPin: (c) => pins.push(c),
    onPlace: () => {},
    onNetwork: () => {},
    onCommandSent: (id) => sent.push(id),
    ...initial,
  };
  const root = mount(JourneyMap, props, {
    attachRefs: (tree) => {
      for (const e of findAll(tree, (x) => x.type === "WebView")) {
        let h = handles.get(e.key);
        if (!h) {
          const handle: Handle = { id: ++next, key: e.key, injected: [], reloads: 0 };
          h = handle;
          handles.set(e.key, handle);
        }
        const ref = e.props.ref as { current: unknown };
        const handle = h;
        ref.current = {
          injectJavaScript: (js: string) => handle.injected.push(js),
          reload: () => handle.reloads++,
        };
      }
    },
  });
  const webview = (): Element => {
    const views = findAll(root.output, (x) => x.type === "WebView");
    expect(views).toHaveLength(1);
    return views[0];
  };
  const post = (view: Element, message: unknown) =>
    root.act(() =>
      (view.props.onMessage as (e: unknown) => void)({
        nativeEvent: { data: JSON.stringify(message) },
      }),
    );
  const retry = () => {
    const [button] = findAll(
      root.output,
      (x) => x.type === "Pressable" && x.props.accessibilityLabel === "Retry map",
    );
    expect(button, "Retry button is shown").toBeTruthy();
    root.act(() => (button.props.onPress as () => void)());
  };
  const set = (next: Partial<Props>) => root.update({ ...root.props, ...next });
  const updates = (view: Element) =>
    handles.get(view.key)!.injected.filter((js) => js.startsWith("window.nexoraUpdate("));
  const zoomsIn = (view: Element) => updates(view).filter((js) => js.includes('"command":"zoomIn"'));
  return { root, webview, post, retry, set, updates, zoomsIn, handles, pins, sent, data };
}

function pack(regionId = "london"): OfflineMapPack {
  return { regionId, html: `<html>${regionId}</html>`, read: () => "AAAA" };
}

beforeEach(() => {
  vi.useFakeTimers();
  // api.warmUp() runs while a page loads; the health check answers at once.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("JourneyMap: preferred offline map, same pack, Retry (POSTV6-MAP-01)", () => {
  it("a failed load shows Retry; Retry remounts the same pack's page and restarts the bounded timer", () => {
    const london = pack();
    const m = harness({ offlinePack: london, preferOffline: true });
    const first = m.webview();
    expect(first.props.source).toEqual({ html: london.html, baseUrl: "about:blank" });

    vi.advanceTimersByTime(10_000);
    m.root.flush();
    expect(textOf(m.root.output)).toContain("Offline map pack could not be opened");

    m.retry();
    const second = m.webview();
    expect(second.key).not.toBe(first.key);
    // Same pack object, so the same shell, but a new native view.
    expect(second.props.source).toEqual({ html: london.html, baseUrl: "about:blank" });
    expect(m.handles.get(second.key)!.id).not.toBe(m.handles.get(first.key)!.id);
    expect(textOf(m.root.output)).not.toContain("could not be opened");

    // The new page gets its own 10 s limit: not failed at 9.9 s, failed at 10 s.
    vi.advanceTimersByTime(9_900);
    m.root.flush();
    expect(textOf(m.root.output)).not.toContain("could not be opened");
    vi.advanceTimersByTime(100);
    m.root.flush();
    expect(textOf(m.root.output)).toContain("could not be opened");
  });

  it("drops the old page's late ready and pin after Retry; the new page's ready is accepted", () => {
    const m = harness({ offlinePack: pack(), preferOffline: true });
    const first = m.webview();
    vi.advanceTimersByTime(10_000);
    m.root.flush();
    m.retry();
    const second = m.webview();

    // Late messages from the replaced view (its onMessage still names its own page).
    m.post(first, { type: "ready" });
    m.post(first, { type: "pin", coordinate: [-0.1, 51.5] });
    expect(m.pins).toEqual([]);
    expect(m.updates(second)).toHaveLength(0);
    // Still loading: the stale ready did not cancel the new page's timer.
    vi.advanceTimersByTime(10_000);
    m.root.flush();
    expect(textOf(m.root.output)).toContain("could not be opened");

    m.retry();
    const third = m.webview();
    m.post(third, { type: "ready" });
    expect(m.updates(third)).toHaveLength(1);
    m.post(third, { type: "pin", coordinate: [-0.1, 51.5] });
    expect(m.pins).toEqual([[-0.1, 51.5]]);
    // Ready cleared the failure timer for good.
    vi.advanceTimersByTime(60_000);
    m.root.flush();
    expect(textOf(m.root.output)).not.toContain("could not be opened");
  });

  it("re-renders with the same pack object keep the same page; a new pack object is a new page", () => {
    const london = pack();
    const m = harness({ offlinePack: london, preferOffline: true });
    const first = m.webview();
    m.set({ data: { ...m.data, dark: true } });
    expect(m.webview().key).toBe(first.key);
    m.set({ offlinePack: pack() });
    expect(m.webview().key).not.toBe(first.key);
  });

  it("a pack read goes to the page that asked, from the current pack", () => {
    const m = harness({ offlinePack: pack(), preferOffline: true });
    const view = m.webview();
    m.post(view, { type: "ready" });
    m.post(view, { type: "bytes", id: 3, offset: 0, length: 4 });
    expect(m.handles.get(view.key)!.injected.at(-1)).toBe('window.nexoraBytes(3,"AAAA");true;');
  });
});

describe("JourneyMap: one-time commands across pages (V6-MAP-02)", () => {
  it("sends a tap once, acknowledges it, and never replays it after Retry even if the host keeps it", () => {
    const m = harness({ offlinePack: pack(), preferOffline: true });
    const first = m.webview();
    m.post(first, { type: "ready" });
    m.set({ data: { ...m.data, command: { id: 1, action: "zoomIn" } } });
    expect(m.zoomsIn(first)).toHaveLength(1);
    expect(m.sent).toEqual([1]);

    // GPS and theme updates with the command still in data: no second zoom.
    m.set({ data: { ...m.root.props.data, gps: [-0.12, 51.5] } });
    m.set({ data: { ...m.root.props.data, dark: true } });
    expect(m.zoomsIn(first)).toHaveLength(1);

    // The page errors and the person taps Retry: the new page never receives the old command.
    m.root.act(() => (first.props.onError as () => void)());
    expect(textOf(m.root.output)).toContain("could not be opened");
    m.retry();
    const next = m.webview();
    expect(next.key).not.toBe(first.key);
    m.post(next, { type: "ready" });
    expect(m.updates(next)).toHaveLength(1);
    expect(m.zoomsIn(next)).toHaveLength(0);
    expect(m.sent).toEqual([1]);

    // A fresh tap (new id) zooms once on the new page.
    m.set({ data: { ...m.root.props.data, command: { id: 2, action: "zoomIn" } } });
    expect(m.zoomsIn(next)).toHaveLength(1);
    expect(m.sent).toEqual([1, 2]);
  });

  it("a tap before the page is ready is sent once, when it is", () => {
    const m = harness({ data: { controlTop: 0, dark: false, reducedMotion: false, places: [], command: { id: 5, action: "zoomIn" } } });
    const view = m.webview();
    expect(m.updates(view)).toHaveLength(0);
    m.post(view, { type: "ready" });
    expect(m.zoomsIn(view)).toHaveLength(1);
    m.post(view, { type: "ready" });
    expect(m.zoomsIn(view)).toHaveLength(1);
    expect(m.sent).toEqual([5]);
  });

  it("a remounted JourneyMap starts a new bridge: only a cleared command keeps it from replaying", () => {
    // Why the hook must clear the acknowledged command (tested through useNexora in
    // nexora-use-nexora-seams.test.ts): a new JourneyMap has no memory of what was sent.
    const command = { id: 9, action: "zoomIn" as const };
    const a = harness({ data: { controlTop: 0, dark: false, reducedMotion: false, places: [], command } });
    a.post(a.webview(), { type: "ready" });
    expect(a.sent).toEqual([9]);
    a.root.unmount();

    const kept = harness({ data: { controlTop: 0, dark: false, reducedMotion: false, places: [], command } });
    kept.post(kept.webview(), { type: "ready" });
    expect(kept.zoomsIn(kept.webview())).toHaveLength(1);

    const cleared = harness({ data: { controlTop: 0, dark: false, reducedMotion: false, places: [], command: null } });
    cleared.post(cleared.webview(), { type: "ready" });
    expect(cleared.zoomsIn(cleared.webview())).toHaveLength(0);
  });
});
