# NEXORA Maps: what data goes where

<!-- Generated from shared/nexora/data-flows.ts by `npx tsx scripts/gen-privacy-disclosure.ts`. Do not edit by hand. -->

This is the factual data-flow statement behind the in-app privacy screen. It is not a
finished privacy policy: the owner decisions at the end are still open.

## Outside services

| Feature | Recipient | Contacted by | What it receives | What it does not receive |
| --- | --- | --- | --- | --- |
| Search, routes, nearby places, London disruptions, map pages and offline map downloads | NEXORA API, hosted on Render (`nexora-api-cfoh.onrender.com`) | Your device | Your device's IP address and the request itself: search text, the coordinates of every route point, or the point you browse nearby places around. | No account, name, contact details or GPS history. NEXORA's own logs never record search text or coordinates; what Render's platform logs keep is an open owner decision. |
| Viewing the online map (2D and 3D) | OpenFreeMap (`tiles.openfreemap.org`) | Your device | Your device's IP address and which map tiles you view, which reveals the area on screen. | No GPS position, route or search text. |
| Viewing the map when the vector map cannot load (fallback only) | OpenStreetMap Foundation tile servers (`tile.openstreetmap.org`) | Your device | Your device's IP address and which map tiles you view, which reveals the area on screen. The NEXORA API's address is sent as the referrer, as the OpenStreetMap tile policy asks. | No GPS position, route or search text. Offline maps never use these servers. |
| Place and address search | LocationIQ (Unwired Labs) (`eu1.locationiq.com`) | NEXORA API | The text you search for, with a fixed Greater London bias. | Not your IP address or your position: the NEXORA API makes the call. |
| Planning a route, and rerouting during live guidance | FOSSGIS OSRM routing servers (`routing.openstreetmap.de`) | NEXORA API | The coordinates of the start, every intermediate stop and the destination, and the travel mode. When the start is "My location", or when live guidance reroutes, the start is your current GPS position. Cycling routes may also look up the nearest path to the start and destination. | Not your IP address and not your GPS track, only the points of the route asked for. FOSSGIS says it keeps routing requests in its server logs. |
| Nearby places | Overpass API servers, then LocationIQ only when Overpass is unavailable (`overpass-api.de`, `overpass.private.coffee`, `eu1.locationiq.com`) | NEXORA API | A point rounded to a cache cell about 550 m across around where you browse, and the category you picked. | Not your IP address and not your exact position. |
| Live London disruptions layer | Transport for London Unified API (`api.tfl.gov.uk`) | NEXORA API | A request for the London-wide disruption list. | Nothing about you or your position. |

Each operator publishes its own privacy policy and usage terms:

- NEXORA API, hosted on Render: https://render.com/privacy
- OpenFreeMap: https://openfreemap.org
- OpenStreetMap Foundation tile servers: https://osmfoundation.org/wiki/Privacy_Policy
- LocationIQ (Unwired Labs): https://locationiq.com
- FOSSGIS OSRM routing servers: https://routing.openstreetmap.de
- Overpass API servers, then LocationIQ only when Overpass is unavailable: https://overpass-api.de
- Transport for London Unified API: https://tfl.gov.uk

## On this device

- Saved places, Home and Work, preferences and demo reports are stored only on this device.
- Trip history is off by default. When on, it keeps completed trips on this device; no GPS trace is saved.
- Your live position is held in memory during a trip and is not stored or uploaded as a track.
- Offline map regions are stored on this device and searched there.
- Android cloud backup and device-to-device transfer exclude NEXORA's data. Use Export to move it.

## Open owner decisions

- [ ] Data controller name and postal address: _to be decided by the owner_
- [ ] Privacy contact (email or form) and support channel: _to be decided by the owner_
- [ ] Retention periods for any server-side logs, including Render platform logs: _to be decided by the owner_
- [ ] Lawful basis wording and DPIA sign-off: _to be decided by the owner_
- [ ] Whether the guidance card may show turn text on a locked screen (unchanged for now): _to be decided by the owner_
