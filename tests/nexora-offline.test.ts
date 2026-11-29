import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  OFFLINE_SHELL_ASSETS,
  Sha256,
  buildOfflineMapHtml,
  isOfflinePlace,
  isPmtilesV3,
  mergeLocalMatches,
  offlineSearchFirst,
  packFileUrl,
  packManifestSchema,
  searchOfflineIndex,
  type OfflineIndexEntry,
} from "../shared/nexora/offline";
import type { Coord } from "../shared/nexora/domain";

// expo-file-system's File/Directory over a real temp folder, so lib/offline-pack.ts runs
// unchanged in node. Only the members offline-pack.ts uses are implemented.
const fsMock = vi.hoisted(() => {
  const state = {
    docRoot: "",
    apiBase: "",
    downloads: [] as string[],
    corrupt: "" as string,
    // V5-OFF-01: throw on the Nth call of one operation, to simulate a failed write or rename.
    fault: null as null | { op: "create" | "write" | "rename"; n: number },
    calls: { create: 0, write: 0, rename: 0 },
    onDownload: null as null | ((url: string) => void),
  };
  const hit = (op: "create" | "write" | "rename") => {
    state.calls[op]++;
    if (state.fault?.op === op && state.calls[op] === state.fault.n)
      throw new Error(`injected ${op} failure #${state.fault.n}`);
  };
  return { state, hit };
});
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => fsMock.state.apiBase }));
vi.mock("@/shared/nexora/offline", async () => {
  const real = await import("../shared/nexora/offline");
  // A second region so the hook tests can switch regions; only the hook reads this list.
  const testtown = { id: "testtown", name: "Test Town", bbox: [0, 0, 1, 1] as [number, number, number, number], minZoom: 0, maxZoom: 14 };
  return { ...real, OFFLINE_REGIONS: [...real.OFFLINE_REGIONS, testtown] };
});

// hooks/use-offline-regions.ts over a scripted lib, so each async step can be held open.
const hookMock = vi.hoisted(() => {
  type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
  const deferred = <T,>(): Deferred<T> => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => {
      resolve = a;
      reject = b;
    });
    return { promise, resolve, reject };
  };
  const m = {
    deferred,
    html: [] as { id: string; d: Deferred<string> }[],
    index: [] as { id: string; d: Deferred<unknown> }[],
    download: null as null | Deferred<void>,
    installed: {} as Record<string, unknown>,
    opened: [] as string[],
    closed: [] as string[],
    removed: [] as string[],
    reset() {
      m.html = [];
      m.index = [];
      m.download = null;
      m.installed = {};
      m.opened = [];
      m.closed = [];
      m.removed = [];
    },
  };
  return m;
});
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));
vi.mock("@/lib/offline-pack", () => ({
  offlineSupported: true,
  readInstalled: (id: string) => hookMock.installed[id] ?? null,
  removePack: (id: string) => {
    hookMock.removed.push(id);
    delete hookMock.installed[id];
  },
  downloadShell: async () => {},
  downloadPack: async (_r: unknown, _m: unknown, _p: unknown, signal?: AbortSignal) => {
    hookMock.download = hookMock.deferred<void>();
    signal?.addEventListener("abort", () => hookMock.download?.reject(new Error("Download cancelled.")));
    return hookMock.download.promise;
  },
  loadOfflineMapHtml: (r: { id: string }) => {
    const d = hookMock.deferred<string>();
    hookMock.html.push({ id: r.id, d });
    return d.promise;
  },
  loadSearchIndex: (id: string) => {
    const d = hookMock.deferred<unknown>();
    hookMock.index.push({ id, d });
    return d.promise;
  },
  openTileReader: (id: string) => {
    hookMock.opened.push(id);
    return { read: () => id, close: () => hookMock.closed.push(id) };
  },
}));
vi.mock("expo-file-system", async () => {
  const nodePath = await import("node:path");
  const fs = await import("node:fs");
  const join = (parts: unknown[]) =>
    nodePath.join(...parts.map((p) => (typeof p === "string" ? p : (p as { uri: string }).uri)));
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return fs.existsSync(this.uri) && fs.statSync(this.uri).isDirectory();
    }
    create() {
      fs.mkdirSync(this.uri, { recursive: true });
    }
    delete() {
      fs.rmSync(this.uri, { recursive: true });
    }
    rename(name: string) {
      fsMock.hit("rename");
      const to = nodePath.join(nodePath.dirname(this.uri), name);
      if (fs.existsSync(to)) throw new Error("Destination exists");
      fs.renameSync(this.uri, to);
      this.uri = to;
    }
    list() {
      return fs.readdirSync(this.uri).map((n) => new Directory(this.uri, n));
    }
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return fs.existsSync(this.uri) && fs.statSync(this.uri).isFile();
    }
    get size() {
      return fs.statSync(this.uri).size;
    }
    textSync() {
      return fs.readFileSync(this.uri, "utf8");
    }
    async text() {
      return this.textSync();
    }
    create() {
      fsMock.hit("create");
      fs.writeFileSync(this.uri, "");
    }
    writeSync(t: string) {
      fsMock.hit("write");
      fs.writeFileSync(this.uri, t);
    }
    delete() {
      fs.rmSync(this.uri);
    }
    open() {
      const fd = fs.openSync(this.uri, "r");
      let pos = 0;
      return {
        get offset() {
          return pos;
        },
        set offset(v: number) {
          pos = v;
        },
        readBytesSync(n: number) {
          const b = Buffer.alloc(n);
          const got = fs.readSync(fd, b, 0, n, pos);
          pos += got;
          return new Uint8Array(b.subarray(0, got));
        },
        close() {
          fs.closeSync(fd);
        },
      };
    }
    static async downloadFileAsync(url: string, dest: File, opts: { signal?: AbortSignal } = {}) {
      fsMock.state.downloads.push(url);
      const r = await fetch(url, { signal: opts.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let body = Buffer.from(await r.arrayBuffer());
      if (fsMock.state.corrupt && url.includes(fsMock.state.corrupt)) {
        body = Buffer.from(body);
        body[body.length - 1] ^= 0xff; // same size, different bytes
      }
      fs.writeFileSync(dest.uri, body);
      fsMock.state.onDownload?.(url);
      return dest;
    }
  }
  return {
    Directory,
    File,
    Paths: {
      get document() {
        return fsMock.state.docRoot;
      },
      availableDiskSpace: 1e12,
    },
  };
});
import { mapDocument } from "../server/nexora/map-document";
import * as pack from "../scripts/offline-region.mjs";

