/** V6-CAP-01: the backend's self-description and upstream user agent. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_CONTRACT_VERSION,
  backendBuild,
  MAP_LIBRARIES,
  MAP_RENDERERS,
  serverUserAgent,
} from "../server/nexora/server-identity";
import { APP_HOMEPAGE } from "../shared/nexora/app-identity";

const root = path.join(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

describe("backend identity (V6-CAP-01)", () => {
  it("takes the build from Render's commit, an explicit override, or says unknown", () => {
    expect(backendBuild({})).toBe("unknown");
    expect(backendBuild({ RENDER_GIT_COMMIT: "65AB9CF0123456789abcdef0123456789abcdef0" })).toBe("65ab9cf");
    expect(backendBuild({ RENDER_GIT_COMMIT: "65ab9cf", NEXORA_BUILD_COMMIT: "abcdef1234" })).toBe("abcdef1");
    // Not a commit: never echoed (could be anything someone typed into the dashboard).
    expect(backendBuild({ RENDER_GIT_COMMIT: "main; rm -rf" })).toBe("unknown");
    expect(backendBuild({ NEXORA_BUILD_COMMIT: "abc" })).toBe("unknown");
  });

  it("user agent names the backend, contract, build and contact page only", () => {
    expect(serverUserAgent({ RENDER_GIT_COMMIT: "65ab9cf" })).toBe(
      `NEXORA-Maps-API/${API_CONTRACT_VERSION} (+${APP_HOMEPAGE}; build 65ab9cf)`,
    );
    expect(serverUserAgent({})).toMatch(/; build unknown\)$/);
  });

  it("no server source still sends a hard-coded app version as its user agent", () => {
    for (const file of ["routes.ts", "traffic.ts", "places.ts", "geocoder.ts"]) {
      const src = read(`server/nexora/${file}`);
      expect(src, file).not.toMatch(/NEXORA-Maps\/\d/);
    }
  });

  it("map library versions match the vendored files and their notices", () => {
    const notices = read("server/nexora/map-assets/THIRD_PARTY_NOTICES.md");
    expect(notices).toContain(`maplibre-gl ${MAP_LIBRARIES.maplibre}`);
    expect(notices).toContain(`protomaps-leaflet ${MAP_LIBRARIES.protomapsLeaflet}`);
    expect(notices).toContain(`pmtiles ${MAP_LIBRARIES.pmtiles}`);
    expect(read("server/nexora/map-assets/leaflet.js").slice(0, 200)).toContain(`Leaflet ${MAP_LIBRARIES.leaflet}`);
    expect(read("server/nexora/map-assets/maplibre-gl.js").slice(0, 2000)).toContain(MAP_LIBRARIES.maplibre);
  });

  it("renderer facts match the pages the app opens", () => {
    // shared/nexora/map-view.ts builds these page paths.
    const view = read("shared/nexora/map-view.ts");
    expect(view).toContain(MAP_RENDERERS.primary.page);
    expect(view).toContain(MAP_RENDERERS.fallback.page);
    expect(read("server/nexora/map3d-document.ts")).toContain(MAP_RENDERERS.primary.dataOrigin);
    expect(read("server/nexora/map-document.ts")).toContain("tile.openstreetmap.org");
  });
});
