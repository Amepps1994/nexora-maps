import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  clearSentCommand,
  type MapCommand,
  type MapCommandAction,
} from "@/shared/nexora/map-bridge";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { Linking } from "react-native";
import {
  api,
  ApiError,
  friendlyApiError,
  useServerState,
  ROUTE_TIMEOUT_MS,
  SEARCH_TIMEOUT_MS,
} from "@/lib/nexora-api";
import {
  anchorCell,
  createLatestOnly,
  createRerouteController,
  freshFix,
  idleCarGuidance,
  launchFix,
  MalformedPlacesReply,
  nearbyAnchor as pickNearbyAnchor,
  nearbyPath,
  parsePlacesReply,
  startCheck,
  type DeviceFix,
  type LaunchLocationApi,
  type NearbyStatus,
} from "@/lib/nexora-controllers";
import { buildCarGuidance } from "@/shared/nexora/car-guidance";
import {
  createGuestStore,
  GUEST_LIMITS,
  GuestCapacityError,
  guestExport,
  toggleSavedPlace,
} from "@/lib/guest-store";
import { routeWithinLimits } from "@/shared/nexora/route-limits";
import { DEV_TOOLS } from "@/lib/dev-tools";
import { liveStartMessage } from "@/components/nexora/screen-logic";
import { onCarCommand, publishCarGuidance } from "@/lib/car/guidance-bus";
import type { Coord, Place, Route, Incident } from "@/shared/nexora/domain";
import {
  scoreRoutes,
  validateCoord,
  rerouteDecision,
} from "@/shared/nexora/domain";
import { sessionReducer, playbackAt } from "@/shared/nexora/session";
import {
  say,
  useLiveGuidance,
  useSpokenGuidance,
} from "@/hooks/use-live-guidance";
import { DEMO_PLACES, syntheticItinerary } from "@/shared/nexora/fixtures";
import {
  PLACES_ATTRIBUTION,
  PLACE_CATEGORIES,
  type PlaceCategory,
} from "@/shared/nexora/places";
import { normaliseMapView, type MapView } from "@/shared/nexora/map-view";
import {
  mergeLocalMatches,
  offlineSearchFirst,
} from "@/shared/nexora/offline";
import { useOfflineSearch } from "@/hooks/use-offline-regions";
import {
  placeSet,
  searchSet,
  sheetPlacesCredit,
  type PlaceSet,
} from "@/lib/places-credit";
import {
  addStop,
  checkItinerary,
  moveStop,
  removeStop,
  type Avoidance,
  type ScheduleKind,
} from "@/shared/nexora/itinerary";
import {
  ROUTING_PROFILES,
  mergeHealth,
  providerHealthSummary,
  type HealthMap,
  type LocationPermission,
} from "@/shared/nexora/status";

export type Panel =
  | null
  | "search"
  | "place"
  | "routes"
  | "layers"
  | "providers"
  | "privacy"
  | "report"
  | "review"
  | "export"
  | "onboard";
