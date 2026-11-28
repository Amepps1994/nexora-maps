# V5 device validation checklist

Derived from [docs/DEVICE_TEST_PLAN.md](../../DEVICE_TEST_PLAN.md). Fill one copy per build. Passenger-operated or
closed-area tests only; emulator results never count as road readiness.

Build: EAS id `__________` · version `_____` (code `__`) · commit `__________` · APK sha256 `__________`
CI run on that commit: `__________` (must be success before install)
Tester `______` · date `______` · device/OS `______` · emulator or physical `______` · network `______`

| Row | Steps (short) | Expected | Actual | Status |
|---|---|---|---|---|
| SDK58-1 | Cold start | Full map UI, no red screen | | |
| SDK58-2 | Pan, pin, route; retry after server wake | Pin and route shown | | |
| SDK58-3 | Download London pack, go offline, open map | Verified install, tiles render | | |
| SDK58-4 | Live guidance with GPS feed, lock screen | Voice, lock-screen card updates and clears on arrival | | |
| SDK58-5 | Android Auto DHU | Car screen with manoeuvre icons | | |
| About | Settings > About | Shows the real version and commit, not "v0.1" (V5-UX-02) | | |
| N-1 | Cold start away from London, location granted | Nearby around the device | | |
| N-2 | Overpass off on a test server | LocationIQ results with their own credit, or an error | | |
| N-3 | Pick a place before nearby results arrive | Route spinner stays; place not replaced | | |
| N-4 | Location denied | Results labelled with their area | | |
| S-1 | Start 5 km from route origin | "Route from your location" offered | | |
| M-1..M-5 | 3D framing, pan pause, loop, tiles blocked, repeated toggles | As in DEVICE_TEST_PLAN | | |
| LG-1 | First live start | Acknowledgement + road-use notice; "Head west on Euston Road" | | |
| LG-2 | Deny / permanently deny location | Toast, stays in preview, no simulation offered | | |
| LG-3 | Follow route | Distance/ETA fall; prompts at right distances | | |
| LG-4 | Detour | One "Off route" after 3 fixes; new route | | |
| LG-5 | GPS off 10 s | "Weak GPS signal"; no off-route | | |
| LG-6 | Voice toggle | Silences and restores | | |
| LG-7 | Arrival | Ends, watch stops, trip saved | | |
| LG-8 | Phone call / other audio | No crash; ducking recorded | | |
| LG-9 | Background mid-route | Stops updating; catches up on return | | |
| LG-10 | iOS silent switch | BLOCKED: no iOS build | | BLOCKED |
| R-5 | TalkBack on a live trip | Each step announced once; step list readable | | |
| R-8 | `aapt dump permissions` | No RECORD_AUDIO | | |
| R-11 | DHU + lock screen on mock trip | All show the next turn | | |
| Offline-int | Kill the app during a shell refresh, relaunch | Offline map still opens (V5-OFF-01) | | |
| Offline-del | Delete a region while it downloads | No files left, no stale map (V5-OFF-03) | | |
| Perm-dump | `adb shell dumpsys package <id> | grep permission` | Location, notifications only as expected | | |

## Getting GPS into the app on the emulator

On 1.3.2 the Extended controls route player did not reach the fused provider (SDK58-4 partial). Try, in order: open the
app first so it is requesting updates, then start the route player; or send fixes with `adb emu geo fix <lon> <lat>`
in a loop; or use a physical phone as a passenger. Record which method was used in the "network"/notes field.
