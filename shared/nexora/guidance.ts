/**
 * Live turn-by-turn guidance policy: map matching against the route polyline,
 * off-route confirmation, progress along the route and spoken prompts.
 *
 * Pure functions only. The device watch, speech engine and network calls live in
 * hooks/use-live-guidance.ts. Off-route confirmation reuses REROUTE_POLICY so live
 * GPS cannot reroute on fewer samples, worse accuracy or while stationary.
 *
 * UNVERIFIED FOR ROAD USE until the DEVICE_TEST_PLAN live-guidance cases pass on a
 * physical iOS and Android device.
 */
import {
  haversineM,
  REROUTE_POLICY,
  validateCoord,
  type Coord,
  type Route,
  type Step,
} from "./domain";
import { isSilentStep } from "./maneuver";

const EARTH_RADIUS_M = 6_371_008.8;
const METRES_PER_YARD = 0.9144;
const METRES_PER_MILE = 1609.344;

export type GuidanceMode = "driving" | "walking" | "cycling";

export const GUIDANCE_POLICY = {
  /** Minimum lateral distance from the route before a sample counts as off-route. */
  offRouteDistanceM: { driving: 40, cycling: 30, walking: 25 } as Record<
    GuidanceMode,
    number
  >,
  /** Accuracy worse than this is "weak signal": no matching decisions are made. */
  maximumAccuracyM: REROUTE_POLICY.maximumOffRouteAccuracyM,
  stableSamples: REROUTE_POLICY.stableSamples,
  /** No fix for this long marks guidance degraded. */
  staleFixMs: 10_000,
  /** Below this speed the device is treated as stationary. */
  movingSpeedMps: 1,
  /** Within this distance of the final point (and on route) counts as arrived. */
  arrivalRadiusM: 25,
  /** Matching may not jump backwards more than this (GPS noise near loops). */
  backtrackToleranceM: 60,
  /**
   * GEO-001: how far along the route the match may move forward since the last
   * matched fix. Reach = elapsed seconds x max(mode ceiling, reported or derived
   * speed x speedSlack) + slackM + 2 x accuracy. The bound grows with elapsed
   * time, so a long gap (tunnel, weak signal) can still reacquire far ahead, and a
   * fast vehicle reporting its speed is never capped by the mode ceiling. Where a
   * route overlaps itself (out-and-back, parallel roads, figure-of-eight) a later
   * pass that could not have been reached yet is never chosen, so stops are not
   * skipped and a later pass never "arrives". A fix with nothing plausible in
   * reach is off-route and goes through the normal confirmation and reroute; a
   * reroute starts a fresh tracker, which acquires without a bound.
   */
  forwardReach: {
    maxSpeedMps: { driving: 50, cycling: 20, walking: 8 } as Record<GuidanceMode, number>,
    speedSlack: 1.5,
    slackM: 50,
  },
  /** Prompt distances before each manoeuvre, largest first. */
  promptBandsM: {
    driving: [800, 300, 60],
    cycling: [200, 40],
    walking: [100, 15],
  } as Record<GuidanceMode, number[]>,
} as const;


export interface RouteIndex {
  route: Route;
  /** Cumulative geometry distance at each vertex, metres. */
  cumulativeM: number[];
  totalM: number;
  /** Along-route distance where each step's manoeuvre happens. */
  stepStartM: number[];
}

export function indexRoute(route: Route): RouteIndex {
  const g = route.geometry;
  if (!Array.isArray(g) || g.length < 2 || !g.every(validateCoord))
    throw new RangeError("Route geometry needs at least two valid points");
  const cumulativeM = [0];
  for (let i = 1; i < g.length; i++)
    cumulativeM.push(cumulativeM[i - 1] + haversineM(g[i - 1], g[i]));
  const totalM = cumulativeM[cumulativeM.length - 1];
  // Provider step distances describe the road after each manoeuvre. Scale them to
  // the polyline length so the last step lands on the last vertex.
  const stepSum = route.steps.reduce(
    (a, s) => a + (Number.isFinite(s.distanceM) ? Math.max(0, s.distanceM) : 0),
    0,
  );
  const scale = stepSum > 0 ? totalM / stepSum : 0;
  const stepStartM: number[] = [];
  let acc = 0;
  for (const s of route.steps) {
    stepStartM.push(Math.min(totalM, acc * scale));
    acc += Number.isFinite(s.distanceM) ? Math.max(0, s.distanceM) : 0;
  }
  return { route, cumulativeM, totalM, stepStartM };
}

