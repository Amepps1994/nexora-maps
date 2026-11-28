// Guards for build/release configuration (roadmap WS-5: QA-001, PRIV-001, OPS-003, OPS-004, DEBT-004).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../app.config";

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const pkg = JSON.parse(read("package.json"));
const eas = JSON.parse(read("eas.json"));
const nvmrc = read(".nvmrc").trim();
const major = (v: string) => /(\d+)/.exec(v)?.[1];

type Profile = { extends?: string; env?: Record<string, string>; [k: string]: unknown };
function resolveProfile(name: string): Profile {
  const p: Profile = eas.build[name];
  if (!p.extends) return p;
  const parent = resolveProfile(p.extends);
  return { ...parent, ...p, env: { ...parent.env, ...p.env } };
}

describe("PRIV-001 no microphone or media playback plugins", () => {
  const pluginNames = (config.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p));

  it("does not configure expo-audio or expo-video", () => {
    expect(pluginNames).not.toContain("expo-audio");
    expect(pluginNames).not.toContain("expo-video");
  });

  it("blocks RECORD_AUDIO and never requests it", () => {
    expect(config.android?.blockedPermissions).toContain("android.permission.RECORD_AUDIO");
    expect(config.android?.permissions ?? []).not.toContain("RECORD_AUDIO");
    expect(config.android?.permissions ?? []).not.toContain("android.permission.RECORD_AUDIO");
    expect(JSON.stringify(config.ios ?? {})).not.toMatch(/Microphone/i);
  });

  it("drops the unused media dependencies", () => {
    for (const dep of ["expo-audio", "expo-video", "expo-image"]) {
      expect(pkg.dependencies[dep]).toBeUndefined();
    }
  });
});

describe("OPS-003 EAS release profiles", () => {
  it("auto-increments the production APK version code", () => {
    expect(resolveProfile("production-apk").autoIncrement).toBe(true);
    expect(eas.cli.appVersionSource).toBe("remote");
  });

  it("has an internal preview APK profile", () => {
    const preview = resolveProfile("preview");
    expect(preview.distribution).toBe("internal");
    expect(preview.android).toEqual({ buildType: "apk" });
  });

  it("sets an explicit https API base URL on every buildable profile", () => {
    for (const name of ["preview", "production-apk"]) {
      const url = resolveProfile(name).env?.EXPO_PUBLIC_API_BASE_URL ?? "";
      expect(url, name).toMatch(/^https:\/\/[^/]+/);
    }
  });
});

describe("OPS-004 one Node version everywhere", () => {
  it("pins Node 22 in .nvmrc, package.json engines, eas.json and render.yaml", () => {
    expect(nvmrc).toBe("22");
    expect(major(pkg.engines.node)).toBe(nvmrc);
    expect(major(resolveProfile("production-apk").node as string)).toBe(nvmrc);
    expect(read("render.yaml")).toMatch(/NODE_VERSION\s*\n\s*value:\s*"22"/);
  });
});

describe("QA-001 CI workflow", () => {
  const ci = read(".github/workflows/ci.yml");

  it("runs on pull requests and pushes to main", () => {
    expect(ci).toMatch(/pull_request:/);
    expect(ci).toMatch(/push:\s*\n\s*branches:\s*\[main\]/);
  });

  it("has a verify job that installs from the lockfile and runs every gate", () => {
    expect(ci).toMatch(/^\s{2}verify:/m);
    expect(ci).toMatch(/node-version-file: \.nvmrc/);
    for (const step of [
      "pnpm install --frozen-lockfile",
      "pnpm check",
      "pnpm lint",
      "pnpm test",
      "pnpm build",
    ]) {
      expect(ci).toContain(step);
    }
  });
});

describe("DEBT-004 generated output stays out of git", () => {
  const ignored = (p: string) => {
    try {
      execFileSync("git", ["check-ignore", "-q", "--no-index", p], { cwd: root });
      return true;
    } catch {
      return false;
    }
  };

  it("ignores dist-web and new offline packs but keeps the London pack", () => {
    expect(ignored("dist-web/index.html")).toBe(true);
    expect(ignored("server/nexora/offline-data/paris/tiles.pmtiles")).toBe(true);
    expect(ignored("server/nexora/offline-data/london/tiles.pmtiles")).toBe(false);
  });
});

