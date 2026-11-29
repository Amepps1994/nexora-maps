/**
 * V6-MAP-02 and the V5-MAP-01 residual: the app side of the map bridge (shared/nexora/map-bridge.ts),
 * which JourneyMap keeps for its whole life. These drive the same bridge object through the
 * native WebView lifecycle the app goes through: page A loads, then Retry / 2D-3D switch /
 * offline fallback / a re-downloaded offline shell replace it while A's messages are late.
 * The browser runtime for the pages themselves is in tests/map3d-runtime.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  clearSentCommand,
  createMapBridge,
  mapUpdatePayload,
  packInstanceId,
  parseMapMessage,
  validPinCoordinate,
  type MapCommand,
} from "../shared/nexora/map-bridge";

/** A stand-in for the hook (use-nexora: zoom / mapCommandSent) driving one JourneyMap. */
function host() {
  let seq = 0;
  let command: MapCommand | null = null;
  return {
    tap(action: MapCommand["action"]) {
      command = { id: ++seq, action };
    },
    sent(id: number) {
      command = clearSentCommand(command, id);
    },
    data(extra: Record<string, unknown> = {}) {
      return { dark: false, ...extra, command };
    },
    get command() {
      return command;
    },
  };
}

/** What one JourneyMap does on each update: post the bridge payload, ack a sent command. */
function post(bridge: ReturnType<typeof createMapBridge>, h: ReturnType<typeof host>, extra = {}) {
  const { payload, sent } = bridge.update(h.data(extra));
  if (sent !== null) h.sent(sent);
  return payload;
}
const zooms = (payloads: { command?: string }[]) => payloads.filter((p) => p.command).length;

describe("one-time map commands (V6-MAP-02)", () => {
  it("sends one tap once despite GPS, traffic, theme and places updates", () => {
    const bridge = createMapBridge();
    bridge.setPage("online-2d-vector-0");
    const h = host();
    h.tap("zoomIn");
    const sent = [
      post(bridge, h),
      post(bridge, h, { gps: [-0.1, 51.5] }),
      post(bridge, h, { traffic: [] }),
      post(bridge, h, { dark: true }),
      post(bridge, h, { places: [] }),
    ];
    expect(zooms(sent)).toBe(1);
    expect(sent[0]).toMatchObject({ command: "zoomIn", commandId: 1 });
    expect(h.command).toBeNull();
  });

  it("repeated identical taps each zoom", () => {
    const bridge = createMapBridge();
    const h = host();
    const sent = [];
    for (let i = 0; i < 3; i++) {
      h.tap("zoomIn");
      sent.push(post(bridge, h), post(bridge, h, { gps: [i, 0] }));
    }
    expect(sent.filter((p) => p.command === "zoomIn").map((p) => p.commandId)).toEqual([1, 2, 3]);
  });

  it("never replays after Retry, a 2D/3D switch or the offline fallback (new page, same bridge)", () => {
    const bridge = createMapBridge();
    const h = host();
    bridge.setPage("online-2d-vector-0");
    h.tap("zoomOut");
    expect(zooms([post(bridge, h)])).toBe(1);
    for (const page of ["online-2d-vector-1", "online-3d-vector-1", "online-2d-raster-1", "offline-london-1"]) {
      bridge.setPage(page);
      expect(zooms([post(bridge, h)]), page).toBe(0);
    }
  });

  it("never replays after JourneyMap remounts: the host cleared the acknowledged command", () => {
    const h = host();
    h.tap("zoomIn");
    expect(zooms([post(createMapBridge(), h)])).toBe(1);
    // A fresh bridge (remount) starts with nothing sent, so only the host clearing protects it.
    expect(zooms([post(createMapBridge(), h)])).toBe(0);
  });

  it("even if a host kept the command, a bridge never sends an id twice", () => {
    const bridge = createMapBridge();
    const kept: MapCommand = { id: 7, action: "zoomIn" };
    expect(bridge.update({ command: kept }).sent).toBe(7);
    expect(bridge.update({ command: kept }).payload).not.toHaveProperty("command");
    expect(bridge.update({ command: { id: 6, action: "zoomIn" } }).sent).toBeNull();
  });

  it("a tap that lands before the page is ready is sent once when it is", () => {
    const bridge = createMapBridge();
    const h = host();
    h.tap("zoomIn"); // JourneyMap posts nothing until ready
    bridge.setPage("online-2d-vector-0");
    expect(zooms([post(bridge, h), post(bridge, h)])).toBe(1);
  });

  it("a newer tap is not cleared by the ack of an older one", () => {
    const newer: MapCommand = { id: 2, action: "zoomOut" };
    expect(clearSentCommand(newer, 1)).toBe(newer);
    expect(clearSentCommand(newer, 2)).toBeNull();
    expect(clearSentCommand(null, 2)).toBeNull();
  });

  it("drops malformed commands", () => {
    for (const command of [
      { id: 1, action: "zoomSideways" },
      { id: Number.NaN, action: "zoomIn" },
      { id: 1.5, action: "zoomIn" },
    ] as MapCommand[])
      expect(mapUpdatePayload({ command }, 0).sent).toBeNull();
  });
});

