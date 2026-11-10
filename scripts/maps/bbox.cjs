/**
 * Print the launch region's bounding box, computed from the shared configuration.
 *
 * The scripts in this directory must never hard-code a box: the region is the owner's decision and it
 * lives in exactly one place, `DEFAULT_LAUNCH_REGION` in packages/shared. Changing the pilot region
 * re-bounds the extract, the tiles, the OSRM graph and the simulator together.
 *
 * Usage:
 *   node scripts/maps/bbox.cjs            # human-readable
 *   node scripts/maps/bbox.cjs bbox-only  # "minLng,minLat,maxLng,maxLat" for Overpass/osmium
 */

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..", "..");
const shared = path.join(root, "packages", "shared", "dist", "index.js");

let region;
try {
  ({ DEFAULT_LAUNCH_REGION: region } = require(shared));
} catch (error) {
  process.stderr.write(
    "bbox: could not load packages/shared/dist. Run `pnpm --filter @roadhelp/shared run build` first.\n",
  );
  process.stderr.write(`bbox: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
  process.exit(process.exitCode);
}

void pathToFileURL;

const { regionBoundingBox } = require(shared);
const box = regionBoundingBox(region);

if (process.argv[2] === "bbox-only") {
  process.stdout.write(`${box.minLng},${box.minLat},${box.maxLng},${box.maxLat}\n`);
} else {
  process.stdout.write(`region: ${region.nameFr} (${region.id})\n`);
  process.stdout.write(`wilayas: ${region.wilayas.join(", ")}\n`);
  process.stdout.write(`bbox: ${JSON.stringify(box)}\n`);
}