export interface Projection {
  alongM: number;
  offsetM: number;
  point: Coord;
  segment: number;
}

/** Equirectangular projection of `p` onto segment a-b, limited to the part of the
 * segment between tMin and tMax; accurate to <0.1% at city scale. */
function projectSegment(p: Coord, a: Coord, b: Coord, tMin = 0, tMax = 1) {
  const rad = Math.PI / 180;
  const k = Math.cos(p[1] * rad);
  const ax = (a[0] - p[0]) * k,
    ay = a[1] - p[1];
  const bx = (b[0] - p[0]) * k,
    by = b[1] - p[1];
  const dx = bx - ax,
    dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? tMin : Math.max(tMin, Math.min(tMax, -(ax * dx + ay * dy) / len2));
  const offsetM = Math.hypot(ax + t * dx, ay + t * dy) * rad * EARTH_RADIUS_M;
  const point: Coord = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { t, offsetM, point };
}

/**
 * Snap a fix to the route. With a previous along-route distance, segments that
 * would move the match backwards by more than backtrackToleranceM are ignored
 * unless nothing ahead is within 15 m of the closest point (overlapping loops),
 * in which case the closest point at or before `maxAlongM` is used.
 * `maxAlongM` is the furthest along-route distance the user could plausibly have
 * reached (GEO-001, see forwardReach): nothing beyond it is ever returned.
 * Without a previous distance (first fix), the earliest pass within 15 m of the
 * closest wins.
 */
export function projectOnRoute(
  index: RouteIndex,
  p: Coord,
  previousAlongM: number | null = null,
  maxAlongM: number = Infinity,
): Projection {
  if (!validateCoord(p)) throw new RangeError("Invalid position");
  const g = index.route.geometry;
  let best: Projection | null = null;
  let bestAhead: Projection | null = null;
  const minAlong =
    previousAlongM === null
      ? -Infinity
      : previousAlongM - GUIDANCE_POLICY.backtrackToleranceM;
  const maxAlong = Number.isNaN(maxAlongM) ? Infinity : Math.max(0, maxAlongM);
  for (let i = 0; i < g.length - 1; i++) {
    const start = index.cumulativeM[i];
    if (start > maxAlong) break;
    const segLen = index.cumulativeM[i + 1] - start;
    // Only the part of this segment that lies within reach is a candidate.
    const tMax = segLen > 0 ? Math.min(1, (maxAlong - start) / segLen) : 1;
    const { t, offsetM, point } = projectSegment(p, g[i], g[i + 1], 0, tMax);
    const alongM = start + t * segLen;
    const candidate = { alongM, offsetM, point, segment: i };
    if (!best || offsetM < best.offsetM - 0.5) best = candidate;
    if (alongM >= minAlong && (!bestAhead || offsetM < bestAhead.offsetM - 0.5))
      bestAhead = candidate;
  }
  if (!best) {
    // Unreachable with maxAlong >= 0 (segment 0 starts at 0); kept for safety.
    const { offsetM, point } = projectSegment(p, g[0], g[1], 0, 0);
    return { alongM: 0, offsetM, point, segment: 0 };
  }
  if (previousAlongM === null) {
    // First fix: where the route passes the same place twice (a round trip
    // starting and ending at home, a figure-of-eight), assume the user is at the
    // earliest pass, not the end. Otherwise GPS noise can snap the very first fix
    // to the final segment and the trip "arrives" at once (BUG-003).
    for (let i = 0; i < g.length - 1; i++) {
      if (index.cumulativeM[i] > maxAlong) break;
      const { t, offsetM, point } = projectSegment(p, g[i], g[i + 1]);
      if (offsetM > best.offsetM + 15) continue;
      const segLen = index.cumulativeM[i + 1] - index.cumulativeM[i];
      return { alongM: index.cumulativeM[i] + t * segLen, offsetM, point, segment: i };
    }
  }
  if (bestAhead && bestAhead.offsetM <= best.offsetM + 15) return bestAhead;
  return best;
}

/** Index of the step whose manoeuvre is the next one ahead of `alongM`. */
export function nextStepIndex(index: RouteIndex, alongM: number): number {
  const starts = index.stepStartM;
  for (let i = 0; i < starts.length; i++) if (starts[i] > alongM + 1) return i;
  return Math.max(0, starts.length - 1);
}