describe("native page identity (V5-MAP-01 residual)", () => {
  it("drops a late ready, no3d and pin from a replaced page", () => {
    const bridge = createMapBridge();
    bridge.setPage("online-3d-vector-0");
    expect(bridge.accept({ type: "ready" }, "online-3d-vector-0")).toEqual({ type: "ready" });
    // Retry: the WebView remounts with a new key; page 0's messages are still in flight.
    bridge.setPage("online-3d-vector-1");
    expect(bridge.accept({ type: "ready" }, "online-3d-vector-0")).toBeNull();
    expect(bridge.accept({ type: "no3d", reason: "webgl" }, "online-3d-vector-0")).toBeNull();
    expect(bridge.accept({ type: "pin", coordinate: [-0.1, 51.5] }, "online-3d-vector-0")).toBeNull();
    expect(bridge.accept({ type: "no3d", reason: "load" }, "online-3d-vector-1")).toEqual({
      type: "no3d",
      reason: "load",
    });
  });

  it("a re-downloaded offline shell for the same region is a new page", () => {
    const first = { regionId: "london", html: "<old>", read: () => "" };
    const second = { regionId: "london", html: "<new>", read: () => "" };
    expect(packInstanceId(first)).toBe(packInstanceId(first));
    expect(packInstanceId(second)).not.toBe(packInstanceId(first));
    const bridge = createMapBridge();
    const oldKey = `offline-london-${packInstanceId(first)}`;
    const newKey = `offline-london-${packInstanceId(second)}`;
    bridge.setPage(oldKey);
    expect(bridge.accept({ type: "ready" }, oldKey)).not.toBeNull();
    bridge.setPage(newKey);
    expect(bridge.accept({ type: "ready" }, oldKey)).toBeNull();
    expect(bridge.accept({ type: "bytes", id: 1, offset: 0, length: 10 }, oldKey)).toBeNull();
  });
});

describe("page message validation", () => {
  it("accepts finite, in-range [lng, lat] pins only", () => {
    expect(validPinCoordinate([-0.1, 51.5])).toEqual([-0.1, 51.5]);
    expect(validPinCoordinate([180, -90])).toEqual([180, -90]);
    for (const bad of [
      [Number.NaN, 51.5],
      [0, Number.POSITIVE_INFINITY],
      [181, 0],
      [-540, 0],
      [0, 90.0001],
      ["-0.1", "51.5"],
      [0, 0, 0],
      [0],
      null,
      { 0: 1, 1: 2, length: 2 },
    ])
      expect(validPinCoordinate(bad), JSON.stringify(bad)).toBeNull();
    expect(parseMapMessage({ type: "pin", coordinate: [1e308 * 10, 0] })).toBeNull();
  });

  it("bounds pack reads and rejects unknown or malformed messages", () => {
    expect(parseMapMessage({ type: "bytes", id: 1, offset: 0, length: 16 * 1024 * 1024 })).not.toBeNull();
    expect(parseMapMessage({ type: "bytes", id: 1, offset: 0, length: 16 * 1024 * 1024 + 1 })).toBeNull();
    expect(parseMapMessage({ type: "bytes", id: 1, offset: -1, length: 10 })).toBeNull();
    expect(parseMapMessage({ type: "place", id: "" })).toBeNull();
    expect(parseMapMessage({ type: "place", id: 3 })).toBeNull();
    expect(parseMapMessage({ type: "eval" })).toBeNull();
    expect(parseMapMessage("ready")).toBeNull();
    expect(parseMapMessage(null)).toBeNull();
    expect(parseMapMessage({ type: "network", online: 0 })).toEqual({ type: "network", online: false });
  });
});

describe("wiring (source check; the behaviour is tested above and in the page runtimes)", () => {
  const read = (p: string) => readFileSync(path.join(__dirname, "..", p), "utf8");
  it("JourneyMap routes every message and update through one bridge per map", () => {
    const map = read("components/nexora/JourneyMap.tsx");
    expect(map).toMatch(/useState\(createMapBridge\)/);
    expect(map).toMatch(/useLayoutEffect\(\(\) => \{\s*bridge\.setPage\(mode\)/);
    expect(map).toMatch(/handleRef\.current\(JSON\.parse\(e\.nativeEvent\.data\), mode\)/);
    expect(map).toMatch(/bridge\.update\(data\)/);
    expect(map).toMatch(/packInstanceId\(pack\)/);
    expect(map).not.toMatch(/JSON\.stringify\(data\)/);
  });
  it("the hook issues fresh ids and clears a sent command; the app wires the ack", () => {
    const hook = read("hooks/use-nexora.ts");
    expect(hook).not.toMatch(/setTimeout\(\(\) => setMapCommand/);
    expect(hook).toMatch(/clearSentCommand\(c, id\)/);
    expect(read("components/nexora/NexoraApp.tsx")).toMatch(/onCommandSent=\{n\.mapCommandSent\}/);
  });
});
