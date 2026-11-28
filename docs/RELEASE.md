# NEXORA Maps — release and rollback

How to ship the backend and the Android APK, and how to undo either. Nothing here publishes to an app store.

## 1. Before any release

1. The change is merged to `main` through a pull request whose **CI / verify** check is green
   (`.github/workflows/ci.yml`: install from the lockfile, typecheck, lint, tests, server build).
2. Render has finished deploying that commit and is healthy:
   - `https://nexora-api-cfoh.onrender.com/api/nexora/capabilities` returns HTTP 200
     (the first call after 15 idle minutes can take up to a minute while the free instance wakes up);
   - the response still lists search as configured.

One-time owner settings (GitHub and Render dashboards, not code):
- GitHub, Settings > Branches: protect `main` and make the `verify` check required.
- Render, nexora-api > Settings > Build & Deploy: set Auto-Deploy to "After CI checks pass" if the plan offers it.
  Otherwise Render deploys on every push to `main`, so only merge green PRs.

## 2. Backend (Render)

Merging to `main` deploys automatically from `render.yaml`. To check a deploy, open the nexora-api service's
**Events** tab in Render and match the commit SHA.

**Roll back the backend** with either:
- Render > nexora-api > Events > pick the previous good deploy > **Rollback**. This is fastest, but the next push to
  `main` deploys again, so follow up with a revert.
- `git revert <bad-sha>` on a branch, open a PR, merge it once CI is green. Render then deploys the revert.

## 3. Android APK (EAS)

Profiles in `eas.json` (both build an internal-distribution APK on Node 22 and set
`EXPO_PUBLIC_API_BASE_URL=https://nexora-api-cfoh.onrender.com` explicitly):

| Profile | Use |
|---|---|
| `preview` | A test APK from a branch, before merging |
| `production-apk` | The build Andrew installs; the Android version code auto-increments on every build |

**Bump the app version before every release build.** Raise `version` in `app.config.ts` (for example
`1.1.0` to `1.2.0`) in the release PR. The live-start acknowledgement is keyed to that value (UX-003), so testers
are asked to acknowledge again on the first live start of a new release. The Android version code still
auto-increments by itself.

Builds use the owner's EAS quota, so **each build needs Andrew's typed approval** in the project thread.

### Every build records its commit (V4-REL-04)

Each APK carries the git commit it was built from in `extra.commit` (`app.config.ts`), readable in the app through
`Constants.expoConfig.extra.commit`. The value comes from, in order:

1. `EXPO_PUBLIC_NEXORA_COMMIT`, if set where the bundle is built (a local `expo export` or `expo run`);
2. `EAS_BUILD_GIT_COMMIT_HASH`, which EAS Build sets on its worker when the project is uploaded from git;
3. otherwise the literal `unknown`. An APK that says `unknown` cannot be traced to a commit and must not be used for
   device test results.

Builds are therefore uploaded **from git**, not with `EAS_NO_VCS=1` (which is why build 5, 1.2.0, has
`gitCommitHash: null` and no known source). `eas.json` sets `cli.requireCommit: true`, so EAS refuses to build while
there are uncommitted changes: what is built is exactly the commit that is recorded. Since V5-REL-02 the config also fails
closed: on the EAS worker (`EAS_BUILD=true`) a `production-apk` build whose commit is `unknown` stops with
"NEXORA release guard (V5-REL-02)" instead of producing an untraceable APK. The guard does not run when the config is
evaluated on the PC or for the `preview` profile. Showing the commit in
Settings is a one-line follow-up in `components/nexora/Panels.tsx`.

### Cut a build

From the working copy on Andrew's PC, in PowerShell (`npx.ps1` is blocked, so use `npx.cmd`):

```powershell
cd C:\Users\andre\Documents\NEXORA-Maps
Remove-Item Env:EAS_NO_VCS -ErrorAction SilentlyContinue   # an old session may still have it set
git switch main
git pull
git status            # must say "nothing to commit, working tree clean"
git rev-parse HEAD    # note this SHA
gh run list --commit (git rev-parse HEAD) --workflow CI   # wait until verify is "completed  success"
npx.cmd eas-cli build -p android --profile production-apk --non-interactive --no-wait
```

**Wait for green CI on the exact commit before building (V5-REL-02).** Build 9 (1.3.2) was started 27 seconds after
CI began on `cf35377`, so it was built before anyone knew the commit passed. Run
`gh run list --commit <sha> --workflow CI` (or open Actions on GitHub and filter by the SHA) and start the EAS build
only when the `verify` run for that SHA shows **completed / success**. A run on a different commit, a run still in
progress, or a cancelled run does not count. Note its **CI run id** (the number in the run URL) for the build row.

Use `--profile preview` for a branch test build (switch to the branch instead of `main`, and push it first so the
commit exists on GitHub).

If `git status` lists files you want to keep but not ship, stash them (`git stash -u`) and `git stash pop` after the
build has been uploaded. Untracked evidence folders (for example `docs/screenshots/apk-*`) also count as changes.

### Record the build

After the build finishes, add a row to "Builds under test" in [DEVICE_TEST_PLAN.md](DEVICE_TEST_PLAN.md) with:
- EAS build id and profile,
- commit: the SHA from `git rev-parse HEAD`; it must match the build's Git commit on expo.dev
  (or `gitCommitHash` from `eas build:view <id> --json`),
- version and version code shown on the EAS build page,
- APK sha256, from the downloaded file: `Get-FileHash -Algorithm SHA256 <file>.apk` (PowerShell) or
  `sha256sum <file>.apk`; record it before installing, and check it again on any copy that is shared,
- CI run id of the green `verify` run on that commit (from `gh run list --commit <sha>`),
- date, and the emulator or phone it was installed on.

**Roll back the APK** by reinstalling the previous build: open the earlier build id on expo.dev
(account `epps1994`, project `nexora`), download its APK and `adb install -r -d <file>.apk` (`-d` allows the lower
version code). If the problem is in the backend, roll back Render instead; the APK does not need to change.

## 4. After a release

- Run the device checks for the build in [DEVICE_TEST_PLAN.md](DEVICE_TEST_PLAN.md) and record the outcomes.
- Live guidance stays "unverified for road use" until LG-1 to LG-10 pass on a physical phone.