export interface GuidanceFix {
  coord: Coord;
  /** Horizontal accuracy radius in metres; null when the platform omits it. */
  accuracyM: number | null;
  /** Ground speed in m/s; null or negative when unknown. */
  speedMps: number | null;
  timestamp: number;
}

export type TrackerStatus =
  | "acquiring"
  | "on-route"
  | "weak-signal"
  | "off-route"
  | "arrived";

export interface TrackerState {
  status: TrackerStatus;
  alongM: number;
  offsetM: number;
  /** Consecutive trustworthy samples beyond the off-route threshold. */
  offRouteSamples: number;
  /** Snapped position when on route, raw position otherwise. */
  position: Coord | null;
  speedMps: number | null;
  accuracyM: number | null;
  lastFix: GuidanceFix | null;
  /** True once off-route is confirmed by the shared reroute thresholds. */
  offRouteConfirmed: boolean;
  /** Timestamp of the fix that last set `alongM` (null until the first match).
   * The forward reach bound (GEO-001) grows from this time. */
  matchedAt: number | null;
}

export function initialTracker(): TrackerState {
  return {
    status: "acquiring",
    alongM: 0,
    offsetM: 0,
    offRouteSamples: 0,
    position: null,
    speedMps: null,
    accuracyM: null,
    lastFix: null,
    offRouteConfirmed: false,
    matchedAt: null,
  };
}

/**
 * Furthest along-route distance a fix can plausibly match, given the last matched
 * fix (GEO-001). Infinity when there is no earlier match (acquiring, or a fresh
 * tracker after a reroute).
 */
export function forwardReachM(
  state: TrackerState,
  fix: GuidanceFix,
  speedMps: number | null,
  accuracyM: number,
  mode: GuidanceMode,
): number {
  if (state.status === "acquiring" || state.matchedAt === null) return Infinity;
  const policy = GUIDANCE_POLICY.forwardReach;
  const elapsedS = Math.max(0, (fix.timestamp - state.matchedAt) / 1000);
  const speedCeiling = Math.max(
    policy.maxSpeedMps[mode],
    speedMps !== null && Number.isFinite(speedMps) ? speedMps * policy.speedSlack : 0,
  );
  const reach = elapsedS * speedCeiling + policy.slackM + 2 * accuracyM;
  return state.alongM + reach;
}

function derivedSpeed(prev: GuidanceFix | null, fix: GuidanceFix): number | null {
  if (fix.speedMps !== null && Number.isFinite(fix.speedMps) && fix.speedMps >= 0)
    return fix.speedMps;
  if (!prev) return null;
  const dt = (fix.timestamp - prev.timestamp) / 1000;
  if (!(dt > 0.5) || dt > 30) return null;
  return haversineM(prev.coord, fix.coord) / dt;
}

