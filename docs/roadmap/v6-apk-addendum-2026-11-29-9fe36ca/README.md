# NEXORA Maps — V6 roadmap addendum for APK 1.5.1 (baseline `9fe36ca`)

Written 29 November 2026. **Documentation only.** This is an addendum to V6, not a restart of V6 and not a "V7".
App version 1.5.1 (versionCode 12) and roadmap version V6 describe different things.

Nothing in this folder was produced by installing or running the APK, building the app, running a device or emulator,
contacting production providers, or querying EAS / Play Console / TestFlight. No application source was changed.

## Files

| File | What it is |
|---|---|
| [README.md](README.md) | This index, the evidence register and the limits of the evidence |
| [EVIDENCE_REGISTER.csv](EVIDENCE_REGISTER.csv) | Every piece of evidence used, with source, date, kind and what it does and does not prove |
| [AUDIT_FINDINGS.md](AUDIT_FINDINGS.md) | Chronological findings of this addendum (kept apart from the work queue) |
| [RECONCILIATION_V5_V6.csv](RECONCILIATION_V5_V6.csv) | V5-through-V6 reconciliation: 119 inherited cf35377 rows + 27 V6/post-V6 rows, with separate implementation / automated / native / owner fields |
| [BACKLOG.csv](BACKLOG.csv) | Clean current work queue: Packets 1 to 5 with ID, trigger, evidence, confidence, status, dependencies, acceptance, remaining estimate, evidence needed |
| [MILESTONES.md](MILESTONES.md) | Dependency-ordered milestones M1 to M6 |
| [VALIDATION.md](VALIDATION.md) | Current validation record: what was actually checked on 29 Nov 2026, and what is historical |
| [DEVICE_MATRIX.md](DEVICE_MATRIX.md) | Safe device protocol and matrix for the 1.5.1 artifact |
| [PRIVACY_ACCESSIBILITY_REVIEW.md](PRIVACY_ACCESSIBILITY_REVIEW.md) | Packet 2 review: data flows, manifest, backup, deep links, accessibility |
| [RELEASE_OPS_COMMERCIAL_GATES.md](RELEASE_OPS_COMMERCIAL_GATES.md) | Packets 3 and 4: artifact proof, store planning, operations, costs, commercial gates |
| [CLAUDE_CODE_PROMPT_V6_ADDENDUM.txt](CLAUDE_CODE_PROMPT_V6_ADDENDUM.txt) | Revised work brief for the next implementation session |

## Inputs and what was not available

| Input | Available here? | Notes |
|---|---|---|
| Repository `main` at `9fe36ca45fd6ce889c0f51376b79e0db6471ab24` (Release 1.5.1, PR #48) | Yes | Cloned from GitHub; history back to V2 |
| Owner brief `NEXORA-Maps_Claude_Code_Prompt_V6_Updated_1.5.1.txt` (29 Nov 2026) | Yes | Source of the APK static-inspection facts (sha256, signer, manifest, alignment). Those facts are **owner-supplied** and were not re-derived here: the APK file is not in this environment |
| `docs/roadmap/v6-audit-2026-11-28-65ab9cf/` | **No** | Exists only untracked on Andrew's PC. Its MASTER_PROMPT / original V6 requirement wording was not read |
| `docs/roadmap/post-v6-update-2026-11-29-af4f01f/` (UPDATED_ROADMAP, UPDATED_BACKLOG.csv, the 276-row UPDATED_HISTORICAL_RECONCILIATION.csv, completion reviews, VALIDATION.md) | **No** | Same: untracked on the PC |
| ChatGPT shared audit conversation | Not opened | Deliberately not fetched |
| GitHub Actions run 46270151538 (CI on `9fe36ca`) | Yes | Read via the GitHub API on 29 Nov 2026 |

Consequences of the missing folders:

1. The **276-row historical reconciliation is not in this repository**, so it could not be merged row-by-row. The
   reconciliation here is built from the last committed backlog (`reaudit-2026-11-28-cf35377/PRIORITISED_BACKLOG.csv`,
   119 rows) plus the V6 and post-V6 IDs. When the PC folders are committed (or copied into the project files), any
   row present there and absent from `RECONCILIATION_V5_V6.csv` must be carried forward unchanged, not dropped.
2. The V6 IDs that appear only in the PC documents (V6-QA-01, V6-SUPPLY-01, V6-PRIV-01/02, V6-A11Y-01/02, V6-REL-01,
   V6-IOS-01, V6-PROV-01, V6-OPS-01, V6-PERF-01, V6-ARCH-01, V6-MON-01..03) are described here from the owner brief.
   Their original acceptance wording may be fuller; where it differs, the original wording wins and this file should
   be corrected.
3. Those two untracked folders will also block the next `requireCommit` EAS build on the PC (see RELEASE.md and
   project memory), so committing them through a docs PR is recommended.

## Four separate identities (do not merge them)

| Identity | Current evidence | Strength |
|---|---|---|
| Embedded client identity | 1.5.1 APK carries build SHA `9fe36ca…` (owner static inspection) | Corroborates a claim; not proof of what was compiled |
| Verified source history | `9fe36ca` is on `main`, CI run 46270151538 green on that exact SHA (push, 13:57Z) | Strong for the source tree |
| Backend deployment identity | Render auto-deploys `main`; the deployed commit was **not queried** | Unknown for this addendum |
| Reproducible provenance | Gradle VCS metadata `NO_SUPPORTED_VCS_FOUND`; no rebuild/attestation | Not established |

## Status vocabulary used everywhere in this folder

Each item has four independent fields, each with an evidence date and a confidence:

- **implementation**: implemented / partial / open / proposed / not established;
- **automated proof**: tests or CI that exercise it, naming the file or run;
- **native proof**: a dated device/emulator/head-unit result on a build whose commit and sha256 are recorded;
- **owner / external acceptance**: decisions, legal, store, provider terms.

A feature can be *implemented* with native proof *open*. Static inspection never closes a runtime gate.
