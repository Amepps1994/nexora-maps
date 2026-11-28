import { Directory, File, Paths, type FileHandle } from "expo-file-system";
import { getApiBaseUrl } from "@/constants/oauth";
import {
  OFFLINE_PACK_FILES,
  OFFLINE_SHELL_ASSETS,
  buildOfflineMapHtml,
  Sha256,
  isPmtilesV3,
  manifestProblem,
  packFileUrl,
  packManifestSchema,
  searchIndexSchema,
  type OfflinePackFile,
  type OfflineRegionDef,
  type OfflineSearchIndex,
  type PackManifest,
} from "@/shared/nexora/offline";

export const offlineSupported = true;

/** Packs come from our API unless an operator points the app at another static host. */
export const packBaseUrl = () =>
  process.env.EXPO_PUBLIC_NEXORA_OFFLINE_BASE_URL ||
  `${getApiBaseUrl()}/api/nexora/offline/regions`;

const root = () => new Directory(Paths.document, "offline");
const regionDir = (id: string) => new Directory(Paths.document, "offline", id);
const shellDir = (id: string) =>
  new Directory(Paths.document, "offline", id, "shell");
/** A new pack is assembled here and only becomes `<id>` once every file verifies. */
const stagingName = (id: string) => `${id}.staging`;
/** The previous pack is parked here for the moment of the swap. */
const backupName = (id: string) => `${id}.old`;
const sibling = (name: string) => new Directory(Paths.document, "offline", name);

const deleteDir = (d: Directory) => {
  if (d.exists) d.delete();
};

/**
 * If the app stopped between parking the old pack and moving the new one in, put the
 * old pack back so the user is never left with nothing (GEO-002).
 */
function recoverInterruptedSwap(id: string) {
  const live = regionDir(id);
  const old = sibling(backupName(id));
  if (!old.exists) return;
  if (!live.exists) old.rename(id);
  else old.delete();
}

function readManifestIn(dir: Directory): PackManifest | null {
  try {
    const f = new File(dir, "manifest.json");
    if (!f.exists) return null;
    const manifest = packManifestSchema.parse(JSON.parse(f.textSync()));
    if (manifestProblem(manifest)) return null;
    for (const name of OFFLINE_PACK_FILES) {
      const file = new File(dir, name);
      if (!file.exists || file.size !== manifest.files[name].bytes) return null;
    }
    for (const asset of [...OFFLINE_SHELL_ASSETS, "map.html"])
      if (!new File(dir, "shell", asset).exists) return null;
    return manifest;
  } catch {
    return null;
  }
}

export function readInstalled(id: string): PackManifest | null {
  try {
    recoverInterruptedSwap(id);
  } catch {
    /* fall through and report what is there */
  }
  try {
    recoverShell(id);
  } catch {
    /* readManifestIn reports a missing shell */
  }
  return readManifestIn(regionDir(id));
}

export function freeBytes() {
  try {
    return Paths.availableDiskSpace;
  } catch {
    return null;
  }
}

/** A refreshed shell is written here and only becomes `shell` once it validates. */
const SHELL_NEXT = "shell.next";
/** The previous shell is parked here for the moment of the swap. */
const SHELL_PREV = "shell.prev";
const shellSibling = (id: string, name: string) =>
  new Directory(Paths.document, "offline", id, name);

/**
 * Puts the previous shell back if the app stopped (or a rename threw) between parking
 * the old shell and moving the new one in, and drops leftovers of an unfinished
 * refresh (V5-OFF-01). Safe to call at any time; it only renames and deletes.
 */
function recoverShell(id: string) {
  if (!regionDir(id).exists) return;
  const live = shellDir(id);
  const prev = shellSibling(id, SHELL_PREV);
  if (prev.exists) {
    if (!live.exists) prev.rename("shell");
    else prev.delete();
  }
  deleteDir(shellSibling(id, SHELL_NEXT));
}

type ShellTexts = readonly (readonly [string, string])[];

async function fetchShell(signal?: AbortSignal): Promise<ShellTexts> {
  const base = getApiBaseUrl();
  const pairs: [string, string][] = [
    ["map.html", `${base}/api/nexora/map`],
    ...OFFLINE_SHELL_ASSETS.map(
      (a) => [a, `${base}/api/nexora/map-assets/${a}`] as [string, string],
    ),
  ];
  const texts = await Promise.all(
    pairs.map(async ([name, url]) => {
      const r = await fetch(url, { signal });
      if (!r.ok) throw new Error(`Map shell file ${name} unavailable (${r.status}).`);
      return [name, await r.text()] as const;
    }),
  );
  if (!texts.find(([n]) => n === "map.html")?.[1].includes("nexoraTileLayer"))
    throw new Error("Server map page is too old for offline mode. Update the API.");
  for (const [name, text] of texts)
    if (!text) throw new Error(`Map shell file ${name} was empty. Try again.`);
  return texts;
}

