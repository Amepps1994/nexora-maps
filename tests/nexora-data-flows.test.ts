// V6-PRIV-01 / V6-PRIV-02: disclosures come from one factual source, and Android backup and
// permissions match what NEXORA actually needs.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../app.config";
import {
  DATA_FLOWS,
  dataFlow,
  LOCAL_DATA,
  OWNER_DECISIONS,
  privacyScreenLines,
  PROVIDER_ROWS,
  renderDisclosureMarkdown,
} from "../shared/nexora/data-flows";
import { OPENFREEMAP_ORIGIN } from "../server/nexora/map3d-document";
import { DEFAULT_OVERPASS_URLS } from "../server/nexora/places";
import { LOCATIONIQ_DEFAULT_URL } from "../server/nexora/geocoder";
import { MAX_INTERMEDIATE_STOPS } from "../shared/nexora/itinerary";

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const host = (url: string) => new URL(url).hostname;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const privacyPlugin = require("../plugins/with-android-privacy.js");

describe("V6-PRIV-01 data flows match the code", () => {
  it("names the hosts the code really calls", () => {
    expect(dataFlow("map-vector").hosts).toEqual([host(OPENFREEMAP_ORIGIN)]);
    expect(dataFlow("search").hosts).toEqual([host(LOCATIONIQ_DEFAULT_URL)]);
    expect(dataFlow("nearby").hosts).toEqual([
      ...DEFAULT_OVERPASS_URLS.map(host),
      host(LOCATIONIQ_DEFAULT_URL),
    ]);
    expect(read("server/nexora/map-document.ts")).toContain(
      `https://${dataFlow("map-raster").hosts[0]}/{z}/{x}/{y}.png`,
    );
    const routes = read("server/nexora/routes.ts");
    for (const p of ["routed-car", "routed-foot", "routed-bike"])
      expect(routes).toContain(`https://${dataFlow("routing").hosts[0]}/${p}`);
    expect(read("server/nexora/traffic.ts")).toContain(`https://${dataFlow("traffic").hosts[0]}`);
    expect(read("app.config.ts")).toContain(`https://${dataFlow("nexora-api").hosts[0]}`);
  });

  it("says routing sends every stop, not only the endpoints", () => {
    const routing = dataFlow("routing");
    expect(routing.sends).toMatch(/every intermediate stop/);
    expect(routing.sends).toMatch(/reroutes/);
    expect(PROVIDER_ROWS.routing).toContain(`up to ${MAX_INTERMEDIATE_STOPS} stops`);
    expect(privacyScreenLines().join(" ")).toMatch(/every stop/);
    expect(privacyScreenLines().join(" ")).not.toMatch(/only the requested endpoints/);
  });

  it("covers every outside provider on the privacy screen", () => {
    const text = privacyScreenLines().join(" ");
    for (const name of ["OpenFreeMap", "OpenStreetMap", "LocationIQ", "OSRM", "Overpass", "NEXORA server"])
      expect(text).toContain(name);
  });

  it("the in-app screens read the shared source instead of their own wording", () => {
    const panels = read("components/nexora/Panels.tsx");
    expect(panels).toContain("privacyScreenLines()");
    expect(panels).toContain("PROVIDER_ROWS.map");
    expect(panels).toContain("PROVIDER_ROWS.routing");
    expect(panels).toContain("PROVIDER_ROWS.nearby");
    expect(panels).toContain("mapStyleLine(n.prefs.mapView)");
    expect(panels).not.toMatch(/OpenStreetMap raster · online viewing only/);
    expect(panels).not.toMatch(/No location trail/);
  });

  it("keeps the public disclosure generated from the same source", () => {
    expect(read("docs/PRIVACY_DATA_FLOWS.md")).toBe(renderDisclosureMarkdown());
  });

  it("lists legal identity and retention as open owner decisions, not invented facts", () => {
    expect(OWNER_DECISIONS.join(" ")).toMatch(/controller/i);
    expect(OWNER_DECISIONS.join(" ")).toMatch(/contact/i);
    expect(OWNER_DECISIONS.join(" ")).toMatch(/retention/i);
    const all = JSON.stringify({ DATA_FLOWS, LOCAL_DATA, OWNER_DECISIONS });
    expect(all).not.toMatch(/@[a-z0-9-]+\.[a-z]/i); // no email address
  });
});