describe("SEC-002 client half: no Manus login, tRPC or template leftovers", () => {
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
    );
  const clientFiles = ["app", "components", "hooks", "lib", "constants"]
    .flatMap(walk)
    .filter((f) => /\.(tsx?|jsx?)$/.test(f));

  it("has no OAuth route under app/", () => {
    const routes = walk("app");
    expect(routes.filter((f) => /oauth/i.test(f))).toEqual([]);
    expect(read("app/_layout.tsx")).not.toMatch(/oauth|trpc|QueryClient|ManusRuntime/i);
  });

  it("deletes the Manus auth, tRPC client and unused template modules", () => {
    for (const f of [
      "app/oauth/callback.tsx",
      "lib/_core/api.ts",
      "lib/_core/auth.ts",
      "lib/_core/manus-runtime.ts",
      "lib/trpc.ts",
      "hooks/use-auth.ts",
      "components/hello-wave.tsx",
      "components/parallax-scroll-view.tsx",
      "components/external-link.tsx",
      "components/haptic-tab.tsx",
      "components/ui/collapsible.tsx",
    ]) {
      expect(existsSync(join(root, f)), f).toBe(false);
    }
  });

  it("no client module imports tRPC, React Query, superjson, secure storage or the removed modules", () => {
    const banned =
      /from\s+["'](@trpc\/[^"']+|@tanstack\/react-query|superjson|expo-secure-store|@\/lib\/trpc|@\/lib\/_core\/(api|auth|manus-runtime)|@\/hooks\/use-auth)["']/;
    expect(clientFiles.filter((f) => banned.test(read(f)))).toEqual([]);
  });

  it("keeps getApiBaseUrl in constants/oauth.ts but no OAuth helpers", () => {
    const src = read("constants/oauth.ts");
    expect(src).toMatch(/export function getApiBaseUrl\(/);
    expect(src).not.toMatch(/getLoginUrl|startOAuthLogin|getRedirectUri|SESSION_TOKEN_KEY|OAUTH_PORTAL_URL|APP_ID/);
  });

  it("drops the tRPC, React Query, superjson and secure-store dependencies", () => {
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const dep of [
      "@trpc/client",
      "@trpc/react-query",
      "@trpc/server",
      "@tanstack/react-query",
      "superjson",
      "expo-secure-store",
    ]) {
      expect(all[dep], dep).toBeUndefined();
    }
  });

  it("does not serialize Manus OAuth settings into the app bundle", () => {
    const extra = (config.extra ?? {}) as Record<string, unknown>;
    for (const key of ["oauthPortalUrl", "oauthServerUrl", "appId"]) {
      expect(extra[key], key).toBeUndefined();
    }
    expect(read("app.config.ts")).not.toMatch(/MANUS_OAUTH|VITE_APP_ID|VITE_OAUTH|OAUTH_SERVER_URL/);
  });
});

