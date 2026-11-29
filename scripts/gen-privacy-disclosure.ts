// Writes docs/PRIVACY_DATA_FLOWS.md from shared/nexora/data-flows.ts (V6-PRIV-01).
// Run: npx tsx scripts/gen-privacy-disclosure.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderDisclosureMarkdown } from "../shared/nexora/data-flows";

writeFileSync(join(__dirname, "..", "docs", "PRIVACY_DATA_FLOWS.md"), renderDisclosureMarkdown());
