/**
 * Read a PMTiles archive back with the same library a browser uses, and prove it decodes.
 *
 * WHY: the region's tiles are produced by Planetiler (an external, proven generator — see
 * scripts/maps/build-planetiler.sh), but "Planetiler wrote a file" is not the same claim as "the
 * PWA can read it". This opens the archive with `pmtiles`' own `PMTiles` + `FileSource` (the API
 * `maplibre-gl` calls through its PMTiles protocol) and decodes a tile with `@mapbox/vector-tile`.
 *
 * It checks the things the map depends on in the OpenMapTiles schema the style now reads:
 *   - the header describes the launch region, and the archive covers z13 (street zoom);
 *   - a z13 tile at Sétif decodes and carries `transportation` (roads) and `water` features;
 *   - a place label exists and carries an Arabic name, which is what the RTL labels need;
 *   - the metadata credits OpenMapTiles and OpenStreetMap (both are required by their licences).
 *
 * It can also check the archive OVER HTTP, because the PWA loads the file over range requests: an
 * archive that reads from a File but not over the wire works in a test and fails in the app.
 *
 * Usage:
 *   node scripts/maps/verify-pmtiles.mjs [archive] [--url http://127.0.0.1:8081/tiles/region.pmtiles]
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import { FileSource, PMTiles, bytesToHeader } from "pmtiles";

const args = process.argv.slice(2);
const archive = resolve(args[0] ?? "data/maps/tiles/region.pmtiles");
const urlIndex = args.indexOf("--url");
const url = urlIndex === -1 ? null : args[urlIndex + 1];

/** The tile a point belongs to in Web Mercator. */
function tileForPoint(lat, lng, z) {
  const n = 2 ** z;
  const latRad = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  const fraction = Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI;
  return {
    x: Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n))),
    y: Math.min(n - 1, Math.max(0, Math.floor(((1 - fraction) / 2) * n))),
  };
}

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
  header.maxZoom >= 13 && header.minZoom <= 4,
  "zoom range covers the launch region's map",
  `z${header.minZoom}-z${header.maxZoom}`,
);
check(
  header.minLon < header.maxLon && header.minLat < header.maxLat,
  "bounding box is positive-extent",
  `${header.minLon},${header.minLat} -> ${header.maxLon},${header.maxLat}`,
);
// The launch region's derived box: the archive must cover all of it, or the map has a hole where
// the two wilayas meet.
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

const tile = await archiveReader.getZxy(z, tileX, tileY);
// A RangeResponse's `data` is an ArrayBuffer over the wire (byteLength) and a Buffer in memory
// (length): reading `.length` alone reports an archive that works as empty.
const tileBytes = tile === undefined ? 0 : (tile.data.byteLength ?? tile.data.length ?? 0);
check(
  tile !== undefined && tileBytes > 0,
  "a tile exists at z" + String(z),
  tile === undefined ? "null" : `${String(tileBytes)} bytes`,
);

if (tile !== undefined && tileBytes > 0) {
  const decoded = new VectorTile(new Pbf(tile.data));
  const layers = Object.keys(decoded.layers);
  check(layers.length > 0, "the tile decodes to at least one layer", layers.join(", "));

  const transportation = decoded.layers.transportation;
  if (transportation === undefined) {
    check(false, "the OpenMapTiles transportation layer exists at z" + String(z));
  } else {
    check(
      transportation.length > 0,
      "the transportation layer has road features",
      `${String(transportation.length)} features`,
    );
    const classes = new Set();
    for (let index = 0; index < transportation.length; index += 1) {
      const value = transportation.feature(index).properties["class"];
      if (typeof value === "string") classes.add(value);
    }
    check(
      classes.size > 0,
      "road features carry a class the style can filter on",
      [...classes].sort().join(", "),
    );
  }

  const water = decoded.layers.water;
  check(water !== undefined, "the water layer exists at z" + String(z));

  const places = decoded.layers.place;
  if (places === undefined) {
    check(false, "the place layer exists at z" + String(z));
  } else {
    let named = 0;
    let arabic = 0;
    for (let index = 0; index < places.length; index += 1) {
      const properties = places.feature(index).properties;
      if (typeof properties["name"] === "string") named += 1;
      if (typeof properties["name:ar"] === "string") arabic += 1;
    }
    check(named > 0, "place labels carry a name", `${String(named)} named`);
    check(
      arabic > 0,
      "place labels carry an Arabic name, which the RTL label needs",
      `${String(arabic)} with name:ar`,
    );
  }
}

// The metadata, as a style reads it.
const metadata = await archiveReader.getMetadata();
check(
  Array.isArray(metadata.vector_layers),
  "metadata lists vector_layers",
  (metadata.vector_layers ?? []).map((layer) => layer.id).join(", "),
);
const attribution = typeof metadata.attribution === "string" ? metadata.attribution : "";
check(
  attribution.includes("OpenMapTiles") && attribution.includes("OpenStreetMap"),
  "attribution credits OpenMapTiles and OpenStreetMap (both licences require it)",
  attribution.replace(/<[^>]+>/g, "").trim(),
);

// Over HTTP, the way the PWA loads it: a range request must answer with the tile bytes.
if (url !== null) {
  const httpTile = await fetchTile(url, z, tileX, tileY);
  check(
    httpTile !== null,
    "the same tile is served over HTTP range requests",
    httpTile === null ? "fetch failed" : `${String(httpTile.length)} bytes`,
  );
}

process.stdout.write(
  `\n${failures === 0 ? "pmtiles-verify: PASS" : `pmtiles-verify: FAILED (${String(failures)})`}\n`,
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
          headers: { Range: `bytes=${String(offset)}-${String(offset + length - 1)}` },
        });
        if (!response.ok && response.status !== 206) {
          throw new Error(`HTTP ${String(response.status)}`);
        }
        return { data: await response.arrayBuffer() };
      }
    })(),
  );
  try {
    await httpSource.getHeader();
    const result = await httpSource.getZxy(tileZ, tileTx, tileTy);
    if (result === undefined) return null;
    return new Uint8Array(result.data);
  } catch (error) {
    process.stdout.write(
      `      (http fetch: ${error instanceof Error ? error.message : String(error)})\n`,
    );
    return null;
  }
}