function writeShell(dir: Directory, texts: ShellTexts) {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  for (const [name, text] of texts) {
    const f = new File(dir, name);
    if (f.exists) f.delete();
    f.create();
    f.writeSync(text);
  }
}

/** Every shell file is on disk and non-empty, and the map page has the offline hook. */
function validateShell(dir: Directory) {
  for (const name of ["map.html", ...OFFLINE_SHELL_ASSETS]) {
    const f = new File(dir, name);
    if (!f.exists || !f.size) throw new Error(`Map shell file ${name} was not saved.`);
  }
  if (!new File(dir, "map.html").textSync().includes("nexoraTileLayer"))
    throw new Error("Saved map page is missing the offline hook.");
}

/**
 * Refreshes the offline map shell (map page + Leaflet/PMTiles/protomaps scripts) so the
 * offline page tracks the current online map document. Small: about 450 KB.
 *
 * V5-OFF-01: the new shell is written to `shell.next` and validated; only then does
 * `shell` → `shell.prev`, `shell.next` → `shell`, and `shell.prev` is dropped. Any
 * failure leaves the installed shell as it was (or restores it from `shell.prev`).
 * Older app builds only ever read `shell/`, so the layout stays compatible.
 */
export async function downloadShell(id: string, signal?: AbortSignal) {
  const texts = await fetchShell(signal);
  if (signal?.aborted) throw new Error("Download cancelled.");
  // Everything from here is synchronous, so a delete or pack swap cannot interleave.
  if (!regionDir(id).exists) throw new Error("Offline region is not installed.");
  recoverShell(id);
  const next = shellSibling(id, SHELL_NEXT);
  try {
    writeShell(next, texts);
    validateShell(next);
    swapShell(id);
  } catch (e) {
    try {
      recoverShell(id);
    } catch {
      /* best effort; readInstalled and loadOfflineMapHtml recover again */
    }
    throw e;
  }
}

function swapShell(id: string) {
  const live = shellDir(id);
  deleteDir(shellSibling(id, SHELL_PREV));
  if (live.exists) live.rename(SHELL_PREV);
  shellSibling(id, SHELL_NEXT).rename("shell");
  deleteDir(shellSibling(id, SHELL_PREV));
}

/** Used while assembling a new pack: the whole staging folder is swapped in later. */
async function downloadShellInto(dir: Directory, signal?: AbortSignal) {
  const texts = await fetchShell(signal);
  writeShell(dir, texts);
  validateShell(dir);
}

const HASH_CHUNK = 1 << 20;
const nextTick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Streams a file through SHA-256 in 1 MB reads, yielding between chunks so the UI keeps
 * drawing while a 50+ MB pack is checked.
 */
export async function sha256OfFile(
  file: File,
  signal?: AbortSignal,
  onBytes?: (n: number) => void,
) {
  const hash = new Sha256();
  const h = file.open();
  try {
    const size = file.size ?? 0;
    let read = 0;
    while (read < size) {
      if (signal?.aborted) throw new Error("Download cancelled.");
      const chunk = h.readBytesSync(Math.min(HASH_CHUNK, size - read));
      if (chunk.length === 0) break;
      hash.update(chunk);
      read += chunk.length;
      onBytes?.(chunk.length);
      await nextTick();
    }
  } finally {
    h.close();
  }
  return hash.hex();
}

function checkFormat(name: OfflinePackFile, file: File) {
  if (name === "tiles.pmtiles") {
    const h = file.open();
    try {
      if (!isPmtilesV3(h.readBytesSync(8)))
        throw new Error("Tile pack is not a PMTiles v3 file.");
    } finally {
      h.close();
    }
  } else {
    searchIndexSchema.parse(JSON.parse(file.textSync()));
  }
}

/**
 * Downloads a region into a staging folder, checks every file's size, sha256 and format
 * against the manifest, then swaps it in. Any failure (network, cancel, corrupt file)
 * deletes only the staging folder: an installed pack stays usable (GEO-002).
 * Progress: downloading is 0–0.9, verifying 0.9–1.
 */
