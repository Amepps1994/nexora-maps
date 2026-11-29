/**
 * Expo config plugin: Android backup rules for NEXORA Maps (V6-PRIV-02).
 *
 * NEXORA's on-device data (AsyncStorage: saved places, Home/Work, optional trip history,
 * preferences; files/offline: offline map regions) is location-revealing or large and
 * re-downloadable, so none of it should leave the phone in an Android backup. The user's way
 * to move it is the in-app Export (docs/PRIVACY_DATA_FLOWS.md).
 *
 *  - android:allowBackup="false" (set in app.config.ts) turns off Auto Backup and adb backup.
 *  - On Android 12+ (API 31+) allowBackup="false" does NOT stop device-to-device transfer, so
 *    android:dataExtractionRules excludes every domain from both cloud-backup and device-transfer.
 *  - android:fullBackupContent does the same for Android 11 and lower, in case allowBackup is
 *    ever turned back on.
 *
 * Package name, scheme and signing are untouched.
 */
const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

/** Every backup domain Android defines. */
const DOMAINS = ["root", "file", "database", "sharedpref", "external"];

const excludes = (indent) =>
  DOMAINS.map((d) => `${indent}<exclude domain="${d}" path="." />`).join("\n");

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<!-- NEXORA (V6-PRIV-02): Android 12+. No app data in cloud backup or device-to-device transfer. -->
<data-extraction-rules>
  <cloud-backup>
${excludes("    ")}
  </cloud-backup>
  <device-transfer>
${excludes("    ")}
  </device-transfer>
</data-extraction-rules>
`;

const FULL_BACKUP_CONTENT = `<?xml version="1.0" encoding="utf-8"?>
<!-- NEXORA (V6-PRIV-02): Android 11 and lower. No app data in backups. -->
<full-backup-content>
${excludes("  ")}
</full-backup-content>
`;

const FILES = {
  "nexora_data_extraction_rules.xml": DATA_EXTRACTION_RULES,
  "nexora_backup_rules.xml": FULL_BACKUP_CONTENT,
};

const BACKUP_ATTRIBUTES = [
  "android:allowBackup",
  "android:dataExtractionRules",
  "android:fullBackupContent",
];

/** Set the backup attributes on the <application> element. Exported for tests. */
function applyBackupAttributes(manifest) {
  const app = manifest.application && manifest.application[0];
  if (!app) throw new Error("with-android-privacy: no <application> in AndroidManifest.xml");
  app.$ = app.$ || {};
  app.$["android:allowBackup"] = "false";
  app.$["android:dataExtractionRules"] = "@xml/nexora_data_extraction_rules";
  app.$["android:fullBackupContent"] = "@xml/nexora_backup_rules";
  // A dependency manifest that sets any of these must not win the manifest merge.
  const replace = new Set(
    String(app.$["tools:replace"] || "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  );
  for (const a of BACKUP_ATTRIBUTES) replace.add(a);
  app.$["tools:replace"] = [...replace].join(",");
  manifest.$ = manifest.$ || {};
  manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
  return manifest;
}

function withAndroidPrivacy(config) {
  config = withDangerousMod(config, [
    "android",
    async (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, "app/src/main/res/xml");
      await fs.promises.mkdir(dir, { recursive: true });
      for (const [name, body] of Object.entries(FILES)) {
        await fs.promises.writeFile(path.join(dir, name), body);
      }
      return c;
    },
  ]);
  config = withAndroidManifest(config, (c) => {
    applyBackupAttributes(c.modResults.manifest);
    return c;
  });
  return config;
}

module.exports = withAndroidPrivacy;
module.exports.applyBackupAttributes = applyBackupAttributes;
module.exports.FILES = FILES;
module.exports.DOMAINS = DOMAINS;
module.exports.BACKUP_ATTRIBUTES = BACKUP_ATTRIBUTES;