const index = {
  region: "london",
  entries: [
    ["Waterloo", "train_station", -0.1131, 51.5031],
    ["Waterloo Road", "major_road", -0.1095, 51.5],
    ["Big Ben", "attraction", -0.1246, 51.5007],
    ["St Pancras International", "train_station", -0.1263, 51.5306],
    ["Café Rouge", "restaurant", -0.12, 51.51],
  ] as [string, string, number, number][],
};

describe("offline search index", () => {
  it("ranks exact, then prefix, then word matches", () => {
    const r = searchOfflineIndex(index, "waterloo");
    expect(r.map((p) => p.name)).toEqual(["Waterloo", "Waterloo Road"]);
    expect(r[0].subtitle).toBe("Station · offline london pack");
    expect(r[0].source).toContain("OpenStreetMap");
  });
  it("matches inner words and ignores accents and case", () => {
    expect(searchOfflineIndex(index, "pancras")[0].name).toBe(
      "St Pancras International",
    );
    expect(searchOfflineIndex(index, "CAFE")[0].name).toBe("Café Rouge");
  });
  it("returns nothing for one character or no match", () => {
    expect(searchOfflineIndex(index, "w")).toEqual([]);
    expect(searchOfflineIndex(index, "zzzz")).toEqual([]);
  });
});

describe("offline map shell", () => {
  const assets = Object.fromEntries(
    OFFLINE_SHELL_ASSETS.map((a) => [a, `/*${a}*/</script>`]),
  ) as Record<(typeof OFFLINE_SHELL_ASSETS)[number], string>;
  const html = buildOfflineMapHtml(mapDocument, assets, {
    maxZoom: 14,
    bbox: [-0.51, 51.28, 0.33, 51.69],
  });
  it("inlines every asset and makes no server asset requests", () => {
    expect(html).not.toContain("/api/nexora/map-assets/");
    for (const a of OFFLINE_SHELL_ASSETS) expect(html).toContain(`/*${a}*/`);
    expect(html).not.toMatch(/\/\*leaflet\.js\*\/<\/script>/);
  });
  it("installs the tile hook the online document honours", () => {
    expect(mapDocument).toContain("window.nexoraTileLayer?window.nexoraTileLayer(L)");
    expect(html).toContain("window.nexoraTileLayer=function(L)");
    expect(html).toContain("OpenStreetMap");
  });
});

describe("pack builder", () => {
  it("writes PMTiles v3 that round-trips, with leaf directories", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nexora-pm-"));
    const tiles = [];
    // Scattered tiles with varied sizes defeat directory compression and force leaves.
    for (let x = 0; x < 300; x++)
      for (let y = 0; y < 300; y += 1 + ((x * 7 + y) % 3))
        tiles.push({ z: 12, x, y, data: gzipSync(Buffer.from(`${x}/${y}`.repeat(1 + ((x * y) % 5)))) });
    const file = path.join(dir, "t.pmtiles");
    pack.writeArchive(file, tiles, {
      tileCompression: 2,
      tileType: 1,
      minZoom: 12,
      maxZoom: 12,
      bbox: [-1, -1, 1, 1],
      json: { attribution: "x" },
      rootLimit: 400, // force leaf directories on this small fixture
      leafSize: 512,
    });
    expect(isPmtilesV3(readFileSync(file).subarray(0, 8))).toBe(true);
    const a = await pack.openArchive(file);
    expect(a.header.leafLength).toBeGreaterThan(0);
    const { gunzipSync } = await import("node:zlib");
    const [x, y] = [tiles[5000].x, tiles[5000].y];
    const hit = await a.tile(12, x, y);
    expect(hit).not.toBeNull();
    expect(gunzipSync(hit!).toString()).toBe(`${x}/${y}`.repeat(1 + ((x * y) % 5)));
    expect(await a.tile(12, 350, 350)).toBeNull();
    expect(await a.metadata()).toEqual({ attribution: "x" });
    a.close();
    rmSync(dir, { recursive: true, force: true });
  });
  it("covers the London bbox and decodes named features", () => {
    const r = pack.tileRange([-0.5103, 51.2868, 0.334, 51.6919], 14);
    expect(r.x1 - r.x0).toBeGreaterThan(30);
    expect(r.y1 - r.y0).toBeGreaterThanOrEqual(30);
    expect(pack.dedupeIndex([
      ["Oxford Street", "major_road", -0.158, 51.5134],
      ["Oxford Street", "major_road", -0.1581, 51.5135],
    ])).toHaveLength(1);
  });
});

