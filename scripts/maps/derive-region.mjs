/**
 * Compute the launch region's boxes from the OSM features `wilaya-boxes.sh` exported.
 *
 * The arithmetic runs on the host, in the repository's own node, so there is one toolchain rather
 * than two: the Debian container carries osmium (which nothing else here needs) and the host carries
 * everything the repo is written in.
 *
 * Output: JSON on stdout, or written to <input directory>/launch-region.json with `--write`.
 *
 * Usage:
 *   node scripts/maps/derive-region.mjs <input directory> [--write]
 *
 * The numbers this prints are what goes into `DEFAULT_LAUNCH_REGION.areas` in packages/shared, and
 * `script‌s/maps/launch-region.json` is the committed copy of them.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The first non-flag argument is the input directory. */
const inputDirectory =
  process.argv.slice(2).find((argument) => !argument.startsWith("--")) ??
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".scratch", "launch-region");

/** Read a geojsonseq file: one GeoJSON feature per record. */
function readFeatures(name) {
  const path = join(inputDirectory, name);
  try {
    // geojsonseq separates records with an ASCII RS (0x1e) as well as newlines, per RFC 8142: osmium
    // writes both, so a purely line-based reader sees a leading control character on every record.
    return readFileSync(path, "utf8")
      .split("\u001e")
      .flatMap((chunk) => chunk.split("\n"))
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/** Every [lng, lat] pair in a GeoJSON geometry, walked recursively. */
function points(geometry, out = []) {
  if (Array.isArray(geometry)) {
    if (typeof geometry[0] === "number") {
      out.push([geometry[0], geometry[1]]);
      return out;
    }
    for (const part of geometry) points(part, out);
    return out;
  }
  if (typeof geometry === "object" && geometry !== null && geometry.coordinates) {
    return points(geometry.coordinates, out);
  }
  return out;
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

/** The bounding box of every coordinate in these features, and how many there were. */
function boxOf(features) {
  let minLng = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let vertices = 0;
  for (const feature of features) {
    for (const [lng, lat] of points(feature.geometry)) {
      vertices += 1;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  return vertices === 0 ? null : { minLng, minLat, maxLng, maxLat, vertices };
}

/** A predicate keeping points within `pad` degrees of a box. */
function stripOf(box, pad) {
  if (box === null) return () => false;
  return (lng, lat) =>
    lng >= box.minLng - pad &&
    lng <= box.maxLng + pad &&
    lat >= box.minLat - pad &&
    lat <= box.maxLat + pad;
}

const wilayaFeatures = readFeatures("wilayas.geojsonseq").filter(
  (feature) =>
    feature.geometry !== null &&
    (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon"),
);
const a1Features = readFeatures("a1.geojsonseq");

const wilayaBoxes = {};
for (const iso of ["DZ-19", "DZ-34"]) {
  const features = wilayaFeatures.filter((feature) => feature.properties?.["ISO3166-2"] === iso);
  const box = boxOf(features);
  wilayaBoxes[iso] =
    box === null
      ? null
      : {
          minLng: round6(box.minLng),
          minLat: round6(box.minLat),
          maxLng: round6(box.maxLng),
          maxLat: round6(box.maxLat),
          vertices: box.vertices,
          name: features[0]?.properties?.["name:en"] ?? null,
        };
}

const union = boxOf(wilayaFeatures);

// The corridor: the part of the A1 that connects the two wilayas. Algeria's A1 runs Algiers to
// Constantine, so the strip is the wilaya union plus a small slack — a degree of slack pulled the
// autoroute halfway to Algiers and doubled the box, which is how "the A1 segment between them"
// becomes a third of the country.
const corridorFeatures = a1Features.filter((feature) => {
  const strip = stripOf(union, 0.05);
  return points(feature.geometry).some(([lng, lat]) => strip(lng, lat));
});
const corridor = boxOf(corridorFeatures);

const derived = {
  source:
    "Geofabrik algeria-latest.osm.pbf — wilaya relations tagged ISO3166-2, A1 ways tagged highway=motorway + ref=A1",
  derivedAt: new Date().toISOString().slice(0, 10),
  wilayaBoxes,
  corridor:
    corridor === null
      ? null
      : {
          minLng: round6(corridor.minLng),
          minLat: round6(corridor.minLat),
          maxLng: round6(corridor.maxLng),
          maxLat: round6(corridor.maxLat),
          vertices: corridor.vertices,
          elementsInStrip: corridorFeatures.length,
          elementsTotal: a1Features.length,
        },
  union:
    union === null
      ? null
      : {
          minLng: round6(union.minLng),
          minLat: round6(union.minLat),
          maxLng: round6(union.maxLng),
          maxLat: round6(union.maxLat),
        },
};

const asJson = `${JSON.stringify(derived, null, 2)}\n`;
if (process.argv.includes("--write")) {
  const target = join(inputDirectory, "launch-region.json");
  mkdirSync(inputDirectory, { recursive: true });
  writeFileSync(target, asJson);
  process.stderr.write(`derived: wrote ${target}\n`);
} else {
  process.stdout.write(asJson);
}
