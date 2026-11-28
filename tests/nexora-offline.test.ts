import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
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
  isPmtilesV3,
  packFileUrl,
  packManifestSchema,
  searchOfflineIndex,
} from "../shared/nexora/offline";

// expo-file-system's File/Directory over a real temp folder, so lib/offline-pack.ts runs
// unchanged in node. Only the members offline-pack.ts uses are implemented.
const fsMock = vi.hoisted(() => {
  const state = { docRoot: "", apiBase: "", downloads: [] as string[], corrupt: "" as string };
  return { state };
});
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => fsMock.state.apiBase }));
vi.mock("@/shared/nexora/offline", async () => await import("../shared/nexora/offline"));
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
      fs.writeFileSync(this.uri, "");
    }
    writeSync(t: string) {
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
    app.get("/api/nexora/map", (_q, r) => { r.send("<html>window.nexoraTileLayer</html>"); });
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

  it("serves the file an app built for, so a stale manifest cannot mix builds", async () => {
    const m1 = writePack(london(), "v1");
    writePack(london(), "v2");
    const { downloadPack, readInstalled } = await lib();
    await expect(downloadPack(region, m1, () => {})).rejects.toThrow(/409/);
    expect(readInstalled("london")).toBeNull();
    expect(statSync(london()).isDirectory()).toBe(true);
  });
});