describe("offline region API", () => {
  let server: Server;
  let base = "";
  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "nexora-off-"));
    process.env.NEXORA_OFFLINE_DIR = dir;
    const london = path.join(dir, "london");
    mkdirSync(london);
    const tiles = Buffer.concat([Buffer.from("PMTiles"), Buffer.from([3]), Buffer.alloc(200)]);
    const search = Buffer.from(JSON.stringify({ version: 1, region: "london", attribution: "a", entries: [] }));
    writeFileSync(path.join(london, "tiles.pmtiles"), tiles);
    writeFileSync(path.join(london, "search.json"), search);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    writeFileSync(
      path.join(london, "manifest.json"),
      JSON.stringify({
        version: 1, region: "london", name: "Greater London", bbox: [-0.51, 51.28, 0.33, 51.69],
        maxZoom: 14, builtAt: "2026-11-27T00:00:00.000Z", source: "20261126.pmtiles",
        licence: "ODbL-1.0", attribution: "© OpenStreetMap contributors (ODbL) · Protomaps",
        files: { "tiles.pmtiles": { bytes: tiles.length, sha256: sha(tiles) }, "search.json": { bytes: search.length, sha256: sha(search) } },
        searchEntries: 0,
      }),
    );
    const { registerOfflineRoutes } = await import("../server/nexora/offline");
    const app = express();
    registerOfflineRoutes(app);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server?.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.NEXORA_OFFLINE_DIR;
  });
  it("lists the London pack with a valid manifest", async () => {
    const d = await (await fetch(`${base}/api/nexora/offline/regions`)).json();
    expect(d.regions[0].id).toBe("london");
    expect(d.regions[0].available).toBe(true);
    expect(packManifestSchema.parse(d.regions[0].manifest).licence).toBe("ODbL-1.0");
  });
  it("serves byte ranges so downloads can resume", async () => {
    const r = await fetch(`${base}/api/nexora/offline/regions/london/tiles.pmtiles`, { headers: { Range: "bytes=0-7" } });
    expect(r.status).toBe(206);
    expect(isPmtilesV3(new Uint8Array(await r.arrayBuffer()))).toBe(true);
  });
  it("refuses unknown regions, files and traversal", async () => {
    for (const p of ["paris/tiles.pmtiles", "london/..%2F..%2Fpackage.json", "london/other.bin"])
      expect((await fetch(`${base}/api/nexora/offline/regions/${p}`)).status).toBe(404);
  });
  it("reports a pack as unavailable when a file does not match its manifest", async () => {
    writeFileSync(path.join(dir, "london", "search.json"), "{}");
    const d = await (await fetch(`${base}/api/nexora/offline/regions`)).json();
    expect(d.regions[0].available).toBe(false);
    expect(d.regions[0].reason).toContain("offline-region.mjs");
  });
});

describe("sha256", () => {
  const nodeSha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  it("matches node:crypto for padding edge cases", () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const data = new Uint8Array(n).map((_, i) => (i * 31 + n) & 0xff);
      expect(new Sha256().update(data).hex()).toBe(nodeSha(data));
    }
    expect(new Sha256().update(new TextEncoder().encode("abc")).hex()).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
  it("gives the same digest however the input is chunked", () => {
    const data = new Uint8Array(3 * 1024 * 1024 + 17).map((_, i) => (i * 7) & 0xff);
    const h = new Sha256();
    for (let i = 0; i < data.length; ) {
      const step = 1 + ((i * 13) % 70001);
      h.update(data.subarray(i, i + step));
      i += step;
    }
    expect(h.hex()).toBe(nodeSha(data));
  });
  it("rejects manifests whose sha256 is not 64 hex characters", () => {
    const m = {
      version: 1, region: "london", name: "L", bbox: [0, 0, 1, 1], maxZoom: 14, builtAt: "x",
      source: "s", licence: "ODbL-1.0", attribution: "a", searchEntries: 0,
      files: { "tiles.pmtiles": { bytes: 1, sha256: "abc" } },
    };
    expect(packManifestSchema.safeParse(m).success).toBe(false);
  });
});

