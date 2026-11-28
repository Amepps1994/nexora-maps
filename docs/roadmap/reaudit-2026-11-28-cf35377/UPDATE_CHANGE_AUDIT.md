# V5 update change audit: 05eeaca → cf35377

## Repository state

- Branch `main`, HEAD `cf3537777b3f4f7a879244cc4c6118bbaf6727cc` (2026-11-28 18:14:34 UTC), equal to `origin/main`.
  The local folder was already up to date (`git merge --ff-only origin/main` → "Already up to date").
- Working tree clean at audit start. Local branches kept untouched: `wip/local-snap`, `release/1.3.0`,
  `release/1.3.2`, `fix/launch-location-prompt`, `claude/project-thread-2dxedb`, `-gsieh1`, `-j3yoa4`.
- `app.config.ts` version 1.3.2; `package.json` `app-template` 1.0.0; Expo SDK 58 (React Native 0.88, React 19.3).
- No `CLAUDE.md` or `AGENTS.md` in the repository.
- History is complete locally (no shallow clone); `aa06b2c` named by the prompt is not on `main`, its content landed as
  `e1c7a98` (squash of PR #28).

## Commits

`git log --oneline 05eeaca..cf35377` (11 commits; diff `--ignore-cr-at-eol`: 50 files, +8149 / −4052, most of it
`pnpm-lock.yaml` and the V4 audit docs):

| Commit | PR | Change | Tests touched |
|---|---|---|---|
| 7beb9b5 | #21 | V4 audit docs | – |
| a98c5cb | #23 | WS-K: build commit in `extra.commit`, `requireCommit`, device plan refresh, Windows lifecycle tests, evidence folder | release-config, server-lifecycle |
| 34ccf7f | #24 | WS-G: places limiter before cache, single-flight, shared LocationIQ budget, radius, dedup, render knobs | nexora-places (+319) |
| c80c980 | #22 | WS-J: pack sha256 on server and client, streamed yielding hash, staging swap, hash-versioned URLs | nexora-offline (+310) |
| bd691a0 | #25 | WS-H: nearby anchor from location on launch, controllers module, start check, route from location | nexora-nearby-anchor (+278), nexora-live-start (+102) |
| cd39434 | #27 | Expo SDK 57 patch bumps | – |
| 75effad | #26 | WS-I: 3D framing, pan pause, matched-segment heading, fallbacks, OpenFreeMap flat map | map3d-runtime (+375, new), nexora-map-view (+139) |
| e1c7a98 | #28 | 1.3.0 version bump | – |
| 58a146b | #29 | No Location Accuracy dialog on the launch fix; 1.3.1 | nexora-nearby-anchor |
| 732a731 | #30 | Expo SDK 58 upgrade | nexora-offline (4 lines) |
| cf35377 | #31 | 1.3.2 version bump | – |

## Code versus docs

- Code matches the V4 packet descriptions for WS-G, WS-H, WS-I, WS-J and WS-K (spot-checked in source, and the related
  tests pass in CI). Details per item in [ROADMAP_RECONCILIATION.md](ROADMAP_RECONCILIATION.md).
- `docs/DEVICE_TEST_PLAN.md` lags: it still lists 1.3.0 as "Not built yet" and has no rows for builds 7, 8 or 9;
  SDK58 rows say "Not run" although the tester has since run three of them (DOC-003).
- `docs/RELEASE.md` matches the process used for builds 7–9 except the CI-before-build ordering and sha256 (V5-REL-02).

## Capabilities added or removed

- Added: location-anchored nearby on launch; "Route from your location" at Start; OpenFreeMap online flat map;
  3D camera pause/recenter; verified offline packs; build commit shown in Settings.
- Removed: raster tiles from `tile.openstreetmap.org` for the online map (still used by the Leaflet fallback).
- No new provider, no new permission, no account or cloud feature.

## Tests

722 tests in 27 files at HEAD (CI). V4 audit counted 647, so 75 tests were added, mainly places, offline, nearby
anchor, live start and the new browser runtime suite.