export type Preferences = {
  dark: boolean;
  metric: boolean;
  reducedMotion: boolean;
  history: boolean;
  routeMode: "automatic" | "ask" | "locked";
  onboardingSeen: boolean;
  /** MAP-3D: flat map or tilted 3D buildings. */
  mapView: MapView;
};
type Trip = {
  id: string;
  origin: string;
  destination: string;
  distanceM: number;
  durationS: number;
  completedAt: string;
  /** false only for trips guided by live device GPS. */
  simulated: boolean;
};
/** Guest data persistence: versioned, bounded, ordered writes, truthful delete (lib/guest-store). */
const guestStore = createGuestStore(AsyncStorage);
/** expo-location, as the pure launch/start helpers in lib/nexora-controllers.ts see it. */
const locationApi = Location as unknown as LaunchLocationApi;
const IDLE_NEARBY: NearbyStatus = { state: "idle", at: null, area: "" };
/** The route origin for a device position. */
function deviceOrigin(fix: DeviceFix, how: string): Place {
  return {
    id: "device-position",
    name: "Current device location",
    subtitle: `Accuracy ±${Math.round(fix.accuracyM || 0)} m · ${how}`,
    coordinate: fix.coord,
    category: "location",
    source: "Device GPS",
  };
}
const defaultPrefs: Preferences = {
  dark: false,
  metric: false,
  reducedMotion: false,
  history: false,
  routeMode: "locked",
  onboardingSeen: false,
  mapView: "2d",
};
export function useNexora() {
  // V6-QA-01: React Compiler (app.config.ts experiments.reactCompiler) has always skipped this
  // hook, because it uses patterns the compiler cannot prove safe: latest-value refs written
  // during render, a mount effect that calls functions declared further down, and effects that
  // set state in response to an external stream (GPS, offline index, the open panel). Opting
  // out says so explicitly, so the runtime stays exactly as tested on devices. Each such line
  // below carries its own reasoned eslint-disable; new code here should not add more.
  "use no memo";
  const [prefs, setPrefs] = useState(defaultPrefs);
  const [saved, setSaved] = useState<Place[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [reports, setReports] = useState<Incident[]>([]);
  const [home, setHome] = useState<Place | null>(null);
  const [work, setWork] = useState<Place | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [tab, setTab] = useState("Home");
  const [panel, setPanel] = useState<Panel>(null);
  const [query, setQuery] = useState("");
  const [searchFor, setSearchFor] = useState<
    "destination" | "origin" | "home" | "work" | "stop"
  >("destination");
  /** Search sheet list with its places credit, set together (V5-POI-01). */
  const [searchList, setSearchList] = useState<PlaceSet<Place> | null>(null);
  const searchResults = searchList?.places ?? null;
  /** Address search results and cleared lists carry no places credit. */
  /**
   * V6-OFF-01: the offline index epoch the results on screen came from, or null when
   * they did not come from the offline index. A delete or replacement of a pack bumps
   * the epoch and drops them (see the effect below).
   */
  const [offlineResultsEpoch, setOfflineResultsEpoch] = useState<number | null>(
    null,
  );
  const setSearchResults = (places: Place[] | null) => {
    setOfflineResultsEpoch(null);
    setSearchList(searchSet(places));
  };
  const [origin, setOrigin] = useState<Place>(DEMO_PLACES[0]);
  const [destination, setDestination] = useState<Place | null>(null);
  const [stops, setStops] = useState<Place[]>([]);
  const [avoid, setAvoid] = useState<Avoidance[]>([]);
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>("now");
  const [scheduleTime, setScheduleTime] = useState("");
  const [mode, setMode] = useState<"driving" | "walking" | "cycling">(
    "driving",
  );
  const [preference, setPreference] = useState<"fastest" | "relaxed">(
    "fastest",
  );
  const [routes, setRoutes] = useState<Route[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [state, setState] = useReducer(sessionReducer, "idle");
  const requestGeneration = useRef(0);
  const locationGeneration = useRef(0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [guidanceSource, setGuidanceSource] = useState<"simulation" | "live">(
    "live",
  );
  const [tripSeq, setTripSeq] = useState(0);
  const [event, setEvent] = useState("");
  const [online, setOnline] = useState(true);
  const [gps, setGps] = useState<Coord | undefined>();
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [permission, setPermission] =
    useState<LocationPermission>("undetermined");
  const [locationFixAt, setLocationFixAt] = useState<string | null>(null);
  const [deviceHealth, setDeviceHealth] = useState<HealthMap>({});
  const [providerRefreshing, setProviderRefreshing] = useState(false);
  const [center, setCenter] = useState<Coord | undefined>();
  /** Name of the place the map was last centred on, for the nearby area label. */
  const [centerLabel, setCenterLabel] = useState<string | null>(null);
  /**
   * The last device position seen (Locate, launch, or live guidance). Memory only;
   * it outlives end() and reset() so nearby does not jump to a demo point (V4-POI-08).
   */
  const [lastFix, setLastFix] = useState<DeviceFix | null>(null);
  /** Set when Start found the user far from the route start (V4-NAV-01). */
  const [farStart, setFarStart] = useState<{
    distanceM: number;
    fix: DeviceFix;
  } | null>(null);
  /** Bumped by Locate so a late launch fix cannot overwrite it. */
  const launchGeneration = useRef(0);
  // V6-MAP-02: one-time map command; each tap gets a new id and the map clears it once sent.
  const [mapCommand, setMapCommand] = useState<MapCommand | null>(null);
  const mapCommandSeq = useRef(0);
  const [capabilities, setCapabilities] = useState<any>(null);
  // "waking" while the free Render server boots (about 50 s after 15 min idle).
  const serverState = useServerState();
  const capabilitiesLoading = useRef<Promise<void> | null>(null);
  /** Load capabilities with backoff; shared while one load is in flight. */
  function loadCapabilities() {
    if (capabilitiesLoading.current) return capabilitiesLoading.current;
    const load = api
      .capabilities()
      .then(setCapabilities)
      .catch(() => {
        /* the search panel retries when opened; local search still works */
      })
      .finally(() => {
        capabilitiesLoading.current = null;
      });
    capabilitiesLoading.current = load;
    return load;
  }
  /** Only the newest live search may report back (BUG-006). */
  const searchRef = useRef<ReturnType<typeof createLatestOnly> | null>(null);
  searchRef.current ??= createLatestOnly();
  const search = searchRef.current;
  /** Drop any in-flight live search so a slow reply cannot overwrite newer state. */
  function cancelSearch() {
    search.cancel();
  }
  /** Reroute requests and the visited-stop offset of the current trip (BUG-002). */
  const rerouteRef = useRef<ReturnType<
    typeof createRerouteController<Place, Route>
  > | null>(null);
  rerouteRef.current ??= createRerouteController<Place, Route>(api);
  const reroute = rerouteRef.current;
  const tripRecorded = useRef(false);
  // Live nearby places (OpenStreetMap via the server's Overpass route).
  const [browsing, setBrowsing] = useState<PlaceCategory | null>(null);
  /** Home highlights with their own credit, set together (V5-POI-01). */
  const [highlightList, setHighlights] = useState<PlaceSet<Place> | null>(
    null,
  );
  const highlights = highlightList?.places ?? null;
  /** Home highlights: what they are, where, and how fresh (V4-POI-06). */
  const [nearby, setNearby] = useState<NearbyStatus>(IDLE_NEARBY);
  /** The category list in the search sheet. */
  const [browseStatus, setBrowseStatus] = useState<NearbyStatus>(IDLE_NEARBY);
  /** Nearby has its own spinner so a late reply cannot clear a route's (V4-POI-07). */
  const [nearbyBusy, setNearbyBusy] = useState(false);
  const highlightsCellRef = useRef<string | null>(null);
  const nearbyRef = useRef<ReturnType<typeof createLatestOnly> | null>(null);
  nearbyRef.current ??= createLatestOnly();
  const nearbyReq = nearbyRef.current;
  /** Saving starts only after a load that is safe to overwrite (V6-DATA-01). */
  const hydratedRef = useRef(false);
  useEffect(() => {
    guestStore
      .load()
      .then(({ data, status, canSave }) => {
        if (status !== "empty") {
          setPrefs({
            ...defaultPrefs,
            ...(data.prefs as Partial<Preferences>),
            mapView: normaliseMapView(data.prefs.mapView),
          });
          setSaved(data.saved);
          setTrips(data.trips);
          setReports(data.reports as Incident[]);
          setHome(data.home);
          setWork(data.work);
        }
        if (!canSave)
          setToast("Local data could not be backed up, so changes will not be saved.");
        else if (status === "malformed")
          setToast("Saved local data could not be read. A copy was kept on this device.");
        else if (status === "recovered" || status === "future")
          setToast("Some saved local data could not be read. A copy was kept on this device.");
        hydratedRef.current = canSave;
      })
      // A failed read must not let the next save replace data we could not see.
      .catch(() => setToast("Local data could not be loaded. Changes will not be saved."))
      .finally(() => setHydrated(true));
    // Start waking the server at once, then load capabilities with backoff (BUG-001).
    // The client turns synchronous fetch throws (e.g. "Invalid URL" when the API base
    // URL is empty on native) into rejections, so neither can crash the app on launch.
    api.warmUp().catch(() => {});
    // loadCapabilities() never rejects: it catches inside and the search panel retries.
    void loadCapabilities();
    // eslint-disable-next-line react-hooks/immutability -- function declarations are hoisted; this mount effect runs after render, and moving it would reorder the launch effects
    locateOnLaunch();
    return () => cancelSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!hydratedRef.current) return;
    guestStore
      .save({ prefs, saved, trips, reports, home, work })
      .catch((e) =>
        setToast(
          e instanceof GuestCapacityError && e.reason === "saved"
            ? `Local changes could not be saved: more than ${GUEST_LIMITS.saved} saved places.`
            : e instanceof GuestCapacityError
              ? "Local changes could not be saved: local data is too large."
              : "Local changes could not be saved.",
        ),
      );
  }, [prefs, saved, trips, reports, home, work, hydrated]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(timer);
  }, [toast]);
  const ranked = useMemo(
    () => scoreRoutes(routes, preference),
    [routes, preference],
  );
  const route = ranked.find((r) => r.id === selectedId) || ranked[0];
  const active = ["navigating", "degraded", "offline", "rerouting"].includes(
    state,
  );
  const moving = active && !paused;
  const isLive = active && guidanceSource === "live";
  const live = useLiveGuidance({
    route,
    mode,
    routeMode: prefs.routeMode,
    requestReroute: async (from, passed) => {
      // Visited-stop offset (BUG-002) and the state-aware timeout (BUG-007, BUG-013)
      // live in lib/nexora-controllers.ts, where they are tested.
      const candidates = await reroute.request(
        { destination: destination?.coordinate, stops, mode, avoid },
        from,
        passed,
      );
      if (!candidates.length) return null;
      return scoreRoutes(candidates, preference)[0] ?? null;
    },
    applyReroute: (next) => {
      reroute.apply();
      setRoutes([next]);
      setSelectedId(next.id);
    },
    speak: (text) => {
      if (!muted) say(text);
    },
    // Live GPS drives progress and the navigation state; the timer below is simulation only.
    onUpdate: ({ status, progress: fraction }) => {
      if (status === "arrived") {
        setProgress(1);
        return;
      }
      if (fraction !== null) setProgress(fraction);
      if (status === "weak-signal") setState("degraded");
      else if (status === "rerouting") setState("rerouting");
      else if (status === "on-route" || status === "off-route")
        setState("navigating");
      else if (status === "error" || status === "denied") {
        setState("degraded");
        setToast(
          "Location stopped. Guidance paused; stop safely before changing settings.",
        );
      }
    },
  });
  const stopLive = live.stop;
  // Keep the newest live position as the last fix, so nearby and the next origin
  // follow the user to where the trip ended.
  const livePosition = isLive ? live.position : undefined;
  useEffect(() => {
    if (livePosition && validateCoord(livePosition))
      // eslint-disable-next-line react-hooks/set-state-in-effect -- records a timestamped fix from the external GPS stream
      setLastFix({ coord: livePosition, at: Date.now(), accuracyM: live.accuracyM });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePosition?.[0], livePosition?.[1]]);
  const lastFixRef = useRef(lastFix);
  // eslint-disable-next-line react-hooks/refs -- latest-value ref, read only by callbacks after commit ("use no memo" above)
  lastFixRef.current = lastFix;
  useSpokenGuidance({
    route,
    progress: !active
      ? null
      : isLive
        ? live.alongM === null
          ? null
          : live.progress
        : progress,
    mode,
    metric: prefs.metric,
    enabled: !muted && active,
    tripKey: `${guidanceSource}:${tripSeq}`,
  });
  useEffect(() => {
    if (
      !active ||
      guidanceSource === "live" ||
      paused ||
      state === "degraded" ||
      state === "offline" ||
      state === "rerouting"
    )
      return;
    const timer = setInterval(
      () => setProgress((p) => Math.min(1, p + 0.012)),
      prefs.reducedMotion ? 1200 : 700,
    );
    return () => clearInterval(timer);
  }, [active, guidanceSource, paused, state, prefs.reducedMotion]);
  useEffect(() => {
    if (progress < 1 || !active) return;
    stopLive();
    setState("arrived");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the arrival transition: runs once when playback or live progress reaches the end, with stopLive and the trip record
    setEvent("");
    setGps(undefined);
    setCenter((c) => lastFixRef.current?.coord ?? c);
    if (prefs.history && !tripRecorded.current && route && destination) {
      tripRecorded.current = true;
      setTrips((t) =>
        [
          {
            id: String(Date.now()),
            origin: origin.name,
            destination: destination.name,
            distanceM: route.distanceM,
            durationS: route.durationS,
            completedAt: new Date().toISOString(),
            simulated: guidanceSource !== "live",
          },
          ...t,
        ].slice(0, 50),
      );
    }
  }, [progress, active, prefs.history, route, destination, origin.name, guidanceSource, stopLive]);
  const playback = useMemo(
    () => (route ? playbackAt(route, progress) : null),
    [route, progress],
  );
  const position = isLive
    ? live.position
    : active && state !== "degraded"
      ? playback?.position
      : undefined;
  const step = isLive ? live.step : playback?.step;
  // V6-OFF-01: on-device search over installed offline packs. No provider request.
  const offlineSearch = useOfflineSearch();
  const searchNear = gps ?? lastFix?.coord ?? center;
  // Rank by distance to a ~1 km cell, so GPS updates do not rescan the index.
  const nearKey = searchNear
    ? `${searchNear[0].toFixed(2)},${searchNear[1].toFixed(2)}`
    : "";
  const offlineNear = useMemo<Coord | undefined>(
    () => (nearKey ? (nearKey.split(",").map(Number) as Coord) : undefined),
    [nearKey],
  );
  const searchOfflineFirst = offlineSearchFirst({
    indexReady: offlineSearch.ready,
    online,
    preferOffline: offlineSearch.preferOffline,
    serverUnreachable: serverState === "unreachable",
    providerConfigured: Boolean(capabilities?.search?.configured),
  });
  const localResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Instant matches among live places already loaded and in offline packs on the
    // device; Search asks the geocoder (or the offline index, see liveSearch).
    const known = highlights ?? [];
    const result = q
      ? known.filter((p) =>
          `${p.name} ${p.subtitle} ${p.category}`.toLowerCase().includes(q),
        )
      : known;
    const match = query.match(
      /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/,
    );
    if (match) {
      const c: Coord = [Number(match[2]), Number(match[1])];
      if (validateCoord(c))
        return [
          {
            id: "coordinates",
            name: "Entered coordinates",
            subtitle: `${match[1]}, ${match[2]} · latitude, longitude`,
            coordinate: c,
            category: "pin",
            source: "User-entered coordinates",
          },
        ];
    }
    if (!offlineSearch.ready || q.length < 2) return result;
    return mergeLocalMatches(result, offlineSearch.search(query, offlineNear));
    // offlineSearch.epoch: recompute when a pack index loads, is replaced or deleted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, highlights, offlineSearch.ready, offlineSearch.epoch, offlineNear]);
  // Offline results on screen are dropped when their pack index changes (V6-OFF-01).
  useEffect(() => {
    if (offlineResultsEpoch !== null && offlineResultsEpoch !== offlineSearch.epoch)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the offline index (an external store) changed under results already on screen
      setSearchResults(null);
  }, [offlineSearch.epoch, offlineResultsEpoch]);
  const results = searchResults || localResults;
  function openSearch(forField: typeof searchFor = "destination") {
    if (active) return;
    cancelSearch();
    setBusy(false);
    // The server may have been asleep at launch: try again now the user wants search.
    if (!capabilities) void loadCapabilities();
    setSearchFor(forField);
    setQuery("");
    setSearchResults(null);
    setBrowsing(null);
    cancelNearby();
    setError("");
    setPanel("search");
  }
  /** Drop any in-flight nearby request and its spinner (V4-POI-07). */
  function cancelNearby() {
    nearbyReq.cancel();
    setNearbyBusy(false);
  }
  /**
   * Where "nearby" means: the device fix, else a recent earlier fix, else the map
   * centre. Never the demo origin (V4-POI-08): with none of them nothing is fetched.
   */
  const anchor = pickNearbyAnchor({ gps, lastFix, center, centerLabel });
  const fetchNearby = (
    category: PlaceCategory,
    at: Coord,
    signal: AbortSignal,
  ) =>
    api
      .json<unknown>(nearbyPath(category, at), {
        signal,
        awakeTimeoutMs: SEARCH_TIMEOUT_MS + 4000,
      })
      // A malformed reply is an error, not "no places" (V4-POI-05).
      .then((body) => parsePlacesReply(body, PLACES_ATTRIBUTION));
  /** Open the search sheet on live places of one category around the user. */
  async function browse(category: PlaceCategory) {
    if (active) return;
    openSearch("destination");
    setBrowsing(category);
    if (!anchor) {
      setSearchResults([]);
      setBrowseStatus({ state: "no-location", at: null, area: "" });
      return;
    }
    const area = anchor.label;
    setBrowseStatus({ state: "loading", at: null, area });
    setNearbyBusy(true);
    await nearbyReq.run(
      (signal) => fetchNearby(category, anchor.coord, signal),
      {
        onResult: (reply) => {
          // Places and their credit in one update: a highlights reply cannot relabel them.
          setSearchList(placeSet(reply));
          setBrowseStatus({
            state: reply.places.length ? "ready" : "empty",
            at: Date.now(),
            area,
          });
        },
        onError: (e) => {
          setBrowseStatus({ state: "error", at: null, area });
          setError(
            e instanceof MalformedPlacesReply
              ? e.message
              : friendlyApiError(
                  e,
                  api.getState(),
                  `${PLACE_CATEGORIES[category].label} nearby are unavailable. Try again.`,
                ),
          );
        },
        // Only the nearby spinner: a route calculation owns `busy` (V4-POI-07).
        onSettled: () => setNearbyBusy(false),
      },
    );
  }
  // Home-screen highlights: refreshed when the anchor moves to another ~1 km cell.
  // A list from another cell is cleared rather than shown as current (V4-POI-06).
  const highlightCell = anchorCell(anchor);
  useEffect(() => {
    if (!online || active) return;
    if (!anchor) {
      highlightsCellRef.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- same effect as the nearby request below: a lost anchor clears the list it fetched
      setHighlights(null);
      setNearby({ state: "no-location", at: null, area: "" });
      return;
    }
    const area = anchor.label;
    const sameCell = highlightsCellRef.current === highlightCell;
    if (!sameCell) setHighlights(null);
    setNearby((prev) => ({
      state: "loading",
      at: sameCell ? prev.at : null,
      area,
    }));
    const controller = new AbortController();
    fetchNearby("highlights", anchor.coord, controller.signal)
      .then((reply) => {
        if (controller.signal.aborted) return;
        highlightsCellRef.current = highlightCell;
        setHighlights(placeSet(reply, 8));
        setNearby({
          state: reply.places.length ? "ready" : "empty",
          at: Date.now(),
          area,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // The chips and search still work; the sheet says the list is old.
        setNearby((prev) => ({ state: "error", at: sameCell ? prev.at : null, area }));
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightCell, online, active]);
  // Closing or leaving the search sheet drops a pending nearby reply (V4-POI-07).
  useEffect(() => {
    if (panel !== "search") cancelNearby();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- leaving the routes sheet drops its pending far-start prompt, together with cancelNearby()
    if (panel !== "routes") setFarStart(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);
  function choosePlace(place: Place, field = searchFor) {
    if (active) return;
    requestGeneration.current += 1;
    locationGeneration.current += 1;
    cancelSearch();
    cancelNearby();
    setBusy(false);
    if (field === "origin") {
      setOrigin(place);
      setRoutes([]);
      setState("idle");
      setPanel(destination ? "routes" : null);
    } else if (field === "stop") {
      try {
        setStops((prev) => addStop(prev, place));
        setRoutes([]);
        setState("idle");
      } catch (e) {
        setToast(e instanceof Error ? e.message : "Stop not added.");
      }
      setPanel("routes");
    } else if (field === "home") {
      setHome(place);
      setPanel(null);
      setToast("Home saved on this device.");
    } else if (field === "work") {
      setWork(place);
      setPanel(null);
      setToast("Work saved on this device.");
    } else {
      setDestination(place);
      setRoutes([]);
      setState("idle");
      setPanel("place");
    }
    setCenter(place.coordinate);
    setCenterLabel(place.name);
    setError("");
  }
  function pin(c: Coord) {
    if (moving || !validateCoord(c)) return;
    setSearchFor("destination");
    choosePlace(
      {
        id: `pin-${c.join(",")}`,
        name: "Dropped pin",
        subtitle: `${c[1].toFixed(5)}, ${c[0].toFixed(5)}`,
        coordinate: c,
        category: "pin",
        source: "User-selected map coordinates",
      },
      "destination",
    );
  }
  // A new query makes any in-flight search stale (BUG-006).
  useEffect(() => {
    if (!search.inFlight()) return;
    cancelSearch();
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  /** Answers Search from the offline index: synchronous, no network (V6-OFF-01). */
  function showOfflineResults() {
    setSearchList(searchSet(offlineSearch.search(query, offlineNear)));
    setOfflineResultsEpoch(offlineSearch.epoch);
  }
  async function liveSearch() {
    if (moving) return;
    nearbyReq.cancel();
    setBrowsing(null);
    setError("");
    if (searchOfflineFirst) {
      cancelSearch();
      setBusy(false);
      showOfflineResults();
      return;
    }
    setBusy(true);
    await search.run(
      (signal) =>
        api.json<{ results: Place[] }>(
          `/api/nexora/search?q=${encodeURIComponent(query)}`,
          // Widens to the wake timeout if the server may be asleep (BUG-013).
          { signal, awakeTimeoutMs: SEARCH_TIMEOUT_MS },
        ),
      {
        onResult: (d) =>
          setSearchResults(Array.isArray(d?.results) ? d.results : []),
        onError: (e) => {
          // No connection: answer from the offline pack if one is installed.
          const noNetwork =
            e instanceof ApiError && (e.kind === "offline" || e.kind === "timeout");
          if (noNetwork && offlineSearch.ready) {
            showOfflineResults();
            setToast("No connection. Showing matches from your offline map.");
            return;
          }
          setError(
            friendlyApiError(e, api.getState(), "Search failed. Try again."),
          );
        },
        onSettled: () => setBusy(false),
      },
    );
  }
  async function calculate(
    useFixture = false,
    selectedMode = mode,
    from: Place = origin,
  ) {
    if (!destination || active || !online) {
      if (!online)
        setError(
          "Offline: new routes require a network connection. Explicit synthetic demo remains available.",
        );
      if (!useFixture) return;
    }
    if (!destination) return;
    cancelSearch();
    cancelNearby();
    setFarStart(null);
    const itinerary = checkItinerary(from, stops, destination);
    if (!itinerary.ok) {
      setPanel("routes");
      setRoutes([]);
      setError(itinerary.reason);
      return;
    }
    const generation = ++requestGeneration.current;
    setPanel("routes");
    setBusy(true);
    setError("");
    setState("planning");
    setRoutes([]);
    try {
      if (useFixture) {
        const next = syntheticItinerary(
          from,
          stops,
          destination,
          selectedMode,
        );
        setRoutes(next);
        setSelectedId(next[0]?.id || "");
      } else {
        // Up to 60 s while the server is waking, 18 s once it is awake (BUG-001).
        const data = await api.json<{ routes?: Route[] }>("/api/nexora/routes", {
          body: {
            origin: from.coordinate,
            destination: destination.coordinate,
            mode: selectedMode,
            ...(stops.length
              ? { stops: stops.map((stop) => stop.coordinate) }
              : {}),
            ...(avoid.length && selectedMode === "driving" ? { avoid } : {}),
          },
          awakeTimeoutMs: ROUTE_TIMEOUT_MS,
        });
        if (generation !== requestGeneration.current) return;
        // V6-CAR-01: drop any route over the declared complexity limits.
        const next = Array.isArray(data.routes)
          ? data.routes.filter(routeWithinLimits)
          : [];
        setRoutes(next);
        setSelectedId(next[0]?.id || "");
      }
      setState("preview");
    } catch (e) {
      if (generation !== requestGeneration.current) return;
      setState("idle");
      setError(friendlyApiError(e, api.getState(), "Route unavailable. Try again."));
    } finally {
      if (generation === requestGeneration.current) setBusy(false);
    }
  }
  /**
   * Start guidance. "live" (the default) follows device GPS; "simulation"
   * replays the route and is a developer tool only (DEV_TOOLS).
   */
  async function start(
    source: "simulation" | "live" = "live",
    opts: { anyway?: boolean } = {},
  ) {
    locationGeneration.current += 1;
    if (!route || busy || state !== "preview") return;
    if (source === "simulation" && !DEV_TOOLS) return;
    setFarStart(null);
    if (source === "live") {
      const result = await live.start();
      if (result !== "ok") {
        if (result !== "error") setPermission(result);
        setToast(liveStartMessage(result));
        if (result === "blocked") Linking.openSettings().catch(() => {});
        return;
      }
      setPermission("granted");
      // V4-NAV-01: a route that starts far from the user (the demo origin, or an
      // origin picked elsewhere) would go straight off-route. Offer to re-plan first.
      if (!opts.anyway) {
        const fix = await freshFix(locationApi, lastFixRef.current, {
          balancedAccuracy: Location.Accuracy.Balanced,
        });
        const check = startCheck(fix, route.geometry[0]);
        if (fix && !check.near) {
          live.stop();
          setLastFix(fix);
          setFarStart({ distanceM: check.distanceM, fix });
          return;
        }
      }
    } else live.stop();
    setGuidanceSource(source);
    reroute.reset();
    setTripSeq((n) => n + 1);
    tripRecorded.current = false;
    setProgress(0);
    setPaused(false);
    setEvent("");
    setState("navigating");
    setPanel(null);
  }
  /** "Route from your location": re-plan from the fix Start found (V4-NAV-01). */
  function routeFromHere() {
    const far = farStart;
    if (!far || active) return;
    setFarStart(null);
    const from = deviceOrigin(far.fix, "at start");
    setOrigin(from);
    setCenter(far.fix.coord);
    // calculate() reports its own failures (setError) and never rejects.
    void calculate(false, mode, from);
  }
  /** Start live guidance on the planned route although it starts elsewhere. */
  function startAnyway() {
    setFarStart(null);
    return start("live", { anyway: true });
  }
  /** After a trip the origin is where the user last was, never the demo point. */
  function originAfterTrip() {
    if (origin.id !== "device-position") return;
    const fix = lastFixRef.current;
    setOrigin(fix ? deviceOrigin(fix, "last known position") : DEMO_PLACES[0]);
  }
  function end() {
    locationGeneration.current += 1;
    live.stop();
    setGpsAccuracy(null);
    originAfterTrip();
    setState("ended");
    setProgress(0);
    setPaused(false);
    setEvent("");
    setPanel(null);
    setGps(undefined);
    setCenter((c) => lastFixRef.current?.coord ?? c);
    setToast(
      guidanceSource === "live"
        ? "Navigation ended. Location is no longer in use."
        : "Simulation ended. Location is no longer active.",
    );
  }
  function reset() {
    live.stop();
    requestGeneration.current += 1;
    locationGeneration.current += 1;
    setGps(undefined);
    setGpsAccuracy(null);
    originAfterTrip();
    setBusy(false);
    cancelNearby();
    setFarStart(null);
    setState("idle");
    setRoutes([]);
    setDestination(null);
    setStops([]);
    setPanel(null);
    setEvent("");
    setProgress(0);
    // Back to where the user last was, not a fixed London point (V4-POI-08).
    const fix = lastFixRef.current;
    if (fix) {
      setCenter(fix.coord);
      setCenterLabel(null);
    }
  }
  /**
   * Launch: with location already allowed, get a recent last-known position and
   * then a fresh fix, without prompting (V4-POI-08). The fix becomes the origin
   * only while the origin is still the demo default.
   */
  function locateOnLaunch() {
    const token = launchGeneration.current;
    const current = () => token === launchGeneration.current;
    launchFix(locationApi, {
      balancedAccuracy: Location.Accuracy.Balanced,
      isCurrent: current,
      onPermission: (p) => setPermission(p),
      onFix: (fix, fresh) => {
        setLastFix(fix);
        setGps(fix.coord);
        setGpsAccuracy(fix.accuracyM ?? null);
        setLocationFixAt(new Date(fix.at).toISOString());
        setCenter((c) => (c && centerLabelRef.current ? c : fix.coord));
        const now = latestRef.current;
        if (
          now.origin.id === DEMO_PLACES[0].id ||
          now.origin.id === "device-position"
        ) {
          if (now.state === "idle" || now.state === "ended" || now.state === "arrived")
            setOrigin(
              deviceOrigin(fix, fresh ? "foreground fix" : "last known position"),
            );
        }
      },
    }).catch(() => {});
  }
  const centerLabelRef = useRef(centerLabel);
  // eslint-disable-next-line react-hooks/refs -- latest-value ref, read only by callbacks after commit ("use no memo" above)
  centerLabelRef.current = centerLabel;
  const latestRef = useRef({ origin, state });
  // eslint-disable-next-line react-hooks/refs -- latest-value ref, read only by callbacks after commit ("use no memo" above)
  latestRef.current = { origin, state };
  /** Reflect the OS permission that already exists, without prompting. */
  function readLocationPermission() {
    Location.getForegroundPermissionsAsync()
      .then((p) =>
        setPermission(
          p.status === "granted"
            ? "granted"
            : p.status === "denied"
              ? p.canAskAgain
                ? "denied"
                : "blocked"
              : "undetermined",
        ),
      )
      .catch(() => {});
  }
  async function locate() {
    if (active) {
      setToast("End navigation before requesting device location.");
      return;
    }
    if (permission === "blocked") {
      // The user may have allowed it in system settings since; re-check before
      // sending them there again.
      const current = await Location.getForegroundPermissionsAsync().catch(
        () => null,
      );
      if (!current || (current.status !== "granted" && !current.canAskAgain)) {
        setToast("Location is blocked for NEXORA. Opening app settings.");
        Linking.openSettings().catch(() => {});
        return;
      }
    }
    const token = ++locationGeneration.current;
    launchGeneration.current += 1;
    setPermission("requesting");
    try {
      const p = await Location.requestForegroundPermissionsAsync();
      if (token !== locationGeneration.current) return;
      if (p.status !== "granted") {
        const blocked = !p.canAskAgain;
        setPermission(blocked ? "blocked" : "denied");
        setToast(
          blocked
            ? "Location is blocked. Allow it in system settings, or search or pin an origin."
            : "Location not allowed. Search or pin an origin manually.",
        );
        return;
      }
      if (!(await Location.hasServicesEnabledAsync().catch(() => true))) {
        if (token !== locationGeneration.current) return;
        setPermission("services-off");
        setToast("Turn on location services, then tap the location button again.");
        return;
      }
      // A cold GPS can take a long time; fall back to the last known position
      // (if recent) rather than leaving the button spinning forever.
      let rejected = false;
      const ask = (options: Location.LocationOptions) =>
        Promise.race([
          Location.getCurrentPositionAsync(options),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 15000)),
        ]).catch(() => {
          rejected = true;
          return null;
        });
      let fix = await ask({ accuracy: Location.Accuracy.Balanced });
      // Android: if the user declines Google's "Location Accuracy" prompt, the request
      // is rejected even though GPS works. Retry once from GPS alone, without the prompt.
      if (!fix && rejected && token === locationGeneration.current)
        fix = await ask({
          accuracy: Location.Accuracy.High,
          mayShowUserSettingsDialog: false,
        });
      const location =
        fix ??
        (await Location.getLastKnownPositionAsync({
          maxAge: 5 * 60 * 1000,
        }).catch(() => null));
      if (token !== locationGeneration.current) return;
      if (!location) {
        setPermission("granted");
        setToast("No position fix yet. Try again outdoors, or set an origin manually.");
        return;
      }
      const c: Coord = [location.coords.longitude, location.coords.latitude];
      if (!validateCoord(c)) {
        setPermission("granted");
        setToast("The device returned an invalid position. Set an origin manually.");
        return;
      }
      setPermission("granted");
      setGps(c);
      setLastFix({
        coord: c,
        at: location.timestamp || Date.now(),
        accuracyM: location.coords.accuracy,
      });
      setCenterLabel(null);
      setGpsAccuracy(location.coords.accuracy);
      setLocationFixAt(new Date(location.timestamp || Date.now()).toISOString());
      setCenter(c);
      requestGeneration.current += 1;
      setBusy(false);
      setRoutes([]);
      setState("idle");
      setOrigin({
        id: "device-position",
        name: "Current device location",
        subtitle: `Accuracy ±${Math.round(location.coords.accuracy || 0)} m · ${fix ? "foreground fix" : "last known position"}`,
        coordinate: c,
        category: "location",
        source: "Device GPS",
      });
      setToast(
        fix
          ? "Showing your position. It is now your route origin."
          : "Showing your last known position (no fresh fix yet).",
      );
    } catch {
      if (token !== locationGeneration.current) return;
      setPermission("unavailable");
      setToast("Location unavailable. Manual origin still works.");
    }
  }
  /**
   * Check each routing profile through the app's own API with a short fixed London
   * request, then re-read the server's capabilities. Results are measured, not assumed.
   */
  async function refreshProviders() {
    if (providerRefreshing) return;
    setProviderRefreshing(true);
    const results: HealthMap = {};
    for (const mode of ROUTING_PROFILES) {
      const started = Date.now();
      try {
        const d = await api.json<{ routes?: Route[] }>("/api/nexora/routes", {
          body: {
            origin: [-0.1196, 51.5174],
            destination: [-0.1234, 51.5113],
            mode,
          },
          awakeTimeoutMs: ROUTE_TIMEOUT_MS,
        });
        const ms = Date.now() - started;
        const checkedAt = new Date().toISOString();
        results[mode] = d?.routes?.length
          ? { status: "reachable", checkedAt, ms }
          : { status: "error", checkedAt, reason: "no route returned" };
      } catch (e) {
        const checkedAt = new Date().toISOString();
        if (e instanceof ApiError && e.kind === "http" && e.status === 429)
          results[mode] = { status: "limited", checkedAt };
        else if (e instanceof ApiError && e.kind === "http")
          results[mode] = {
            status: e.status === 503 ? "unavailable" : "error",
            checkedAt,
            reason: `HTTP ${e.status}`,
          };
        else
          results[mode] = {
            status: "unavailable",
            checkedAt,
            reason:
              e instanceof ApiError && e.kind === "timeout"
                ? "NEXORA API did not answer in time"
                : "no connection to NEXORA API",
          };
      }
    }
    try {
      const caps = await api.json<any>("/api/nexora/capabilities");
      // The server's record comes from these same probes but is stamped with the
      // server's clock. If the device clock runs behind, that record would look newer
      // and hide this device's measurement (and its timing), so let this refresh win.
      const server: HealthMap = caps?.routing?.health ?? {};
      for (const mode of ROUTING_PROFILES) {
        const mine = results[mode];
        const theirs = server[mode]?.checkedAt;
        if (mine?.checkedAt && theirs && Date.parse(theirs) > Date.parse(mine.checkedAt))
          results[mode] = { ...mine, checkedAt: theirs };
      }
      setCapabilities(caps);
    } catch {
      /* device results below still stand */
    }
    setDeviceHealth(results);
    setProviderRefreshing(false);
    setToast(providerHealthSummary(results));
  }
  const providerHealth = useMemo(
    () => mergeHealth(capabilities?.routing?.health, deviceHealth),
    [capabilities, deviceHealth],
  );
  /** Save or unsave one place; a new place is refused when the list is full (POSTV6-DATA-01). */
  function savePlace(place: Place) {
    const { outcome } = toggleSavedPlace(saved, place);
    if (outcome === "full") {
      setToast(
        `Saved places are full (${GUEST_LIMITS.saved}). Remove one to save ${place.name}.`,
      );
      return;
    }
    setSaved((prev) => toggleSavedPlace(prev, place).list);
    setToast(outcome === "removed" ? "Removed from saved places." : "Saved on this device.");
  }
  function inject(type: string) {
    if (!active || guidanceSource === "live") return;
    if (type === "jitter") {
      const d = rerouteDecision({
        currentRemainingS: (route?.durationS || 1000) * (1 - progress),
        candidateRemainingS: Math.max(
          0,
          (route?.durationS || 1000) * (1 - progress) - 30,
        ),
        mode: prefs.routeMode,
        stableUpdates: 1,
        lastRerouteAt: null,
        now: Date.now(),
        stationary: paused,
      });
      setEvent(`Synthetic ETA fluctuation: ${d.reason}. No route changed.`);
    }
    if (type === "recover") {
      setState("navigating");
      setOnline(true);
      setEvent("Recovered in simulation.");
    }
    if (type === "tunnel") {
      setState("degraded");
      setEvent(
        "Synthetic GPS loss. Position uncertain; no off-route declaration.",
      );
    }
    if (type === "offline") {
      setState("offline");
      setOnline(false);
      setEvent(
        "Synthetic offline event. Cached route visible; new routing unavailable.",
      );
    }
    if (type === "closure") {
      setState("rerouting");
      setPaused(true);
      const d = rerouteDecision({
        currentRemainingS: route?.durationS || 0,
        candidateRemainingS: NaN,
        mode: prefs.routeMode,
        stableUpdates: 3,
        lastRerouteAt: Date.now(),
        now: Date.now(),
        verifiedClosure: true,
      });
      setEvent(`Synthetic verified closure overrides soft lock. ${d.reason}.`);
    }
  }
  function swapEndpoints() {
    if (!destination || active) return;
    requestGeneration.current += 1;
    const oldOrigin = origin;
    setOrigin(destination);
    setDestination(oldOrigin);
    setStops((prev) => [...prev].reverse());
    setRoutes([]);
    setSelectedId("");
    setState("idle");
    setError("");
    setBusy(false);
  }
  function invalidateRoutes() {
    requestGeneration.current += 1;
    setRoutes([]);
    setSelectedId("");
    setState("idle");
    setError("");
    setBusy(false);
  }
  function removeStopAt(index: number) {
    if (active) return;
    setStops((prev) => removeStop(prev, index));
    invalidateRoutes();
  }
  function moveStopAt(index: number, direction: -1 | 1) {
    if (active) return;
    setStops((prev) => moveStop(prev, index, direction));
    invalidateRoutes();
  }
  function toggleAvoid(a: Avoidance) {
    if (active) return;
    setAvoid((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
    );
    invalidateRoutes();
  }
  function zoom(action: MapCommandAction) {
    mapCommandSeq.current += 1;
    setMapCommand({ id: mapCommandSeq.current, action });
  }
  /** The map sent command `id` to its page: forget it so no later page or update replays it. */
  function mapCommandSent(id: number) {
    setMapCommand((c) => clearSentCommand(c, id));
  }
  /**
   * Delete local guest data (V6-DELETE-01). Guidance and location stop first, whatever
   * happens next.
   * Resolves true only once storage confirms the data is gone; on failure nothing on screen
   * is reset, so what you see is still what is stored, and the caller offers a retry.
   */
  async function clearData(): Promise<boolean> {
    // Stop guidance and location now, but keep the open panel so a failure can be retried.
    live.stop();
    requestGeneration.current += 1;
    locationGeneration.current += 1;
    if (active) {
      setState("ended");
      setProgress(0);
      setPaused(false);
      setGps(undefined);
    }
    try {
      await guestStore.delete();
    } catch {
      setToast("Local data could not be deleted. Nothing was reset. Try again.");
      return false;
    }
    setSaved([]);
    setTrips([]);
    setReports([]);
    setHome(null);
    setWork(null);
    setPrefs(defaultPrefs);
    setOrigin(DEMO_PLACES[0]);
    setGpsAccuracy(null);
    setLocationFixAt(null);
    setGps(undefined);
    setLastFix(null);
    lastFixRef.current = null;
    setCenterLabel(null);
    setCenter(undefined);
    reset();
    // Clearing app data does not revoke the OS permission, so re-read it.
    readLocationPermission();
    setToast(
      "Local guest data deleted from this device. Files you exported and provider request logs are not affected.",
    );
    return true;
  }
  // Built only while the export panel is open, not on every render (PERF-002).
  const exporting = panel === "export";
  const exportData = useMemo(
    () =>
      exporting
        ? guestExport({ prefs, saved, trips, reports, home, work })
        : "",
    [exporting, prefs, saved, trips, reports, home, work],
  );
  // Car displays + lock-screen card (lib/car). Publishes the navigation state these
  // surfaces render and handles their Stop / Mute buttons. Owned by the car thread.
  const carCommands = useRef({ end, active, toggleMute: () => setMuted((m) => !m) });
  // eslint-disable-next-line react-hooks/refs -- latest-value ref, read only by callbacks after commit ("use no memo" above)
  carCommands.current = { end, active, toggleMute: () => setMuted((m) => !m) };
  useEffect(
    () =>
      onCarCommand((command) => {
        const c = carCommands.current;
        if (command === "stop" && c.active) c.end();
        if (command === "toggleMute") c.toggleMute();
      }),
    [],
  );
  useEffect(() => {
    publishCarGuidance(
      buildCarGuidance({
        state,
        route: route ?? null,
        step: step ?? null,
        progress,
        paused,
        muted,
        metric: prefs.metric,
        source: guidanceSource === "live" ? "live" : "simulation",
        destinationName: destination?.name ?? null,
        position: position ?? null,
        now: Date.now(),
      }),
    );
  }, [state, route, step, progress, paused, muted, prefs.metric, destination, position, guidanceSource]);
  // On unmount (a render crash caught by the ErrorBoundary, or teardown) the trip
  // stops with this screen, so the car and lock-screen surfaces must stop too (BUG-014).
  const carPrefs = useRef({ muted, metric: prefs.metric });
  // eslint-disable-next-line react-hooks/refs -- latest-value ref, read only by callbacks after commit ("use no memo" above)
  carPrefs.current = { muted, metric: prefs.metric };
  useEffect(
    () => () => publishCarGuidance(idleCarGuidance(carPrefs.current)),
    [],
  );
  return {
    prefs,
    setPrefs,
    saved,
    trips,
    reports,
    setReports,
    home,
    work,
    hydrated,
    tab,
    setTab,
    panel,
    setPanel,
    query,
    setQuery,
    searchFor,
    setSearchFor,
    results,
    searchResults,
    setSearchResults,
    /** V6-OFF-01: an offline pack index is loaded on this device. */
    offlineSearchReady: offlineSearch.ready,
    /** Search answers from the offline index, with no provider request. */
    searchOfflineFirst,
    /** The search results on screen came from the offline index. */
    offlineResults: offlineResultsEpoch !== null,
    origin,
    setOrigin,
    destination,
    setDestination,
    stops,
    removeStopAt,
    moveStopAt,
    avoid,
    toggleAvoid,
    scheduleKind,
    setScheduleKind,
    scheduleTime,
    setScheduleTime,
    mode,
    setMode,
    preference,
    setPreference,
    ranked,
    route,
    selectedId,
    setSelectedId,
    swapEndpoints,
    // Either a route/search or a nearby request is loading.
    busy: busy || nearbyBusy,
    nearbyBusy,
    error,
    setError,
    toast,
    setToast,
    state,
    progress,
    setProgress,
    paused,
    setPaused,
    muted,
    setMuted,
    guidanceSource,
    liveGuidance: {
      status: live.status,
      event: live.event,
      speedMps: live.speedMps,
      accuracyM: live.accuracyM,
    },
    event,
    online,
    setOnline,
    gps,
    gpsAccuracy,
    permission,
    locationFixAt,
    providerHealth,
    providerRefreshing,
    refreshProviders,
    center,
    setCenter,
    mapCommand,
    capabilities,
    serverState,
    active,
    moving,
    position,
    step,
    openSearch,
    browse,
    browsing,
    setBrowsing,
    highlights,
    nearby,
    browseStatus,
    /** Credit of the list the search sheet shows now; null when it shows none. */
    placesAttribution: sheetPlacesCredit({
      browsing: browsing !== null,
      search: searchList,
      highlights: highlightList,
    }),
    /** Credit of the category list; null until its reply arrives (V5-POI-01). */
    browseAttribution: browsing !== null ? (searchList?.attribution ?? null) : null,
    /** Credit of the home highlights; null while there are none (V5-POI-01). */
    highlightsAttribution: highlightList?.attribution ?? null,
    nearbyAnchor: anchor,
    farStart,
    routeFromHere,
    startAnyway,
    choosePlace,
    pin,
    liveSearch,
    calculate,
    start,
    end,
    reset,
    locate,
    savePlace,
    inject,
    zoom,
    mapCommandSent,
    clearData,
    exportData,
  };
}
