import { describe, expect, it } from "vitest";
import {
  bearing,
  headingAlong,
  headingIndex,
  mapPageUrl,
  normaliseMapView,
  resolveMapView,
  segmentAt,
} from "../shared/nexora/map-view";
import {
  MAP3D_LIMITS,
  MAP3D_STYLES,
  OPENFREEMAP_ORIGIN,
  buildMap3dDocument,
  map3dDocumentCsp,
} from "../server/nexora/map3d-document";
import { mapDocument } from "../server/nexora/map-document";
import type { Coord } from "../shared/nexora/domain";

describe("MAP-3D view choice", () => {
  it("treats anything but '3d' as the flat map", () => {
    expect(normaliseMapView("3d")).toBe("3d");
    expect(normaliseMapView("2d")).toBe("2d");
    expect(normaliseMapView(undefined)).toBe("2d");
    expect(normaliseMapView("satellite")).toBe("2d");
  });

  it("shows 3D only online with WebGL, and says why otherwise", () => {
    expect(resolveMapView({ requested: "3d", offline: false })).toEqual({ view: "3d", engine: "vector" });
    expect(resolveMapView({ requested: "2d", offline: true })).toEqual({ view: "2d", engine: "offline" });
    const offline = resolveMapView({ requested: "3d", offline: true });
    expect(offline).toMatchObject({ view: "2d", engine: "offline" });
    expect(offline.reason).toMatch(/offline/i);
    const noGl = resolveMapView({ requested: "3d", offline: false, vectorUnavailable: "webgl" });
    expect(noGl).toMatchObject({ view: "2d", engine: "raster" });
    expect(noGl.reason).toMatch(/cannot draw/);
    expect(resolveMapView({ requested: "3d", offline: false, vectorUnavailable: "load" }).reason).toMatch(
      /could not load/,
    );
  });

  it("GEO-003: the normal 2D map is the flat MapLibre page, not OpenStreetMap's tiles", () => {
    const flat = resolveMapView({ requested: "2d", offline: false });
    expect(flat).toEqual({ view: "2d", engine: "vector" });
    expect(mapPageUrl("https://api.test", flat, 2)).toBe("https://api.test/api/nexora/map3d?view=2d&attempt=2");
    expect(mapPageUrl("https://api.test", resolveMapView({ requested: "3d", offline: false }), 0)).toBe(
      "https://api.test/api/nexora/map3d?attempt=0",
    );
    // Leaflet (raster) only when MapLibre cannot run; a 2D user gets no 3D notice.
    const raster = resolveMapView({ requested: "2d", offline: false, vectorUnavailable: "webgl" });
    expect(raster).toEqual({ view: "2d", engine: "raster" });
    expect(mapPageUrl("https://api.test", raster, 1)).toBe("https://api.test/api/nexora/map?attempt=1");
  });
});