// Builds a pack on disk the way scripts/offline-region.mjs lays it out.
function writePack(dir: string, tag: string) {
  mkdirSync(dir, { recursive: true });
  const tiles = Buffer.concat([Buffer.from("PMTiles"), Buffer.from([3]), Buffer.from(tag.repeat(64))]);
  const search = Buffer.from(
    JSON.stringify({ version: 1, region: "london", attribution: "a", entries: [[tag, "park", -0.1, 51.5]] }),
  );
  writeFileSync(path.join(dir, "tiles.pmtiles"), tiles);
  writeFileSync(path.join(dir, "search.json"), search);
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const manifest = {
    version: 1, region: "london", name: "Greater London", bbox: [-0.51, 51.28, 0.33, 51.69],
    maxZoom: 14, builtAt: `2026-11-28T00:00:00.000Z`, source: `${tag}.pmtiles`,
    licence: "ODbL-1.0", attribution: "© OpenStreetMap contributors (ODbL) · Protomaps",
    files: {
      "tiles.pmtiles": { bytes: tiles.length, sha256: sha(tiles) },
      "search.json": { bytes: search.length, sha256: sha(search) },
    },
    searchEntries: 1,
  };
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  return packManifestSchema.parse(manifest);
}

describe("offline pack integrity (GEO-002, GEO-007)", () => {
  let shellVersion = "shell-v1";
  let server: Server;
  let base = "";
  let dataDir = "";
  let docRoot = "";
  const london = () => path.join(dataDir, "london");
  const region = { id: "london", name: "Greater London", bbox: [-0.51, 51.28, 0.33, 51.69] as [number, number, number, number], minZoom: 0, maxZoom: 14 };

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "nexora-int-"));
    process.env.NEXORA_OFFLINE_DIR = dataDir;
    const { registerOfflineRoutes } = await import("../server/nexora/offline");
    const app = express();
    registerOfflineRoutes(app);
    app.get("/api/nexora/map", (_q, r) => { r.send(`<html>window.nexoraTileLayer ${shellVersion}</html>`); });
    app.get("/api/nexora/map-assets/:a", (q, r) => { r.send(`/*${q.params.a}*/`); });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    fsMock.state.apiBase = base;
  });
  afterAll(() => {
    server?.close();
    rmSync(dataDir, { recursive: true, force: true });
    delete process.env.NEXORA_OFFLINE_DIR;
  });
  beforeEach(() => {
    rmSync(london(), { recursive: true, force: true });
    if (docRoot) rmSync(docRoot, { recursive: true, force: true });
    docRoot = mkdtempSync(path.join(tmpdir(), "nexora-doc-"));
    fsMock.state.docRoot = docRoot;
    fsMock.state.downloads = [];
    fsMock.state.corrupt = "";
    fsMock.state.fault = null;
    fsMock.state.onDownload = null;
    shellVersion = "shell-v1";
  });

  const lib = () => import("../lib/offline-pack");
  const installedSource = () =>
    JSON.parse(readFileSync(path.join(docRoot, "offline", "london", "manifest.json"), "utf8")).source;

  it("installs a pack only after every file's sha256 matches", async () => {
    const m = writePack(london(), "v1");
    const { downloadPack, readInstalled } = await lib();
    const progress: number[] = [];
    await downloadPack(region, m, (f) => progress.push(f));
    expect(readInstalled("london")?.source).toBe("v1.pmtiles");
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((p, i) => i === 0 || p >= progress[i - 1])).toBe(true);
    expect(readdirSync(path.join(docRoot, "offline"))).toEqual(["london"]);
    expect(fsMock.state.downloads.some((u) => u.includes(`tiles.pmtiles?v=${m.files["tiles.pmtiles"].sha256.slice(0, 16)}`))).toBe(true);
  });

  it("rejects a same-size corrupt download and keeps the installed pack", async () => {
    const { downloadPack, readInstalled } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    const m2 = writePack(london(), "v2");
    fsMock.state.corrupt = "tiles.pmtiles";
    await expect(downloadPack(region, m2, () => {})).rejects.toThrow(/checksum mismatch/);
    expect(readInstalled("london")?.source).toBe("v1.pmtiles");
    expect(installedSource()).toBe("v1.pmtiles");
    expect(readdirSync(path.join(docRoot, "offline"))).toEqual(["london"]);
  });

  it("keeps the installed pack when the update is cancelled", async () => {
    const { downloadPack, readInstalled } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    const m2 = writePack(london(), "v2");
    const ac = new AbortController();
    ac.abort();
    await expect(downloadPack(region, m2, () => {}, ac.signal)).rejects.toThrow();
    expect(readInstalled("london")?.source).toBe("v1.pmtiles");
  });

  it("replaces the old pack once the new one verifies", async () => {
    const { downloadPack, readInstalled } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    await downloadPack(region, writePack(london(), "v2"), () => {});
    expect(readInstalled("london")?.source).toBe("v2.pmtiles");
    expect(readdirSync(path.join(docRoot, "offline"))).toEqual(["london"]);
  });

  it("restores the old pack if the app stopped mid-swap", async () => {
    const { downloadPack, readInstalled } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    const off = path.join(docRoot, "offline");
    renameSync(path.join(off, "london"), path.join(off, "london.old"));
    expect(readInstalled("london")?.source).toBe("v1.pmtiles");
    expect(existsSync(path.join(off, "london.old"))).toBe(false);
  });

  it("does not advertise a server pack whose file hash does not match", async () => {
    writePack(london(), "v1");
    const tiles = path.join(london(), "tiles.pmtiles");
    const b = readFileSync(tiles);
    b[b.length - 1] ^= 0xff;
    writeFileSync(tiles, b);
    const d = await (await fetch(`${base}/api/nexora/offline/regions`)).json();
    expect(d.regions[0].available).toBe(false);
  });

  it("caches versioned pack files for good and everything else must revalidate", async () => {
    const m = writePack(london(), "v1");
    const url = packFileUrl(`${base}/api/nexora/offline/regions`, "london", "tiles.pmtiles", m);
    const hit = await fetch(url);
    expect(hit.status).toBe(200);
    expect(hit.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const plain = await fetch(`${base}/api/nexora/offline/regions/london/search.json`);
    expect(plain.headers.get("cache-control")).toBe("no-cache");
    expect(plain.headers.get("etag")).toBeTruthy();
    const man = await fetch(`${base}/api/nexora/offline/regions/london/manifest.json`);
    expect(man.headers.get("cache-control")).toBe("no-store");
    const list = await fetch(`${base}/api/nexora/offline/regions`);
    expect(list.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a file version from another pack build", async () => {
    writePack(london(), "v1");
    const r = await fetch(`${base}/api/nexora/offline/regions/london/tiles.pmtiles?v=0000000000000000`);
    expect(r.status).toBe(409);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  // V5-OFF-01: a shell refresh is staged in shell.next and only swapped in once valid.
  const shellDirs = () =>
    readdirSync(path.join(docRoot, "offline", "london")).filter((n) => n.startsWith("shell")).sort();

  it("refreshes the shell through shell.next and leaves only shell behind", async () => {
    const { downloadPack, downloadShell, loadOfflineMapHtml } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    expect(await loadOfflineMapHtml(region)).toContain("shell-v1");
    shellVersion = "shell-v2";
    await downloadShell("london");
    expect(await loadOfflineMapHtml(region)).toContain("shell-v2");
    expect(shellDirs()).toEqual(["shell"]);
  });

  for (const op of ["create", "write", "rename"] as const) {
    it(`keeps the old shell when a ${op} fails at any step of a refresh`, async () => {
      const { downloadPack, downloadShell, loadOfflineMapHtml, readInstalled } = await lib();
      await downloadPack(region, writePack(london(), "v1"), () => {});
      shellVersion = "shell-v2";
      let failures = 0;
      for (let n = 1; n < 50; n++) {
        fsMock.state.calls = { create: 0, write: 0, rename: 0 };
        fsMock.state.fault = { op, n };
        const ok = await downloadShell("london").then(() => true, (e: Error) => {
          expect(e.message).toContain(`injected ${op} failure`);
          return false;
        });
        fsMock.state.fault = null;
        if (ok) break; // n is past the last call of this kind: the refresh went through
        failures++;
        expect(await loadOfflineMapHtml(region)).toContain("shell-v1");
        expect(readInstalled("london")?.source).toBe("v1.pmtiles");
        expect(shellDirs()).toEqual(["shell"]);
      }
      expect(failures).toBeGreaterThan(op === "rename" ? 1 : 4);
      expect(await loadOfflineMapHtml(region)).toContain("shell-v2");
    });
  }

  it("refuses a shell whose files are empty and keeps the installed one", async () => {
    const { downloadPack, downloadShell, loadOfflineMapHtml } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) =>
      String(u).includes("pmtiles.js") ? new Response("") : realFetch(u, init),
    );
    try {
      await expect(downloadShell("london")).rejects.toThrow(/pmtiles\.js was empty/);
    } finally {
      spy.mockRestore();
    }
    expect(await loadOfflineMapHtml(region)).toContain("shell-v1");
    expect(shellDirs()).toEqual(["shell"]);
  });

  it("restores shell.prev on the next launch if the app stopped between the renames", async () => {
    const { downloadPack, loadOfflineMapHtml, readInstalled } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    const dir = path.join(docRoot, "offline", "london");
    // Killed after shell → shell.prev, with a half-written shell.next.
    renameSync(path.join(dir, "shell"), path.join(dir, "shell.prev"));
    mkdirSync(path.join(dir, "shell.next"));
    writeFileSync(path.join(dir, "shell.next", "map.html"), "half");
    expect(readInstalled("london")?.source).toBe("v1.pmtiles");
    expect(shellDirs()).toEqual(["shell"]);
    expect(await loadOfflineMapHtml(region)).toContain("shell-v1");
  });

  it("keeps the new shell if the app stopped before dropping shell.prev", async () => {
    const { downloadPack, downloadShell, loadOfflineMapHtml } = await lib();
    await downloadPack(region, writePack(london(), "v1"), () => {});
    const dir = path.join(docRoot, "offline", "london");
    cpSync(path.join(dir, "shell"), path.join(docRoot, "prev-copy"), { recursive: true });
    shellVersion = "shell-v2";
    await downloadShell("london");
    renameSync(path.join(docRoot, "prev-copy"), path.join(dir, "shell.prev"));
    expect(await loadOfflineMapHtml(region)).toContain("shell-v2");
    expect(shellDirs()).toEqual(["shell"]);
  });

  it("does not create a shell for a region that is not installed", async () => {
    const { downloadShell } = await lib();
    await expect(downloadShell("london")).rejects.toThrow(/not installed/);
    expect(existsSync(path.join(docRoot, "offline"))).toBe(false);
  });

  it("leaves no files when the region is deleted mid-download (V5-OFF-03)", async () => {
    const { downloadPack, removePack, readInstalled } = await lib();
    const ac = new AbortController();
    fsMock.state.onDownload = () => {
      fsMock.state.onDownload = null;
      ac.abort();
      removePack("london");
    };
    await expect(downloadPack(region, writePack(london(), "v1"), () => {}, ac.signal)).rejects.toThrow();
    expect(readInstalled("london")).toBeNull();
    expect(existsSync(path.join(docRoot, "offline"))).toBe(false);
  });

  it("hashes each server file once for concurrent catalogue requests (V5-OFF-02)", async () => {
    writePack(london(), "v1");
    const { sha256File } = await import("../server/nexora/offline");
    const p = path.join(london(), "tiles.pmtiles");
    const st = statSync(p);
    const a = sha256File(p, { ...st, mtimeMs: st.mtimeMs + 0.5 });
    const b = sha256File(p, { ...st, mtimeMs: st.mtimeMs + 0.5 });
    expect(a).toBe(b);
    expect(await a).toBe(createHash("sha256").update(readFileSync(p)).digest("hex"));
    const lists = await Promise.all(
      [1, 2, 3].map(async () => (await fetch(`${base}/api/nexora/offline/regions`)).json()),
    );
    expect(lists.every((d) => d.regions[0].available)).toBe(true);
  });

  // V6-OFF-02: the intermittent 404 in "caches versioned pack files for good". A test
  // corrupts tiles.pmtiles in place (same size); the next test rewrites a valid file at
  // the same path. On a coarse timestamp clock both writes get the same mtime, so a
  // size+mtime cache served the corrupt file's hash, the manifest failed and the file
  // route answered 404. utimes pins the collision so it happens on every run.
  it("re-hashes a same-size rewrite that kept the old mtime (V6-OFF-02)", async () => {
    writePack(london(), "v1");
    const tiles = path.join(london(), "tiles.pmtiles");
    const good = readFileSync(tiles);
    const bad = Buffer.from(good);
    bad[bad.length - 1] ^= 0xff;
    writeFileSync(tiles, bad);
    // A whole-millisecond mtime, so utimes can set exactly the same value again.
    const tick = new Date(Math.floor(Date.now()));
    utimesSync(tiles, tick, tick);
    const corrupt = statSync(tiles);
    const list = async () =>
      (await (await fetch(`${base}/api/nexora/offline/regions`)).json()).regions[0].available;
    expect(await list()).toBe(false);
    writeFileSync(tiles, good);
    utimesSync(tiles, tick, tick);
    const fixed = statSync(tiles);
    expect([fixed.size, fixed.mtimeMs]).toEqual([corrupt.size, corrupt.mtimeMs]);
    expect(await list()).toBe(true);
    const m = JSON.parse(readFileSync(path.join(london(), "manifest.json"), "utf8"));
    const url = packFileUrl(`${base}/api/nexora/offline/regions`, "london", "tiles.pmtiles", m);
    expect((await fetch(url)).status).toBe(200);
  });

  it("does not trust a cached hash for a file written within the racy window (V6-OFF-02)", async () => {
    const { sha256File } = await import("../server/nexora/offline");
    const p = path.join(london(), "racy.bin");
    mkdirSync(london(), { recursive: true });
    writeFileSync(p, "a".repeat(64));
    // Same stat for both versions: what a coarse clock gives two writes in one tick,
    // including ctime and inode (an in-place rewrite keeps the inode).
    const st = statSync(p);
    const before = await sha256File(p, st);
    writeFileSync(p, "b".repeat(64));
    const after = await sha256File(p, st);
    expect(before).not.toBe(after);
    expect(after).toBe(createHash("sha256").update(readFileSync(p)).digest("hex"));
  });

  it("caches a settled file's hash and re-hashes it once replaced (V6-OFF-02)", async () => {
    const { sha256File } = await import("../server/nexora/offline");
    mkdirSync(london(), { recursive: true });
    const p = path.join(london(), "settled.bin");
    const old = new Date("2020-01-01T00:00:00Z");
    writeFileSync(p, "a".repeat(64));
    utimesSync(p, old, old);
    const st = statSync(p);
    // ctime is "now" after utimes, so judge settledness from a clock well after it.
    const later = st.ctimeMs + 60_000;
    const first = await sha256File(p, st, later);
    await expect(sha256File(p, st, later)).resolves.toBe(first);
    // Replace by rename (new inode, new ctime) with same-size bytes and the same mtime.
    const next = `${p}.next`;
    writeFileSync(next, "b".repeat(64));
    utimesSync(next, old, old);
    renameSync(next, p);
    const st2 = statSync(p);
    expect([st2.size, st2.mtimeMs]).toEqual([st.size, st.mtimeMs]);
    const second = await sha256File(p, st2, st2.ctimeMs + 60_000);
    expect(second).not.toBe(first);
    expect(second).toBe(createHash("sha256").update("b".repeat(64)).digest("hex"));
  });

  it("serves the file an app built for, so a stale manifest cannot mix builds", async () => {
    const m1 = writePack(london(), "v1");
    writePack(london(), "v2");
    const { downloadPack, readInstalled } = await lib();
    await expect(downloadPack(region, m1, () => {})).rejects.toThrow(/409/);
    expect(readInstalled("london")).toBeNull();
    expect(statSync(london()).isDirectory()).toBe(true);
  });
});

