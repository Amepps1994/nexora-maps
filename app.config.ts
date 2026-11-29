// Load environment variables with proper priority (system > .env)
import "./scripts/load-env.js";
import type { ExpoConfig } from "expo/config";

// Bundle ID format: space.manus.<project_name_dots>.<timestamp>
// e.g., "my-app" created at 2024-01-15 10:30:45 -> "space.manus.my.app.t20240115103045"
// Bundle ID can only contain letters, numbers, and dots
// Android requires each dot-separated segment to start with a letter
const rawBundleId = "space.manus.nexora.t265420090014141";
const bundleId =
  rawBundleId
    .replace(/[-_]/g, ".") // Replace hyphens/underscores with dots
    .replace(/[^a-zA-Z0-9.]/g, "") // Remove invalid chars
    .replace(/\.+/g, ".") // Collapse consecutive dots
    .replace(/^\.+|\.+$/g, "") // Trim leading/trailing dots
    .toLowerCase()
    .split(".")
    .map((segment) => {
      // Android requires each segment to start with a letter
      // Prefix with 'x' if segment starts with a digit
      return /^[a-zA-Z]/.test(segment) ? segment : "x" + segment;
    })
    .join(".") || "space.manus.app";
// Extract timestamp from bundle ID and prefix with "manus" for deep link scheme
// e.g., "space.manus.my.app.t20240115103045" -> "manus20240115103045"
const timestamp = bundleId.split(".").pop()?.replace(/^t/, "") ?? "";
const schemeFromBundleId = `manus${timestamp}`;

const env = {
  // App branding - update these values directly (do not use env vars)
  appName: "NEXORA Maps",
  appSlug: "nexora",
  // S3 URL of the app logo - set this to the URL returned by generate_image when creating custom logo
  // Leave empty to use the default icon from assets/images/icon.png
  logoUrl:
    "https://files.manuscdn.com/user_upload_by_module/session_file/310519664104693843/jZujWJpKIAkArkxY.png",
  scheme: schemeFromBundleId,
  iosBundleId: bundleId,
  androidPackage: bundleId,
};

// Expo serializes this browser-safe subset into native and web bundles. Server secrets must
// never enter this object. The Manus OAuth values were removed with the login stack (SEC-002).
const publicRuntime = {
  // Native builds need an absolute API URL. Every eas.json build profile sets EXPO_PUBLIC_API_BASE_URL
  // explicitly (OPS-003); this fallback to the Render-hosted backend (render.yaml) only covers local runs.
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL || "https://nexora-api-cfoh.onrender.com",
};

// Car displays (docs/CAR_DISPLAYS.md). Android Auto is built in; CarPlay stays off until
// Apple grants the CarPlay navigation entitlement, then build with NEXORA_CARPLAY=1.
// Both are unverified for road use until tested in a real car.
const carDisplays = {
  androidAuto: process.env.NEXORA_ANDROID_AUTO !== "0",
  carPlay: process.env.NEXORA_CARPLAY === "1",
};

// Release provenance (V4-REL-04): the git commit this build was made from, so an installed APK can be
// matched to its source. EXPO_PUBLIC_NEXORA_COMMIT wins when set; on EAS Build the worker sets
// EAS_BUILD_GIT_COMMIT_HASH when the build is uploaded from git (no EAS_NO_VCS, see docs/RELEASE.md).
// "unknown" means the build cannot be traced to a commit.
const commit =
  [process.env.EXPO_PUBLIC_NEXORA_COMMIT, process.env.EAS_BUILD_GIT_COMMIT_HASH]
    .map((v) => v?.trim().toLowerCase())
    .find((v) => !!v && /^[0-9a-f]{7,40}$/.test(v)) ?? "unknown";

// V5-REL-02: fail closed. A production APK that cannot be traced to a commit must not be built, so the
// config refuses to load on the EAS Build worker (EAS_BUILD=true) for the production-apk profile when no
// commit is known (for example an upload with EAS_NO_VCS=1). EAS_BUILD is only set on the worker, never
// when eas-cli evaluates this file on the PC, so local runs, `expo start` and the PC side of `eas build`
// are unaffected. Use EXPO_PUBLIC_NEXORA_COMMIT only for local builds, not to bypass this.
if (
  process.env.EAS_BUILD === "true" &&
  process.env.EAS_BUILD_PROFILE === "production-apk" &&
  commit === "unknown"
) {
  throw new Error(
    "NEXORA release guard (V5-REL-02): production-apk build has no git commit. " +
      "Build from a clean git checkout without EAS_NO_VCS (docs/RELEASE.md §3).",
  );
}

