/**
 * One-shot verification of the committed OpenAPI contract:
 *   - it parses as YAML;
 *   - every $ref resolves locally (no dangling reference);
 *   - every Phase 3 and Phase 4 path is present;
 *   - the schemas block holds no duplicate key (the corruption the last three edits caused).
 * Prints counts and exits non-zero on a dangling ref or a missing path.
 */
import { readFileSync } from "node:fs";

// Normalise line endings: a Windows checkout (core.autocrlf) turns the committed LF into CRLF, and
// the anchors below are LF-based. The spec's CONTENT is what this checks, not the checkout's EOL.
const RAW = readFileSync("openapi.yaml", "utf8").replace(/\r\n/g, "\n");

let yaml = null;
for (const candidate of ["yaml", "js-yaml"]) {
  try {
    const mod = await import(candidate);
    if (typeof mod.parse === "function") {
      yaml = mod;
      break;
    }
  } catch {
    /* try the next */
  }
}
if (yaml === null) {
  console.error("no yaml parser available");
  process.exit(2);
}

const doc = yaml.parse(RAW);
if (doc === null || typeof doc !== "object") {
  console.error("did not parse to an object");
  process.exit(2);
}

const refs = [...RAW.matchAll(/\$ref:\s*"([^"]+)"/g)].map((m) => m[1]);
const unique = [...new Set(refs)].sort();
const dangling = [];
for (const ref of unique) {
  if (!ref.startsWith("#/")) continue;
  const at = ref
    .slice(2)
    .split("/")
    .reduce((node, key) => (node === undefined ? undefined : node[key]), doc);
  if (at === undefined) dangling.push(ref);
}

const paths = Object.keys(doc.paths ?? {});
const components = doc.components ?? {};
const schemas = Object.keys(components.schemas ?? {});
const params = Object.keys(components.parameters ?? {});
const responses = Object.keys(components.responses ?? {});

// js-yaml keeps the LAST of a duplicated key, so a duplicate is invisible after parsing. Count the
// keys as written in the schemas block instead.
const schemasBlock = RAW.slice(
  RAW.indexOf("\n  schemas:\n") + "\n  schemas:\n".length,
  RAW.indexOf("\n  responses:\n"),
);
const writtenKeys = [...schemasBlock.matchAll(/^ {4}([A-Za-z][A-Za-z0-9]*):/gm)].map((m) => m[1]);
const uniqueWritten = new Set(writtenKeys);
const duplicates = writtenKeys.filter((k, i) => writtenKeys.indexOf(k) !== i);

console.log(`parsed:            ok`);
console.log(`paths:             ${String(paths.length)}`);
console.log(`schemas (parsed):  ${String(schemas.length)}`);
console.log(
  `schemas (written): ${String(uniqueWritten.size)} unique / ${String(writtenKeys.length)} written`,
);
console.log(
  `duplicate keys:    ${String(duplicates.length)}${duplicates.length ? ` [${[...new Set(duplicates)].join(", ")}]` : ""}`,
);
console.log(`parameters:        ${String(params.length)} [${params.join(", ")}]`);
console.log(`responses:         ${String(responses.length)} [${responses.join(", ")}]`);
console.log(`refs (unique):     ${String(unique.length)}`);
console.log(`dangling refs:     ${String(dangling.length)}`);
for (const ref of dangling) console.log(`  DANGLING ${ref}`);

const REQUIRED_PATHS = [
  "/emergency-numbers",
  "/requests",
  "/requests/{requestId}",
  "/requests/{requestId}/confirm",
  "/requests/{requestId}/cancel",
  "/requests/{requestId}/rating",
  "/requests/{requestId}/share",
  "/offers/{offerId}/accept-reference",
  "/offers/{offerId}/propose",
  "/offers/{offerId}/withdraw",
  "/offers/{offerId}/decline",
  "/providers/me/offers",
  "/providers/me/availability",
  "/providers/me/location",
  "/providers/me/jobs/{requestId}/status",
  "/trips/{shareToken}/live",
  "/providers/me/earnings",
  "/providers/me/staging-suggestions",
];
const missing = REQUIRED_PATHS.filter((p) => !paths.includes(p));
for (const p of missing) console.log(`  MISSING PATH ${p}`);

if (dangling.length > 0 || missing.length > 0 || duplicates.length > 0) process.exit(1);
console.log("contract:          ok");