// V5-OFF-03: a slow open or index load must not publish after a delete or a switch.
describe("offline region store generations (V5-OFF-03)", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const store = async () => {
    vi.resetModules();
    return await import("../hooks/use-offline-regions");
  };
  beforeEach(() => hookMock.reset());

  it("drops a map open that finishes after the region was deleted", async () => {
    const s = await store();
    hookMock.installed.london = {};
    const open = s.openMapPack("london");
    s.deleteRegion("london");
    hookMock.html[0].d.resolve("<html>london</html>");
    expect(await open).toBe(false);
    expect(s.getOfflineState().mapPack).toBeNull();
    expect(hookMock.opened).toEqual([]);
    expect(hookMock.removed).toEqual(["london"]);
  });

  it("drops a search index that loads after the region was deleted", async () => {
    const s = await store();
    const open = s.openMapPack("london");
    hookMock.html[0].d.resolve("<html>london</html>");
    expect(await open).toBe(true);
    s.deleteRegion("london");
    hookMock.index[0].d.resolve({ region: "london", entries: [["Waterloo", "train_station", -0.11, 51.5]] });
    await flush();
    expect(s.searchOffline("Waterloo")).toEqual([]);
    expect(s.getOfflineState().mapPack).toBeNull();
    expect(hookMock.closed).toEqual(["london"]);
  });

  it("keeps the region the user switched to when an older open finishes last", async () => {
    const s = await store();
    const first = s.openMapPack("london");
    const second = s.openMapPack("testtown");
    hookMock.html[1].d.resolve("<html>testtown</html>");
    expect(await second).toBe(true);
    hookMock.html[0].d.resolve("<html>london</html>");
    expect(await first).toBe(false);
    expect(s.getOfflineState().mapPack?.regionId).toBe("testtown");
    expect(hookMock.opened).toEqual(["testtown"]);
  });

  it("does not clear the current map when an older open fails", async () => {
    const s = await store();
    const first = s.openMapPack("london");
    const second = s.openMapPack("testtown");
    hookMock.html[1].d.resolve("<html>testtown</html>");
    await second;
    hookMock.html[0].d.reject(new Error("shell missing"));
    expect(await first).toBe(false);
    expect(s.getOfflineState().mapPack?.regionId).toBe("testtown");
  });

  it("leaves the map closed when a region is deleted during its download", async () => {
    const s = await store();
    const manifest = writePack(mkdtempSync(path.join(tmpdir(), "nexora-hook-")), "v1");
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ regions: [{ id: "london", available: true, manifest }] }),
    );
    try {
      await s.refreshCatalog();
    } finally {
      spy.mockRestore();
    }
    const dl = s.downloadRegion("london");
    await flush();
    expect(hookMock.download).not.toBeNull();
    s.deleteRegion("london");
    await dl;
    expect(s.getOfflineState().mapPack).toBeNull();
    expect(s.getOfflineState().progress).toEqual({});
    expect(s.getOfflineState().errors.london).toBe("Download cancelled.");
    expect(hookMock.html).toEqual([]);
    expect(hookMock.removed).toEqual(["london"]);
  });

  it("does not open a pack whose download finished just after a delete", async () => {
    const s = await store();
    const manifest = writePack(mkdtempSync(path.join(tmpdir(), "nexora-hook-")), "v1");
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ regions: [{ id: "london", available: true, manifest }] }),
    );
    try {
      await s.refreshCatalog();
    } finally {
      spy.mockRestore();
    }
    const dl = s.downloadRegion("london");
    await flush();
    const d = hookMock.download!;
    // The last step completed before the cancel could reach it.
    d.resolve();
    s.deleteRegion("london");
    await dl;
    expect(hookMock.html).toEqual([]);
    expect(s.getOfflineState().mapPack).toBeNull();
  });
});