/** Advance the tracker with one location fix. Never throws on bad fixes. */
export function trackFix(
  index: RouteIndex,
  state: TrackerState,
  fix: GuidanceFix,
  mode: GuidanceMode,
): TrackerState {
  if (state.status === "arrived") return state;
  if (!validateCoord(fix.coord) || !Number.isFinite(fix.timestamp)) return state;
  if (state.lastFix && fix.timestamp <= state.lastFix.timestamp) return state;
  const speedMps = derivedSpeed(state.lastFix, fix);
  const accuracyM =
    fix.accuracyM !== null && Number.isFinite(fix.accuracyM) && fix.accuracyM >= 0
      ? fix.accuracyM
      : null;
  const base = { ...state, lastFix: fix, speedMps, accuracyM };
  // Untrustworthy fix: keep the last matched position, do not count off-route.
  if (accuracyM === null || accuracyM > GUIDANCE_POLICY.maximumAccuracyM) {
    return {
      ...base,
      status: "weak-signal",
      position: state.position ?? fix.coord,
      offRouteSamples: 0,
      offRouteConfirmed: false,
    };
  }
  const prevAlong = state.status === "acquiring" ? null : state.alongM;
  const maxAlong = forwardReachM(state, fix, speedMps, accuracyM, mode);
  const proj = projectOnRoute(index, fix.coord, prevAlong, maxAlong);
  const threshold = Math.max(
    GUIDANCE_POLICY.offRouteDistanceM[mode],
    accuracyM * 1.5,
  );
  if (proj.offsetM > threshold) {
    const offRouteSamples = state.offRouteSamples + 1;
    const moving = speedMps !== null && speedMps >= GUIDANCE_POLICY.movingSpeedMps;
    return {
      ...base,
      status: "off-route",
      offsetM: proj.offsetM,
      position: fix.coord,
      offRouteSamples,
      offRouteConfirmed:
        moving && offRouteSamples >= GUIDANCE_POLICY.stableSamples,
    };
  }
  // Monotonic progress: small backward jitter is clamped to the previous value.
  const alongM =
    prevAlong === null ? proj.alongM : Math.max(prevAlong, proj.alongM);
  const remaining = index.totalM - alongM;
  // Being near the final point only counts once progress is near the end of the
  // route. Otherwise a round trip (origin = destination) or a route that loops back
  // past its end would "arrive" on the first fix (BUG-003).
  const nearEndOfRoute =
    alongM >= index.totalM - Math.max(200, 2 * GUIDANCE_POLICY.arrivalRadiusM);
  const arrived =
    remaining <= GUIDANCE_POLICY.arrivalRadiusM ||
    (nearEndOfRoute &&
      haversineM(fix.coord, index.route.geometry[index.route.geometry.length - 1]) <=
        Math.min(GUIDANCE_POLICY.arrivalRadiusM, Math.max(10, accuracyM)));
  return {
    ...base,
    status: arrived ? "arrived" : "on-route",
    alongM: arrived ? index.totalM : alongM,
    offsetM: proj.offsetM,
    position: proj.point,
    offRouteSamples: 0,
    offRouteConfirmed: false,
    matchedAt: fix.timestamp,
  };
}

/** Degrade when the platform stops delivering fixes (tunnel, revoked permission). */
export function checkStale(state: TrackerState, now: number): TrackerState {
  if (state.status === "arrived" || !state.lastFix) return state;
  if (now - state.lastFix.timestamp > GUIDANCE_POLICY.staleFixMs)
    return { ...state, status: "weak-signal", offRouteSamples: 0, offRouteConfirmed: false };
  return state;
}

export interface GuidanceView {
  progress: number;
  remainingM: number;
  remainingS: number;
  step: Step | undefined;
  stepIndex: number;
  distanceToStepM: number;
}

export function guidanceView(index: RouteIndex, alongM: number): GuidanceView {
  const total = index.totalM;
  const along = Math.max(0, Math.min(total, alongM));
  const remainingM = Math.max(0, total - along);
  const remainingS = total > 0 ? index.route.durationS * (remainingM / total) : 0;
  const stepIndex = nextStepIndex(index, along);
  const raw = index.route.steps[stepIndex];
  const distanceToStepM = Math.max(0, (index.stepStartM[stepIndex] ?? total) - along);
  return {
    progress: total > 0 ? along / total : 1,
    remainingM,
    remainingS,
    step: raw ? { ...raw, distanceM: distanceToStepM } : undefined,
    stepIndex,
    distanceToStepM,
  };
}

/** Spoken distance, rounded the way drivers hear it. */
export function spokenDistance(m: number, metric: boolean): string {
  if (metric) {
    if (m >= 950) {
      const km = Math.round(m / 100) / 10;
      return km === 1 ? "1 kilometre" : `${km} kilometres`;
    }
    const r = m >= 100 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10);
    return `${r} metres`;
  }
  const mi = m / METRES_PER_MILE;
  if (mi >= 0.9) {
    const r = Math.round(mi * 10) / 10;
    return r === 1 ? "1 mile" : `${r} miles`;
  }
  if (mi >= 0.4) return "half a mile";
  if (mi >= 0.2) return "a quarter of a mile";
  const yd = m / METRES_PER_YARD;
  const r = yd >= 100 ? Math.round(yd / 50) * 50 : Math.max(10, Math.round(yd / 10) * 10);
  return `${r} yards`;
}

/** Strip display-only suffixes so the voice never reads "— not road guidance". */
function speakable(instruction: string): string {
  return instruction.split(" — ")[0].trim();
}

export interface Prompt {
  key: string;
  text: string;
}

/**
 * The prompt to speak now, if any. `spoken` holds keys already spoken this trip;
 * when several bands are crossed at once only the closest one is spoken and the
 * farther ones are returned in `skip` so they are never spoken late.
 */