const config: ExpoConfig = {
  name: env.appName,
  slug: env.appSlug,
  owner: "epps1994",
  // Bump on every release build (docs/RELEASE.md): the live-start acknowledgement is keyed
  // to this value (UX-003), so a new version asks again.
  version: "1.5.2",
  extra: { ...publicRuntime, carDisplays, commit, eas: { projectId: "97028c96-a8c6-4a91-9b16-ce0f465a5c0b" } },
  orientation: "default",
  icon: "./assets/images/icon.png",
  scheme: env.scheme,
  userInterfaceStyle: "automatic",
  ios: {
    supportsTablet: true,
    bundleIdentifier: env.iosBundleId,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    adaptiveIcon: {
      backgroundColor: "#0B1220",
      foregroundImage: "./assets/images/android-icon-foreground.png",
      backgroundImage: "./assets/images/android-icon-background.png",
      monochromeImage: "./assets/images/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
    package: env.androidPackage,
    permissions: [
      "POST_NOTIFICATIONS",
      "ACCESS_COARSE_LOCATION",
      "ACCESS_FINE_LOCATION",
    ],
    // V6-PRIV-02: no Android backup of NEXORA's data (plugins/with-android-privacy.js adds the
    // backup and data-extraction rules that also cover Android 12+ device transfer).
    allowBackup: false,
    // Permissions NEXORA does not use, stripped even if the Expo template or a dependency merges
    // them in. Rationale per permission: docs/PRIVACY_SECURITY.md "Android permission inventory".
    blockedPermissions: [
      // PRIV-001: voice guidance is text-to-speech only; NEXORA never records audio.
      "android.permission.RECORD_AUDIO",
      // V6-PRIV-02: Expo template; draws no overlay over other apps.
      "android.permission.SYSTEM_ALERT_WINDOW",
      // V6-PRIV-02: expo-file-system / template; all files live in app-private storage and
      // export uses the system share sheet.
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      // V6-PRIV-02: expo-notifications reschedules timed notifications after reboot; NEXORA only
      // shows an immediate guidance card while guidance runs, so nothing needs restoring.
      "android.permission.RECEIVE_BOOT_COMPLETED",
      // V6-PRIV-02: no sign-in, so no biometric prompt.
      "android.permission.USE_BIOMETRIC",
      "android.permission.USE_FINGERPRINT",
    ],
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          {
            scheme: env.scheme,
            host: "*",
          },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  web: {
    bundler: "metro",
    output: "static",
    favicon: "./assets/images/favicon.png",
  },
  plugins: [
    "expo-asset",
    "expo-router",
    [
      "expo-location",
      {
        locationWhenInUsePermission:
          "Allow NEXORA to use your foreground location for planning and live turn-by-turn guidance while the app is open.",
      },
    ],
    [
      "expo-splash-screen",
      {
        image: "./assets/images/splash-icon.png",
        imageWidth: 200,
        resizeMode: "contain",
        backgroundColor: "#ffffff",
        dark: {
          backgroundColor: "#000000",
        },
      },
    ],
    ["./plugins/with-car-displays.js", carDisplays],
    "./plugins/with-android-privacy.js",
    carDisplays.carPlay
      ? (["expo-font", { ios: { fonts: ["./assets/fonts/nexora_car_icons.ttf"] } }] as [
          string,
          unknown,
        ])
      : "expo-font",
    "expo-status-bar",
    "expo-web-browser",
    [
      "expo-build-properties",
      {
        android: {
          minSdkVersion: 24,
          // SDK 58 turns R8 on by default for release builds. Keep it off until a release
          // APK has been tested with R8 (reflection in the car/nitro modules may need keep rules).
          enableMinifyInReleaseBuilds: false,
        },
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
};

export default config;