describe("MAP-3D heading (V4-MAP-03)", () => {
  it("gives compass bearings", () => {
    expect(bearing([0, 0], [0, 1])).toBeCloseTo(0, 5);
    expect(bearing([0, 0], [1, 0])).toBeCloseTo(90, 5);
    expect(bearing([0, 1], [0, 0])).toBeCloseTo(180, 5);
    expect(bearing([1, 0], [0, 0])).toBeCloseTo(270, 5);
  });

  it("uses the segment the trip has reached, preferring the road ahead at a corner", () => {
    // East along Euston Road, then north; both legs about the same length.
    const route: Coord[] = [
      [-0.13, 51.528],
      [-0.12, 51.528],
      [-0.12, 51.5342],
    ];
    const index = headingIndex(route)!;
    expect(headingAlong(index, 0.25)).toBeCloseTo(90, 0);
    expect(headingAlong(index, 0.9)).toBeCloseTo(0, 0);
    const corner = index.cumulativeM[1] / index.totalM;
    expect(headingAlong(index, corner)).toBeCloseTo(0, 0);
    expect(headingAlong(index, 1)).toBeCloseTo(0, 0);
  });

  it("does not flip on an out-and-back leg, where the nearest segment is ambiguous", () => {
    // North 500 m, then back south on the same street.
    const route: Coord[] = [
      [-0.12, 51.53],
      [-0.12, 51.5345],
      [-0.12, 51.53],
    ];
    const index = headingIndex(route)!;
    expect(headingAlong(index, 0.2)).toBeCloseTo(0, 0);
    expect(headingAlong(index, 0.4)).toBeCloseTo(0, 0);
    expect(headingAlong(index, 0.6)).toBeCloseTo(180, 0);
    expect(headingAlong(index, 0.8)).toBeCloseTo(180, 0);
  });

  it("follows a loop back to its start and a parallel return carriageway", () => {
    // A square loop that ends where it starts: east, north, west, south.
    const loop: Coord[] = [
      [0, 51.5],
      [0.01, 51.5],
      [0.01, 51.506],
      [0, 51.506],
      [0, 51.5],
    ];
    const index = headingIndex(loop)!;
    expect(headingAlong(index, 0.02)).toBeCloseTo(90, 0);
    // Near the end the position is next to the first segment too; the heading is the last one.
    expect(headingAlong(index, 0.99)).toBeCloseTo(180, 0);
    // Out on one carriageway, back on the other one 15 m away.
    const dual: Coord[] = [
      [-0.13, 51.52],
      [-0.12, 51.52],
      [-0.12, 51.52014],
      [-0.13, 51.52014],
    ];
    const d = headingIndex(dual)!;
    expect(headingAlong(d, 0.3)).toBeCloseTo(90, 0);
    expect(headingAlong(d, 0.7)).toBeCloseTo(270, 0);
  });

  it("holds still while the matched position does not move, and resets on a reroute", () => {
    const route: Coord[] = [
      [-0.13, 51.528],
      [-0.12, 51.528],
      [-0.12, 51.535],
    ];
    const index = headingIndex(route)!;
    const p = 0.3;
    const headings = Array.from({ length: 5 }, () => headingAlong(index, p));
    expect(new Set(headings).size).toBe(1);
    const rerouted = headingIndex([
      [-0.125, 51.528],
      [-0.125, 51.52],
    ])!;
    expect(headingAlong(rerouted, 0)).toBeCloseTo(180, 0);
  });

  it("is undefined without a route or progress, and skips repeated points", () => {
    expect(headingIndex(undefined)).toBeNull();
    expect(headingIndex([[0, 0]])).toBeNull();
    expect(headingIndex([[0, 51], [0, 51]])).toBeNull();
    const idx = headingIndex([[0, 51], [0, 51], [0, 51.01]])!;
    expect(segmentAt(idx, 0)).toBe(1);
    expect(headingAlong(idx, 0)).toBeCloseTo(0, 5);
    expect(headingAlong(idx, null)).toBeUndefined();
    expect(headingAlong(null, 0.5)).toBeUndefined();
    expect(headingAlong(idx, Number.NaN)).toBeUndefined();
  });
});

describe("MAP-3D page", () => {
  const doc = buildMap3dDocument(["https://app.example"]);

  it("loads MapLibre from this server and map data only from OpenFreeMap", () => {
    expect(doc).toContain('src="/api/nexora/map-assets/maplibre-gl.js"');
    expect(doc).toContain(MAP3D_STYLES.light);
    expect(doc).toContain(MAP3D_STYLES.dark);
    const csp = map3dDocumentCsp();
    expect(csp).toContain(`connect-src 'self' ${OPENFREEMAP_ORIGIN}`);
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).not.toContain("unsafe-eval");
    const connect = csp.split("; ").find((d) => d.startsWith("connect-src"));
    expect(connect).toBe(`connect-src 'self' ${OPENFREEMAP_ORIGIN}`);
  });

  it("extrudes buildings and follows the heading during guidance", () => {
    expect(doc).toContain("'fill-extrusion'");
    expect(doc).toContain("render_height");
    expect(doc).toContain("pitch:60");
    expect(doc).toContain("opts.bearing=camHeading");
    expect(doc).toContain(`"minHeadingChangeDeg":${MAP3D_LIMITS.minHeadingChangeDeg}`);
  });

  it("has a flat, north-up 2D mode without buildings (GEO-003)", () => {
    expect(doc).toContain("view=2d");
    expect(doc).toContain("dragRotate:!flat");
    expect(doc).toContain("if(src&&!flat)map.addLayer");
    expect(doc).not.toContain("tile.openstreetmap.org");
  });

  it("announces ready only when a style has loaded (V4-MAP-04)", () => {
    const end = doc.lastIndexOf("})();");
    expect(doc.slice(end - 400, end)).not.toContain("send({type:'ready'})");
    expect(doc).toContain("if(!announced){announced=true;send({type:'ready'});}");
    expect(doc).toContain("armStyleTimer();map.setStyle(");
    expect(doc).toContain("map.on('webglcontextlost'");
  });

  it("keeps the bridge locked down (SEC-006)", () => {
    expect(doc).not.toMatch(/postMessage\([^)]*'\*'\)/);
    expect(doc).toContain("parents.indexOf(e.origin)<0");
    expect(doc).toContain('"https://app.example"');
    // Disruption titles go in as text.
    expect(doc).toContain("label.textContent=t.title");
    expect(doc).not.toMatch(/innerHTML=[^'"]*t\.title/);
  });

  it("falls back to the flat map without WebGL or tiles", () => {
    expect(doc).toContain("type:'no3d'");
  });

  it("keeps the Leaflet page, and so the offline pack shell, as it was", () => {
    expect(mapDocument).toContain("window.nexoraTileLayer?window.nexoraTileLayer(L)");
    expect(mapDocument).not.toContain("maplibre");
  });
});