// V6-OFF-01: offline search is wired into the app's search and kept current.
describe("offline search in the app (V6-OFF-01)", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const store = async () => {
    vi.resetModules();
    return await import("../hooks/use-offline-regions");
  };
  const waterloo = { region: "london", entries: [["Waterloo", "train_station", -0.113, 51.503]] };
  beforeEach(() => hookMock.reset());

  it("publishes a loaded index reactively and searches it with no network request", async () => {
    const s = await store();
    const seen: number[] = [];
    const before = s.getOfflineState().searchEpoch;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const loaded = s.loadIndex("london");
      expect(s.getOfflineState().searchRegions).toEqual([]);
      hookMock.index[0].d.resolve(waterloo);
      expect(await loaded).toBe(true);
      seen.push(s.getOfflineState().searchEpoch);
      expect(s.getOfflineState().searchRegions).toEqual(["london"]);
      expect(seen[0]).toBeGreaterThan(before);
      const hits = s.searchOffline("waterloo");
      expect(hits).toHaveLength(1);
      expect(isOfflinePlace(hits[0])).toBe(true);
      expect(hits[0].source).toMatch(/^Offline pack/);
      expect(hits[0].coordinate).toEqual([-0.113, 51.503]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("drops the index and bumps the epoch when the region is deleted", async () => {
    const s = await store();
    const loaded = s.loadIndex("london");
    hookMock.index[0].d.resolve(waterloo);
    await loaded;
    const epoch = s.getOfflineState().searchEpoch;
    s.deleteRegion("london");
    expect(s.getOfflineState().searchRegions).toEqual([]);
    expect(s.getOfflineState().searchEpoch).toBeGreaterThan(epoch);
    expect(s.searchOffline("waterloo")).toEqual([]);
  });

  it("replaces the old index after an update and ignores a load of the old files", async () => {
    const s = await store();
    const manifest = writePack(mkdtempSync(path.join(tmpdir(), "nexora-hook-")), "v1");
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ regions: [{ id: "london", available: true, manifest }] }),
    );
    try {
      await s.refreshCatalog();
    } finally {
      spy.mockRestore();
    }
    hookMock.installed.london = manifest;
    const first = s.loadIndex("london");
    hookMock.index[0].d.resolve(waterloo);
    await first;
    const dl = s.downloadRegion("london");
    await flush();
    // Old pack still searchable while the update downloads.
    expect(s.searchOffline("waterloo")).toHaveLength(1);
    // A load of the old files that is still running when the update lands.
    const stale = s.loadIndex("london");
    hookMock.download!.resolve();
    await flush();
    // The new pack's index has not loaded yet: the old one must not be served.
    expect(s.getOfflineState().searchRegions).toEqual([]);
    expect(s.searchOffline("waterloo")).toEqual([]);
    hookMock.index[1].d.resolve(waterloo);
    expect(await stale).toBe(false);
    expect(s.searchOffline("waterloo")).toEqual([]);
    const fresh = hookMock.index.at(-1)!;
    fresh.d.resolve({ region: "london", entries: [["Southwark", "train_station", -0.105, 51.504]] });
    hookMock.html.at(-1)?.d.resolve("<html>london</html>");
    await dl;
    await flush();
    expect(s.searchOffline("southwark")).toHaveLength(1);
    expect(s.searchOffline("waterloo")).toEqual([]);
  });

  it("keeps the old index when an update fails", async () => {
    const s = await store();
    const manifest = writePack(mkdtempSync(path.join(tmpdir(), "nexora-hook-")), "v1");
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ regions: [{ id: "london", available: true, manifest }] }),
    );
    try {
      await s.refreshCatalog();
    } finally {
      spy.mockRestore();
    }
    hookMock.installed.london = manifest;
    const first = s.loadIndex("london");
    hookMock.index[0].d.resolve(waterloo);
    await first;
    const dl = s.downloadRegion("london");
    await flush();
    hookMock.download!.reject(new Error("network"));
    await dl;
    expect(s.searchOffline("waterloo")).toHaveLength(1);
  });

  it("answers Search offline only with an index, when the provider cannot or should not", () => {
    const base = {
      indexReady: true,
      online: true,
      preferOffline: false,
      serverUnreachable: false,
      providerConfigured: true,
    };
    expect(offlineSearchFirst(base)).toBe(false);
    expect(offlineSearchFirst({ ...base, online: false })).toBe(true);
    expect(offlineSearchFirst({ ...base, preferOffline: true })).toBe(true);
    expect(offlineSearchFirst({ ...base, serverUnreachable: true })).toBe(true);
    expect(offlineSearchFirst({ ...base, providerConfigured: false })).toBe(true);
    expect(offlineSearchFirst({ ...base, indexReady: false, online: false })).toBe(false);
  });

  it("lists places on screen first and adds offline matches without duplicates", () => {
    const known = {
      id: "osm-1", name: "Waterloo", subtitle: "", coordinate: [-0.1131, 51.5031] as Coord,
      category: "station", source: "OSM",
    };
    const offline = searchOfflineIndex(
      { region: "london", entries: [["Waterloo", "train_station", -0.113, 51.503], ["Waterloo Road", "minor_road", -0.11, 51.5]] },
      "waterloo",
    );
    const merged = mergeLocalMatches([known], offline);
    expect(merged.map((p) => p.name)).toEqual(["Waterloo", "Waterloo Road"]);
    expect(merged[0].id).toBe("osm-1");
    expect(mergeLocalMatches([], offline, 1)).toHaveLength(1);
  });

  it("folds index names once, not on every query", () => {
    const entries: OfflineIndexEntry[] = [["Café Rouge", "cafe", 0, 51]];
    const ix = { region: "london", entries };
    const spy = vi.spyOn(String.prototype, "normalize");
    try {
      searchOfflineIndex(ix, "cafe");
      const afterFirst = spy.mock.calls.length;
      searchOfflineIndex(ix, "rouge");
      searchOfflineIndex(ix, "caf");
      // Later queries fold only the query itself and each hit's dedupe key.
      expect(spy.mock.calls.length - afterFirst).toBeLessThanOrEqual(4);
    } finally {
      spy.mockRestore();
    }
  });
});
