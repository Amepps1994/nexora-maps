/**
 * V5-UX-02: one place that turns the app config (app.config.ts `version` and `extra.commit`)
 * into the strings the app shows and sends. Before this, Settings > About said "v0.1" and the
 * map WebView's user agent said 0.1 whatever the installed release was.
 *
 * Pure so tests can call it without Expo; callers pass `Constants.expoConfig`.
 */
export const APP_HOMEPAGE = "https://github.com/Amepps1994/nexora-maps";

export type AppIdentity = {
  /** Release version, e.g. "1.3.2", or "unknown". */
  version: string;
  /** First 7 characters of the build commit, or "unknown". */
  commit: string;
  /** Settings > About subtitle. */
  about: string;
  /**
   * User agent for the map WebView. It names the app, its version and a contact page, as the
   * OpenStreetMap tile usage policy asks of apps (GEO-003), and never imitates a browser.
   */
  userAgent: string;
};

export function appIdentity(
  config?: { version?: string | null; extra?: { commit?: unknown } | null } | null,
): AppIdentity {
  const version = config?.version?.toString().trim() || "unknown";
  const raw = config?.extra?.commit;
  const commit =
    typeof raw === "string" && /^[0-9a-f]{7,40}$/i.test(raw.trim())
      ? raw.trim().slice(0, 7).toLowerCase()
      : "unknown";
  return {
    version,
    commit,
    about: `Version ${version} · build ${commit}`,
    userAgent: `NEXORA-Maps/${version} (+${APP_HOMEPAGE}; build ${commit})`,
  };
}
