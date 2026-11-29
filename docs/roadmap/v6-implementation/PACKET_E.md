# V6 Packet E: native session and guest data

Baseline: `65ab9cf` (main, app 1.4.0). Implements V6-NOTIF-01, V6-DELETE-01, V6-DATA-01 and
V6-CAR-01 from the V6 audit brief (28 Nov 2026). Original V6 audit files are not edited here.

## V6-NOTIF-01: no stale lock-screen card

- `lib/car/lock-screen-card.ts`: callers state the wanted card (`want(card | null)`); one serial
  worker reconciles it and re-reads the wish after every await (permission read, schedule,
  dismiss). A dismiss is ordered after any schedule in flight; a wish that changed mid-schedule
  is replaced or dismissed. The first idle reconcile also removes a card left by a previous process.
- `lib/car/lock-screen-guidance.ts` routes every show/clear through it.
- Tests: delayed permission then end, delayed schedule then end, rapid next session, instruction
  change mid-schedule, foreground return, denied permission, failed dismiss retried.
- Not changed: channel visibility stays PUBLIC; the live card already shows only "Guidance paused"
  plus the last instruction. Whether that is acceptable on a locked screen is an owner privacy
  decision. Notification persistence on a real device remains a device test.

## V6-DATA-01: versioned, bounded guest data

- `lib/guest-store.ts`: schema version 2 (same key, `nexora-local-guest-v1`, so installs keep data),
  migration from the unversioned 1.x layout, per-record validation, bounds (500 saved places,
  50 trips, 200 demo reports, 2 MB stored text).
- Malformed, damaged, oversized or newer-version data: known valid fields are loaded, and the
  original text is copied to `nexora-local-guest-v1.recovery` before anything can overwrite it
  (an earlier copy is never replaced). If that copy cannot be written, the app does not save.
- A failed read no longer enables saving (before, the next change overwrote unseen data with defaults).
- Export is versioned: `format: "nexora-local-guest-export"`, `formatVersion: 2`.
- Disabled-history semantics unchanged: trips are only recorded while History is on.

## V6-DELETE-01: truthful, retryable delete

- `guestStore.delete()` waits for writes in flight, drops writes queued before it or made during it,
  removes the record and its recovery copy, and confirms both are gone, else throws.
- `clearData()` stops guidance and location first, then awaits the delete; on failure nothing on
  screen is reset and it returns false. The Privacy panel keeps the confirm open with "Deleting…"
  and then "Try deleting again" on failure.
- Not deleted (separate features with their own controls): offline map packs and the
  prefer-offline setting, traffic-layer setting, live-guidance acknowledgement. Exported files and
  provider request logs are not erased, and the confirmation says so.

## V6-CAR-01: bounded geometry

- `shared/nexora/route-limits.ts`: loop-based bounds/min/max, declared limits (8 MB provider reply,
  100k vertices, 5k steps, 10 legs), and an iterative Douglas-Peucker display simplifier (5 m error
  budget, at most 1,500 points; tolerance doubles only if needed to meet the point cap).
- Car overview simplifies once per route and no longer spreads coordinates into `Math.min/max`.
- OSRM schema enforces the limits; provider replies are read with a byte cap
  (`server/nexora/bounded-json.ts`); the client drops over-limit routes and reroute candidates.
- `shared/nexora/domain.ts` still uses `Math.min(...)` over route *counts* (at most 8), which is
  not a size risk. The 500k-vertex test proves the loops on Node only; no Hermes threshold is claimed.

## Checks (cloud, Node 22.23.5 / pnpm 9.12.0, frozen lockfile)

- `pnpm check` pass, `pnpm lint` pass, `pnpm build` pass.
- `pnpm test` with `NEXORA_REQUIRE_BROWSER=1` and Chromium: 796 tests in 30 files, all passing
  after the reroute fixture was given real geometry.
- No device, emulator, DHU or EAS build was run.