describe("V6-PRIV-02 Android backup exclusions", () => {
  const pluginNames = (config.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p));

  it("turns backup off and registers the backup-rules plugin", () => {
    expect(config.android?.allowBackup).toBe(false);
    expect(pluginNames).toContain("./plugins/with-android-privacy.js");
  });

  it("excludes every domain from cloud backup and device transfer", () => {
    const rules: string = privacyPlugin.FILES["nexora_data_extraction_rules.xml"];
    const full: string = privacyPlugin.FILES["nexora_backup_rules.xml"];
    for (const section of ["cloud-backup", "device-transfer"]) {
      const body = new RegExp(`<${section}>([\\s\\S]*?)</${section}>`).exec(rules)?.[1] ?? "";
      for (const d of privacyPlugin.DOMAINS) expect(body).toContain(`<exclude domain="${d}" path="." />`);
      expect(body).not.toContain("<include");
    }
    for (const d of privacyPlugin.DOMAINS) expect(full).toContain(`<exclude domain="${d}" path="." />`);
    expect(privacyPlugin.DOMAINS).toEqual(["root", "file", "database", "sharedpref", "external"]);
  });

  it("points the application at the rules and wins the manifest merge", () => {
    const manifest = {
      $: {},
      application: [{ $: { "android:allowBackup": "true", "tools:replace": "android:label" } }],
    };
    privacyPlugin.applyBackupAttributes(manifest);
    const app = manifest.application[0].$ as Record<string, string>;
    expect(app["android:allowBackup"]).toBe("false");
    expect(app["android:dataExtractionRules"]).toBe("@xml/nexora_data_extraction_rules");
    expect(app["android:fullBackupContent"]).toBe("@xml/nexora_backup_rules");
    expect(app["tools:replace"].split(",")).toEqual([
      "android:label",
      "android:allowBackup",
      "android:dataExtractionRules",
      "android:fullBackupContent",
    ]);
  });
});

describe("V6-PRIV-02 Android permission inventory", () => {
  const blocked = config.android?.blockedPermissions ?? [];

  it("requests only location and notifications itself", () => {
    expect(config.android?.permissions).toEqual([
      "POST_NOTIFICATIONS",
      "ACCESS_COARSE_LOCATION",
      "ACCESS_FINE_LOCATION",
    ]);
  });

  it("strips permissions NEXORA has no feature for", () => {
    for (const p of [
      "RECORD_AUDIO",
      "SYSTEM_ALERT_WINDOW",
      "READ_EXTERNAL_STORAGE",
      "WRITE_EXTERNAL_STORAGE",
      "RECEIVE_BOOT_COMPLETED",
      "USE_BIOMETRIC",
      "USE_FINGERPRINT",
    ])
      expect(blocked).toContain(`android.permission.${p}`);
  });

  it("keeps what live guidance and Android Auto need", () => {
    for (const p of [
      "ACCESS_FINE_LOCATION",
      "ACCESS_COARSE_LOCATION",
      "POST_NOTIFICATIONS",
      "INTERNET",
      "FOREGROUND_SERVICE",
      "FOREGROUND_SERVICE_LOCATION",
      "WAKE_LOCK",
      "VIBRATE",
    ])
      expect(blocked).not.toContain(`android.permission.${p}`);
    expect(blocked.join(" ")).not.toMatch(/ACCESS_BACKGROUND_LOCATION/);
  });

  it("documents a rationale for every permission it keeps or strips", () => {
    const doc = read("docs/PRIVACY_SECURITY.md");
    const section = doc.split("## Android permission inventory")[1] ?? "";
    expect(section).not.toBe("");
    for (const p of [
      ...blocked.map((b) => b.replace(/^android\.permission\./, "")),
      "ACCESS_FINE_LOCATION",
      "POST_NOTIFICATIONS",
      "INTERNET",
      "FOREGROUND_SERVICE_LOCATION",
      "WAKE_LOCK",
      "VIBRATE",
      "CAR_SPEED",
    ])
      expect(section).toContain(p);
  });
});
