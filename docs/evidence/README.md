# Dated test evidence (historical)

These are raw command outputs saved on the date in the folder name. They describe the code **as it was then**,
not the current `main`, so do not quote them as current results (DOC-002).

| File | What it shows | Context |
|---|---|---|
| `2026-11-26/test-output.txt` | `vitest run` on the original export: 139 tests passed, 1 skipped | First import of the project |
| `2026-11-27/test-output.txt` | `vitest run` after the multi-stop itinerary slice: 181 passed, 1 skipped | [itinerary-validation-2026-11-27.md](../itinerary-validation-2026-11-27.md) |

Current results come from CI: the **CI / verify** check on the commit in question (GitHub, Actions tab), which runs
`pnpm check`, `pnpm lint`, `pnpm test` and `pnpm build`. Record that run next to each build in
[DEVICE_TEST_PLAN.md](../DEVICE_TEST_PLAN.md).