export function nextPrompt(
  index: RouteIndex,
  alongM: number,
  mode: GuidanceMode,
  metric: boolean,
  spoken: ReadonlySet<string>,
): { prompt: Prompt | null; skip: string[] } {
  const steps = index.route.steps;
  if (!steps.length) return { prompt: null, skip: [] };
  // First instruction when guidance starts.
  if (!spoken.has("start")) {
    const first = steps[0];
    return {
      prompt: { key: "start", text: speakable(first.instruction) },
      skip: [],
    };
  }
  const view = guidanceView(index, alongM);
  const lastIndex = steps.length - 1;
  if (
    view.stepIndex === lastIndex &&
    index.totalM - alongM <= GUIDANCE_POLICY.arrivalRadiusM
  ) {
    const key = `${lastIndex}:arrive`;
    if (spoken.has(key)) return { prompt: null, skip: [] };
    return { prompt: { key, text: speakable(steps[lastIndex].instruction) }, skip: [] };
  }
  // Look past silent road-name changes to the next manoeuvre worth announcing.
  const target = nextAnnouncedStep(index, view.stepIndex);
  if (target <= 0) return { prompt: null, skip: [] };
  const distanceM = Math.max(0, index.stepStartM[target] - alongM);
  const bands = GUIDANCE_POLICY.promptBandsM[mode];
  const nowBand = bands[bands.length - 1];
  const crossed = bands.filter((b) => distanceM <= b);
  if (!crossed.length) return { prompt: null, skip: [] };
  const closest = crossed[crossed.length - 1];
  const keyFor = (b: number) => `${target}:${b}`;
  const skip = crossed.slice(0, -1).map(keyFor).filter((k) => !spoken.has(k));
  const key = keyFor(closest);
  if (spoken.has(key)) return { prompt: null, skip };
  // A warning band longer than the road since the previous manoeuvre would be
  // spoken before that manoeuvre happens; skip it rather than confuse the order.
  const previous = previousAnnouncedStep(index, target);
  const gap = index.stepStartM[target] - index.stepStartM[previous];
  if (closest !== nowBand && gap < closest * 0.6)
    return { prompt: null, skip: [...skip, key] };
  if (target === lastIndex) {
    // The arrival itself is spoken by the arrival-radius branch above.
    if (closest === nowBand) return { prompt: null, skip: [...skip, key] };
    return {
      prompt: { key, text: `Your destination is in ${spokenDistance(distanceM, metric)}` },
      skip,
    };
  }
  const instruction = speakable(steps[target].instruction);
  let text =
    closest === nowBand
      ? instruction
      : `In ${spokenDistance(distanceM, metric)}, ${lowerFirst(instruction)}`;
  if (closest === nowBand) {
    const following = nextAnnouncedStep(index, target + 1);
    if (
      following > target &&
      following < lastIndex &&
      index.stepStartM[following] - index.stepStartM[target] <= 80
    ) {
      text += `, then ${lowerFirst(speakable(steps[following].instruction))}`;
      // The chained prompt replaces every prompt for the following manoeuvre.
      bands.forEach((b) => !spoken.has(`${following}:${b}`) && skip.push(`${following}:${b}`));
    }
  }
  return { prompt: { key, text }, skip };
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function isAnnounced(step: Step | undefined): boolean {
  // Road-name changes are silent; a `continue` that turns or U-turns is not (BUG-004).
  return Boolean(step) && !isSilentStep(step!);
}

/** First step at or after `from` that gets a spoken prompt (the last step always does). */
function nextAnnouncedStep(index: RouteIndex, from: number): number {
  const steps = index.route.steps;
  for (let i = Math.max(0, from); i < steps.length; i++)
    if (isAnnounced(steps[i]) || i === steps.length - 1) return i;
  return steps.length - 1;
}

function previousAnnouncedStep(index: RouteIndex, before: number): number {
  for (let i = before - 1; i > 0; i--)
    if (isAnnounced(index.route.steps[i])) return i;
  return 0;
}

/** Number of intermediate stops already reached, from "waypoint" steps behind `alongM`. */
export function stopsPassed(index: RouteIndex, alongM: number): number {
  let n = 0;
  index.route.steps.forEach((s, i) => {
    if ((s.type === "waypoint" || s.type === "synthetic-stop") && index.stepStartM[i] <= alongM + GUIDANCE_POLICY.arrivalRadiusM)
      n++;
  });
  return n;
}