export async function downloadPack(
  region: OfflineRegionDef,
  manifest: PackManifest,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
) {
  const problem = manifestProblem(manifest);
  if (problem) throw new Error(problem);
  const need = OFFLINE_PACK_FILES.reduce((a, n) => a + manifest.files[n].bytes, 0);
  const free = freeBytes();
  if (free != null && free < need * 1.2)
    throw new Error("Not enough free storage for this offline region.");
  const parent = root();
  if (!parent.exists) parent.create({ intermediates: true, idempotent: true });
  recoverInterruptedSwap(region.id);
  const staging = sibling(stagingName(region.id));
  deleteDir(staging);
  staging.create({ intermediates: true, idempotent: true });
  try {
    let done = 0;
    for (const name of OFFLINE_PACK_FILES) {
      const bytes = manifest.files[name].bytes;
      await File.downloadFileAsync(
        packFileUrl(packBaseUrl(), region.id, name, manifest),
        new File(staging, name),
        {
          idempotent: true,
          signal,
          onProgress: (p) =>
            onProgress(0.9 * Math.min(1, (done + p.bytesWritten) / need)),
        },
      );
      if (new File(staging, name).size !== bytes)
        throw new Error(`Download of ${name} was incomplete. Try again.`);
      done += bytes;
    }
    let hashed = 0;
    for (const name of OFFLINE_PACK_FILES) {
      const got = new File(staging, name);
      const sha = await sha256OfFile(got, signal, (n) => {
        hashed += n;
        onProgress(0.9 + 0.1 * Math.min(1, hashed / need));
      });
      if (sha !== manifest.files[name].sha256)
        throw new Error(`Downloaded ${name} is damaged (checksum mismatch). Try again.`);
      checkFormat(name, got);
    }
    await downloadShellInto(new Directory(staging, "shell"), signal);
    if (signal?.aborted) throw new Error("Download cancelled.");
    const m = new File(staging, "manifest.json");
    m.create();
    m.writeSync(JSON.stringify(manifest));
    if (!readManifestIn(staging))
      throw new Error("Offline pack could not be saved. Try again.");
    swapIn(region.id);
  } catch (e) {
    try {
      deleteDir(sibling(stagingName(region.id)));
    } catch {
      /* best effort; the next download clears it */
    }
    throw e;
  }
  onProgress(1);
}

/** old → <id>.old, staging → <id>, then drop the old one. Each step is a rename. */
function swapIn(id: string) {
  const live = regionDir(id);
  const old = sibling(backupName(id));
  deleteDir(old);
  if (live.exists) live.rename(backupName(id));
  sibling(stagingName(id)).rename(id);
  deleteDir(sibling(backupName(id)));
}

export function removePack(id: string) {
  for (const d of [regionDir(id), sibling(stagingName(id)), sibling(backupName(id))])
    deleteDir(d);
  const r = root();
  if (r.exists && r.list().length === 0) r.delete();
}

export async function loadSearchIndex(id: string): Promise<OfflineSearchIndex> {
  return searchIndexSchema.parse(
    JSON.parse(await new File(regionDir(id), "search.json").text()),
  );
}

export async function loadOfflineMapHtml(region: OfflineRegionDef) {
  try {
    recoverShell(region.id);
  } catch {
    /* read whatever shell is there */
  }
  const dir = shellDir(region.id);
  const read = (name: string) => new File(dir, name).text();
  const [doc, ...assets] = await Promise.all([
    read("map.html"),
    ...OFFLINE_SHELL_ASSETS.map(read),
  ]);
  const record = Object.fromEntries(
    OFFLINE_SHELL_ASSETS.map((a, i) => [a, assets[i]]),
  ) as Record<(typeof OFFLINE_SHELL_ASSETS)[number], string>;
  return buildOfflineMapHtml(doc, record, {
    maxZoom: region.maxZoom,
    bbox: region.bbox,
  });
}

function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + 0x8000)),
    );
  return btoa(s);
}

/** Random-access reader over the on-device PMTiles file, used by the map bridge. */
export function openTileReader(id: string) {
  const file = new File(regionDir(id), "tiles.pmtiles");
  const size = file.size;
  let handle: FileHandle | null = file.open();
  return {
    read(offset: number, length: number) {
      if (!handle) throw new Error("Tile reader closed.");
      if (offset < 0 || offset >= size) return "";
      handle.offset = offset;
      return toBase64(handle.readBytesSync(Math.min(length, size - offset)));
    },
    close() {
      handle?.close();
      handle = null;
    },
  };
}
export type TileReader = ReturnType<typeof openTileReader>;
