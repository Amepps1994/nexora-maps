// https://docs.expo.dev/guides/using-eslint/
//
// V6-QA-01: `expo lint` with no paths only lints src/, app/ and components/, so hooks/, lib/,
// server/, shared/, scripts/ and tests/ were never linted. `pnpm lint` now runs ESLint over the
// whole repository with --max-warnings 0, and each part gets the context it really runs in.
import { defineConfig } from "eslint/config";
import expoConfig from "eslint-config-expo/flat.js";
import { createRequire } from "node:module";

// `globals` comes with eslint-config-expo (not a direct dependency), so resolve it from there.
const globals = createRequire(import.meta.resolve("eslint-config-expo/flat.js"))("globals");

/** Client code ships in the app bundle: it must never pull in the Express server. */
const NO_SERVER_IN_CLIENT = {
  group: ["@/server/*", "**/server/*", "**/server/**", "express"],
  message: "Server code runs on Render only; the app bundle must not import it.",
};
const NATIVE_MODULES = ["react-native", "react-native-*", "expo", "expo-*", "@expo/*", "@react-native-*/*"];

export default defineConfig([
  expoConfig,
  {
    ignores: [
      "dist/*",
      "dist-*/*",
      ".expo/*",
      // Vendored, minified third-party map libraries, served as-is (see THIRD_PARTY_NOTICES.md
      // in that folder). They are not authored here and are not reformatted or linted.
      "server/nexora/map-assets/*",
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },

  // Node: the API server, build/dev scripts and config files. No browser globals, and
  // process.env is read at run time (expo/no-dynamic-env-var is about Metro inlining
  // EXPO_PUBLIC_* values into the app bundle, which does not apply here).
  {
    files: [
      "server/**/*.{ts,js}",
      "scripts/**/*.{js,mjs,cjs,ts}",
      "*.config.{js,ts,mjs,cjs}",
      "tests/**/*.{ts,tsx,js}",
    ],
    languageOptions: { globals: { ...globals.node } },
    rules: { "expo/no-dynamic-env-var": "off" },
  },
  {
    files: ["server/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [...NATIVE_MODULES, "@/hooks/*", "@/lib/*", "@/components/*", "**/hooks/*", "**/lib/*", "**/components/*"],
              message: "The server must not depend on app or native code; share it through shared/.",
            },
          ],
        },
      ],
    },
  },

  // shared/: pure TypeScript used by both the app and the server. It must not reach
  // native modules, Node APIs, the server or the app's own hooks and components.
  {
    files: ["shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [...NATIVE_MODULES, "node:*", "fs", "fs/*", "path", "crypto", "http", "net"],
              message: "shared/ runs in the app and on the server: no native or Node-only modules.",
            },
            {
              group: ["@/hooks/*", "@/lib/*", "@/components/*", "@/server/*", "**/hooks/*", "**/lib/*", "**/components/*", "**/server/*"],
              message: "shared/ is the bottom layer: it must not import app or server code.",
            },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "Buffer", message: "Node-only; shared/ also runs in the app." },
        { name: "process", message: "Read configuration in the app or server and pass it in." },
        { name: "require", message: "Use an import." },
      ],
    },
  },

  // The app: hooks/, lib/, components/, app/, constants/.
  {
    files: ["hooks/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "app/**/*.{ts,tsx}", "constants/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [NO_SERVER_IN_CLIENT] }],
    },
  },

  // tests/support/mini-react.ts implements React's hooks for the component tests; the hook
  // rules are for code that calls them, not for their implementation.
  {
    files: ["tests/support/mini-react.ts"],
    rules: { "react-hooks/refs": "off", "react-hooks/exhaustive-deps": "off" },
  },

  // Asynchronous controller code: an unobserved rejection is an unhandled rejection in the app
  // and, in Express 4, a crashed request (the router does not catch async handlers). These need
  // type information, so they run over the authored hooks/lib/server/shared code only.
  {
    files: ["hooks/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "server/**/*.ts", "shared/**/*.ts"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
    },
  },
]);