describe("UX-003 release identifier for the live-start acknowledgement", () => {
  it("moves the app version past the fixed 1.0.0 so the next build re-asks", () => {
    expect(config.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(config.version).not.toBe("1.0.0");
  });

  it("documents the per-release version bump", () => {
    expect(read("docs/RELEASE.md")).toMatch(/version.*app\.config\.ts|app\.config\.ts.*version/i);
  });
});

describe("V4-REL-04 every build records the commit it was made from", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function commitWith(env: Record<string, string>) {
    vi.stubEnv("EXPO_PUBLIC_NEXORA_COMMIT", "");
    vi.stubEnv("EAS_BUILD_GIT_COMMIT_HASH", "");
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    vi.resetModules();
    const { default: cfg } = await import("../app.config");
    return (cfg.extra as Record<string, unknown>).commit;
  }

  it("uses EXPO_PUBLIC_NEXORA_COMMIT when it is set", async () => {
    expect(await commitWith({ EXPO_PUBLIC_NEXORA_COMMIT: "05EEACA66EB5" })).toBe("05eeaca66eb5");
  });

  it("falls back to the commit EAS Build reports for a git upload", async () => {
    const sha = "05eeaca66eb5d5d67af53688361bb96f327ace0e";
    expect(await commitWith({ EAS_BUILD_GIT_COMMIT_HASH: sha })).toBe(sha);
  });

  it("prefers the explicit value over the EAS one", async () => {
    expect(
      await commitWith({ EXPO_PUBLIC_NEXORA_COMMIT: "abc1234", EAS_BUILD_GIT_COMMIT_HASH: "def5678" }),
    ).toBe("abc1234");
  });

  it('says "unknown" rather than inventing a commit, and ignores values that are not a hash', async () => {
    expect(await commitWith({})).toBe("unknown");
    expect(await commitWith({ EXPO_PUBLIC_NEXORA_COMMIT: "main" })).toBe("unknown");
    expect(await commitWith({ EXPO_PUBLIC_NEXORA_COMMIT: "abc" })).toBe("unknown");
  });

  it("makes EAS refuse a build from uncommitted changes, so the recorded commit is the real source", () => {
    expect(eas.cli.requireCommit).toBe(true);
  });

  it("documents a build command that uploads from git, not with EAS_NO_VCS", () => {
    const release = read("docs/RELEASE.md");
    expect(release).toMatch(/eas-cli build -p android --profile production-apk/);
    const commands = release.split("\n").filter((l) => /eas-cli build/.test(l));
    expect(commands.length).toBeGreaterThan(0);
    for (const line of commands) expect(line).not.toMatch(/EAS_NO_VCS\s*=\s*['"]?1/);
    expect(release).toMatch(/extra\.commit/);
    expect(release).toMatch(/sha256/i);
  });
});

describe("V5-REL-02 production APKs fail closed without a commit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function loadWith(env: Record<string, string>) {
    for (const k of [
      "EXPO_PUBLIC_NEXORA_COMMIT",
      "EAS_BUILD_GIT_COMMIT_HASH",
      "EAS_BUILD",
      "EAS_BUILD_PROFILE",
    ])
      vi.stubEnv(k, "");
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    vi.resetModules();
    const { default: cfg } = await import("../app.config");
    return (cfg.extra as Record<string, unknown>).commit;
  }

  it("refuses a production-apk build on the EAS worker when the commit is unknown", async () => {
    await expect(loadWith({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "production-apk" })).rejects.toThrow(
      /V5-REL-02.*no git commit/,
    );
    await expect(
      loadWith({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "production-apk", EAS_BUILD_GIT_COMMIT_HASH: "main" }),
    ).rejects.toThrow(/V5-REL-02/);
  });

  it("builds production-apk when EAS reports the commit", async () => {
    const sha = "cf35377a1b2c3d4e5f60718293a4b5c6d7e8f901";
    expect(
      await loadWith({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "production-apk", EAS_BUILD_GIT_COMMIT_HASH: sha }),
    ).toBe(sha);
  });

  it("does not block local evaluation, eas-cli on the PC, or the preview profile", async () => {
    // eas-cli evaluates app.config.ts on the PC before upload; EAS_BUILD is unset there.
    expect(await loadWith({ EAS_BUILD_PROFILE: "production-apk" })).toBe("unknown");
    expect(await loadWith({ EAS_BUILD: "true", EAS_BUILD_PROFILE: "preview" })).toBe("unknown");
    expect(await loadWith({})).toBe("unknown");
  });

  it("documents waiting for green CI on the exact commit and recording sha256 and the CI run id", () => {
    const release = read("docs/RELEASE.md");
    expect(release).toMatch(/gh run list --commit/);
    expect(release).toMatch(/CI run id/i);
    expect(release).toMatch(/sha256/i);
  });
});

describe("V5-QA-01 / V5-OPS-01 CI gates", () => {
  const ci = read(".github/workflows/ci.yml");

  it("makes the MapLibre browser suite fail on CI instead of skipping", () => {
    expect(ci).toMatch(/NEXORA_REQUIRE_BROWSER:\s*"1"/);
    expect(read("tests/map3d-runtime.test.ts")).toMatch(/NEXORA_REQUIRE_BROWSER === "1"/);
  });

  it("uses actions that run on Node 24, not the deprecated Node 20 majors", () => {
    expect(ci).toMatch(/actions\/checkout@v7/);
    expect(ci).toMatch(/actions\/setup-node@v7/);
    expect(ci).toMatch(/pnpm\/action-setup@v5/);
    expect(ci).not.toMatch(/@v4\b/);
  });
});
