/**
 * Read a PMTiles archive back with the same library a browser uses, and prove it decodes.
 *
 * WHY: `scripts/maps/build-pmtiles.mjs` writes the archive by hand — no writer is published to the
 * registry, and building tilemaker from source stopped twice on missing C++ dependencies. A
 * hand-written container format is only trustworthy if something OTHER than its author can read it,
 * so this opens the archive with `pmtiles`' own `PMTiles` + `FileSource` (the API `maplibre-gl`
 * calls through its PMTiles protocol) and decodes a tile with `@mapbox/vector-tile`.
 *
 * It can also check the archive OVER HTTP, because the PWA loads the file over range requests: an
 * archive that reads from a File but not over the wire works in a test and fails in the app.
 *
 * Usage:
 *   node scripts/maps/verify-pmtiles.mjs [archive] [--url http://127.0.0.1:8081/region.pmtiles]
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import { FileSource, PMTiles, bytesToHeader } from "pmtiles";
import { tileForPoint } from "./tile-geometry.mjs";

const args = process.argv.slice(2);
const archive = resolve(args[0] ?? "data/maps/tiles/region.pmtiles");
const urlIndex = args.indexOf("--url");
const url = urlIndex === -1 ? null : args[urlIndex + 1];

let failures = 0;
const check = (ok, label, detail) => {
  process.stdout.write(
    `${ok ? "PASS" : "FAIL"}: ${label}${detail === undefined ? "" : ` — ${detail}`}\n`,
  );
  if (!ok) failures += 1;
};

const bytes = new Uint8Array(readFileSync(archive));
const header = bytesToHeader(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
);

check(header.specVersion === 3, "header declares PMTiles v3", `specVersion=${header.specVersion}`);
check(header.tileType === 1, "tile type is MVT", `tileType=${header.tileType}`);
check(
  header.maxZoom >= header.minZoom && header.minZoom >= 0,
  "zoom range is sane",
  `z${header.minZoom}-z${header.maxZoom}`,
);
check(
  header.minLon < header.maxLon && header.minLat < header.maxLat,
  "bounding box is positive-extent",
  `${header.minLon},${header.minLat} -> ${header.maxLon},${header.maxLat}`,
);
// The launch region's derived box: the archive must cover all of it, or the map has a hole where
// the two wilayas are.
check(
  header.minLon <= 3.733793 &&
    header.maxLon >= 6.356484 &&
    header.minLat <= 35.390504 &&
    header.maxLat >= 36.87848,
  "bounding box contains the launch region",
  `${header.minLon}..${header.maxLon} x ${header.minLat}..${header.maxLat}`,
);

/**
 * The archive as a browser source, so `getTile` is the call MapLibre makes.
 *
 * `FileSource` wants a Blob (it calls `.arrayBuffer()` on it), so a Node Blob is built from the
 * bytes — the same object a browser's File is.
 */
const archiveReader = new PMTiles(new FileSource(new Blob([bytes])));
await archiveReader.getHeader();

/** Decode the tile a customer actually looks at: Sétif's centre at street zoom. */
const z = 13;
const { x: tileX, y: tileY } = tileForPoint(36.19, 5.41, z);

// The reader's primary method is `getZxy`; `getTile` is the maplibre protocol wrapper.
const tile = await archiveReader.getZxy(z, tileX, tileY);
// A RangeResponse's `data` is an ArrayBuffer over the wire (byteLength) and a Buffer in memory
// (length): reading `.length` alone reports an archive that works as empty, which is how this
// verifier's first run failed on an archive that was fine.
const tileBytes = tile === undefined ? 0 : (tile.data.byteLength ?? tile.data.length ?? 0);
check(
  tile !== undefined && tileBytes > 0,
  "a tile exists at z" + z,
  tile === undefined ? "null" : `${tileBytes} bytes`,
);

if (tile !== undefined && tileBytes > 0) {
  const decoded = new VectorTile(new Pbf(tile.data));
  const layers = Object.keys(decoded.layers);
  check(layers.length > 0, "the tile decodes to at least one layer", layers.join(", "));

  const roads = decoded.layers.roads;
  if (roads === undefined) {
    check(false, "a roads layer exists at z" + z, layers.join(", "));
  } else {
    const features = [];
    for (let index = 0; index < roads.length; index += 1) features.push(roads.feature(index));
    check(features.length > 0, "the roads layer has features", `${features.length} features`);
    const named = features.filter((feature) => typeof feature.properties.name === "string");
    check(named.length > 0, "road features carry a name", `${named.length} named`);
    const withArabic = features.filter((feature) => typeof feature.properties.name_ar === "string");
    check(
      withArabic.length > 0,
      "roads carry the Arabic name",
      `${withArabic.length} with name_ar`,
    );
  }

  const places = decoded.layers.places;
  if (places === undefined) {
    check(false, "a places layer exists at z" + z, layers.join(", "));
  } else {
    const features = [];
    for (let index = 0; index < places.length; index += 1) features.push(places.feature(index));
    check(features.length > 0, "the places layer has labels", `${features.length} features`);
  }
}

// The metadata, as a style reads it.
const metadata = await archiveReader.getMetadata();
check(
  Array.isArray(metadata.vector_layers),
  "metadata lists vector_layers",
  (metadata.vector_layers ?? []).map((layer) => layer.id).join(", "),
);
check(
  typeof metadata.attribution === "string" && metadata.attribution.includes("OpenStreetMap"),
  "attribution is present (ODbL)",
  metadata.attribution,
);

// Over HTTP, the way the PWA loads it: a range request must answer with the tile bytes.
if (url !== null) {
  const httpTile = await fetchTile(url, z, tileX, tileY);
  check(
    httpTile !== null,
    "the same tile is served over HTTP range requests",
    httpTile === null ? "fetch failed" : `${httpTile.length} bytes`,
  );
}

process.stdout.write(
  `\n${failures === 0 ? "pmtiles-verify: PASS" : `pmtiles-verify: FAILED (${failures})`}\n`,
);
process.exitCode = failures === 0 ? 0 : 1;

/** Fetch one tile over HTTP with a Range header, the way a MapLibre protocol does. */
async function fetchTile(baseUrl, tileZ, tileTx, tileTy) {
  // A minimal Source: the library asks for a cache key and for byte ranges, which is exactly the
  // surface nginx answers. (It also needs `getKey`, which a first version omitted — the library's
  // own cache looked for it and threw "source.getKey is not a function".)
  const httpSource = new PMTiles(
    new (class {
      getKey() {
        return baseUrl;
      }
      async getBytes(offset, length) {
        const response = await fetch(baseUrl, {
          headers: { Range: `bytes=${offset}-${offset + length - 1}` },
        });
        if (!response.ok && response.status !== 206) {
          throw new Error(`HTTP ${response.status}`);
        }
        return { data: await response.arrayBuffer() };
      }
    })(),
  );
  try {
    await httpSource.getHeader();
    const result = await httpSource.getZxy(tileZ, tileTx, tileTy);
    if (result === undefined) return null;
    return new Uint8Array(result.data.byteLength !== undefined ? result.data : result.data);
  } catch (error) {
    process.stdout.write(
      `      (http fetch: ${error instanceof Error ? error.message : String(error)})\n`,
    );
    return null;
  }
}
