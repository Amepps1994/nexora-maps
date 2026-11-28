import type { Express } from "express";
import { createHash } from "crypto";
import { createReadStream } from "fs";
import { readFile, stat } from "fs/promises";
import path from "path";
import {
  OFFLINE_PACK_FILES,
  OFFLINE_REGIONS,
  OFFLINE_SHELL_ASSETS,
  offlineRegionId,
  packManifestSchema,
  type PackManifest,
} from "../../shared/nexora/offline";

/** Where scripts/offline-region.mjs writes packs: <dir>/<region>/{manifest.json,tiles.pmtiles,search.json}. */
export const offlineDataDir = () =>
  path.resolve(process.env.NEXORA_OFFLINE_DIR || "server/nexora/offline-data");

/** Hashes are cached per path + size + mtime, so a rebuilt pack is checked again. */
const hashCache = new Map<string, { key: string; sha256: string }>();
/** V5-OFF-02: one hash in flight per path + version; concurrent requests share it. */
const hashInFlight = new Map<string, Promise<string>>();

/** Streams the file through SHA-256 without blocking the event loop. */
function hashStream(p: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(p, { highWaterMark: 1 << 20 })
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

export function sha256File(p: string, size: number, mtimeMs: number) {
  const key = `${size}:${mtimeMs}`;
  const hit = hashCache.get(p);
  if (hit?.key === key) return Promise.resolve(hit.sha256);
  const flightKey = `${p}\0${key}`;
  const pending = hashInFlight.get(flightKey);
  if (pending) return pending;
  const job = hashStream(p)
    .then((sha256) => {
      hashCache.set(p, { key, sha256 });
      return sha256;
    })
    .finally(() => hashInFlight.delete(flightKey));
  hashInFlight.set(flightKey, job);
  return job;
}

async function readManifest(id: string): Promise<PackManifest | null> {
  const file = path.join(offlineDataDir(), id, "manifest.json");
  try {
    const manifest = packManifestSchema.parse(
      JSON.parse(await readFile(file, "utf8")),
    );
    // A manifest only counts if every file it lists is on disk with that size and hash,
    // so the server never advertises a pack the app would reject (GEO-002).
    for (const name of OFFLINE_PACK_FILES) {
      const meta = manifest.files[name];
      if (!meta) return null;
      const p = path.join(offlineDataDir(), id, name);
      const st = await stat(p);
      if (st.size !== meta.bytes || (await sha256File(p, st.size, st.mtimeMs)) !== meta.sha256)
        return null;
    }
    return manifest;
  } catch {
    // Missing manifest or file, bad JSON, or a read error: not built.
    return null;
  }
}

export function registerOfflineRoutes(app: Express) {
  app.get("/api/nexora/offline/regions", async (_req, res) => {
    const manifests = await Promise.all(OFFLINE_REGIONS.map((r) => readManifest(r.id)));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      regions: OFFLINE_REGIONS.map((r, i) => {
        const manifest = manifests[i];
        return {
          ...r,
          available: Boolean(manifest),
          manifest,
          reason: manifest
            ? undefined
            : "Pack not built on this server yet. Run: node scripts/offline-region.mjs build " +
              r.id,
        };
      }),
      shellAssets: OFFLINE_SHELL_ASSETS,
    });
  });
  app.get("/api/nexora/offline/regions/:id/:file", async (req, res) => {
    const id = offlineRegionId.safeParse(req.params.id);
    const file = String(req.params.file);
    const allowed = [...OFFLINE_PACK_FILES, "manifest.json"] as string[];
    if (!id.success || !allowed.includes(file)) {
      res.status(404).json({ error: "Unknown offline region file." });
      return;
    }
    const manifest = await readManifest(id.data);
    if (!manifest) {
      res.status(404).json({ error: "Offline region is not built." });
      return;
    }
    // GEO-007: the app asks for /<file>?v=<first 16 hex of its sha256> (packFileUrl).
    // A matching version can be cached for good; anything else must revalidate, so a
    // client or proxy never mixes files from two pack builds. manifest.json is never cached.
    const meta = file === "manifest.json" ? null : manifest.files[file];
    const v = typeof req.query.v === "string" ? req.query.v : "";
    const cache =
      meta && v && meta.sha256.startsWith(v) && v.length >= 16
        ? "public, max-age=31536000, immutable"
        : file === "manifest.json"
          ? "no-store"
          : "no-cache";
    if (meta && v && !meta.sha256.startsWith(v)) {
      // The app holds a manifest from another build; make it refresh instead of
      // downloading bytes that cannot match its checksum.
      res.setHeader("Cache-Control", "no-store");
      res.status(409).json({ error: "Offline pack was updated. Refresh the region list." });
      return;
    }
    // sendFile supports Range and ETag, so interrupted downloads can resume.
    res.sendFile(path.join(offlineDataDir(), id.data, file), {
      headers: {
        "Cache-Control": cache,
        "Content-Type": file.endsWith(".pmtiles")
          ? "application/vnd.pmtiles"
          : "application/json",
      },
    });
  });
}
