/**
 * Build the launch region's PMTiles archive from an OSM GeoJSON sequence.
 *
 * WHY THIS EXISTS: the customer PWA's map renders SELF-HOSTED vector tiles (ADR-0011). The public OSM
 * tile servers are development-only and banned in production by AGENTS.md §4, so the launch region's
 * tiles are built here, from the same bbox-clipped extract as the OSRM graph, and committed as a
 * static artifact any range-capable server can serve (the `tileserver` compose service is nginx).
 *
 * THE PIPELINE, and what each piece is:
 *   1. osmium (container) exports the region extract to GeoJSON sequence —
 *      `scripts/maps/export-tile-layers.sh`.
 *   2. `@mapbox/tile-cover` decides which tiles each feature belongs to, per zoom level.
 *   3. This script projects and clips each feature into tile coordinates and builds the layer
 *      structure. geojson-vt was tried here and abandoned: its index dropped whole features at the
 *      zooms this archive needs, silently. The projection is 30 lines of well-understood mercator
 *      maths and it is unit-tested in `scripts/maps/__tests__/tile-geometry.spec.ts`.
 *   4. `vt-pbf` (the library that encodes the MVT protobuf) writes the tile body, and `pmtiles`
 *      supplies the tile-id (Hilbert) ordering the archive needs.
 *   5. The header, the varint directory and the metadata are written here, and
 *      `scripts/maps/verify-pmtiles.mjs` reads the result back with `pmtiles`' own reader and decodes
 *      a tile — so an unreadable archive fails a check rather than shipping quietly.
 *
 * Layers, and why these and not more:
 *   roads    — highway ways with class / name / ref (the map a driver orients by)
 *   places   — city / town / village labels
 *   fuel     — fuel stations (a destination source the product flow names)
 *   junction — motorway exits, how an A1 user finds their interchange
 * Buildings are deliberately excluded: they are the bulk of the region's geometry and would make the
 * archive an order of magnitude larger for a map whose job is placing a pin and watching a provider
 * approach.
 *
 * Usage:
 *   node scripts/maps/build-pmtiles.mjs [--input <file>] [--output <file>]
 *                                       [--min-zoom N] [--max-zoom N]
 */

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vtPbf from "vt-pbf";
import { TileType, zxyToTileId } from "pmtiles";
import {
  clipGeometry,
  geometryBox,
  projectRing,
  projectPoint,
  tileRange,
} from "./tile-geometry.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Every zoom the archive carries, low to high. */
const ZOOMS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const MIN_ZOOM = ZOOMS[0] ?? 4;
const MAX_ZOOM = ZOOMS[ZOOMS.length - 1] ?? 13;

/** MVT: features are expressed in a 4096-unit tile regardless of zoom. */
const EXTENT = 4096;

/** Entries per leaf directory. Keeps the root's varints inside the reader's 32-bit limit. */
const LEAF_ENTRIES = 200;

/** The launch region's box, as `regionBoundingBox` derived it. */
const BOUNDS = {
  minLng: 3.733793,
  minLat: 35.390504,
  maxLng: 6.356484,
  maxLat: 36.87848,
};

/** The layer list MapLibre's style reads, so a style can declare what exists. */
const LAYERS = [
  { id: "roads", fields: ["name", "name_ar", "highway", "ref", "maxspeed"] },
  { id: "places", fields: ["name", "name_ar", "place", "population"] },
  { id: "fuel", fields: ["name", "name_ar", "brand"] },
  { id: "junction", fields: ["name", "name_ar", "ref", "exit_to"] },
];

/** The road classes drawn at every zoom: an autoroute is visible from space. */
const MAJOR_ROADS = ["motorway", "trunk", "primary", "secondary"];
const MINOR_ROADS = ["tertiary", "residential", "unclassified", "living_street", "service"];
const TRACKS = ["track", "path", "pedestrian"];

/** The road classes a zoom level draws: majors everywhere, minors from 11, tracks only at 13. */
function roadsAtZoom(z) {
  if (z <= 10) return MAJOR_ROADS;
  if (z <= 12) return [...MAJOR_ROADS, ...MINOR_ROADS];
  return [...MAJOR_ROADS, ...MINOR_ROADS, ...TRACKS];
}

/**
 * Whether a feature is drawn at a zoom level.
 *
 * A basemap does not draw every service road at country zoom, and neither does this archive: without
 * the filter the region's 73 000 residential roads and 11 000 tracks appear in every tile at every
 * zoom, which is 90% of the archive's size for geometry nobody reads at that scale.
 */
function layerOf(properties, z) {
  const highway = properties?.highway;
  if (typeof highway === "string") {
    if (highway === "motorway_junction") return z >= 12 ? "junction" : null;
    return roadsAtZoom(z).includes(highway) ? "roads" : null;
  }
  if (properties?.amenity === "fuel") return z >= 11 ? "fuel" : null;
  const place = properties?.place;
  if (typeof place === "string" && place !== "square") {
    // Every place at every zoom: a label is one point, and the region has ~6 400 of them.
    return "places";
  }
  return null;
}

/** Points kept per zoom level, so a low-zoom tile is not the full-resolution geometry again. */
function pointStrideFor(z) {
  if (z >= 13) return 1;
  if (z === 12) return 2;
  if (z === 11) return 4;
  if (z === 10) return 8;
  return 16;
}

/**
 * The geometry a zoom level draws: the same shape, with points thinned.
 *
 * Decimation, not simplification (a Douglas-Peucker implementation would be another thing to get
 * wrong): for a road, keeping every Nth point at low zoom keeps the shape and drops the vertices
 * nobody can see. Points and polygons are never thinned — a point is a point, and a thinned polygon
 * stops being the polygon.
 */
function thinGeometry(geometry, z) {
  const stride = pointStrideFor(z);
  if (stride <= 1 || geometry.type !== "LineString") return geometry;
  const coordinates = geometry.coordinates;
  if (coordinates.length <= 2) return geometry;
  const kept = coordinates.filter((_unused, index) => index % stride === 0);
  // The last point is always kept, or a thinned road stops short of where it goes.
  const last = coordinates[coordinates.length - 1];
  if (last !== undefined && kept[kept.length - 1] !== last) kept.push(last);
  if (kept.length < 2) return null;
  return { type: "LineString", coordinates: kept };
}

/** A flat `[x0, y0, x1, y1, …]` ring back to the `[[x, y], …]` pairs vt-pbf reads. */
function pairs(flat) {
  const out = [];
  for (let index = 0; index < flat.length; index += 2) {
    const x = flat[index];
    const y = flat[index + 1];
    if (x === undefined || y === undefined) continue;
    out.push([x, y]);
  }
  return out;
}

function displayName(properties) {
  const raw = properties["name:fr"] ?? properties["name:en"] ?? properties.name;
  if (typeof raw !== "string" || raw.length === 0) return null;
  return raw.split(";")[0]?.trim() || null;
}

function arabicName(properties) {
  const raw = properties["name:ar"];
  if (typeof raw !== "string" || raw.length === 0) return null;
  return raw.split(";")[0]?.trim() || null;
}

/** The attributes kept on a feature. Numbers are cast here, so a tile never carries a string. */
function attributesOf(layer, properties) {
  const out = {};
  const name = displayName(properties);
  if (name !== null) out.name = name;
  const nameAr = arabicName(properties);
  if (nameAr !== null) out.name_ar = nameAr;

  if (layer === "roads") {
    if (typeof properties.highway === "string") out.highway = properties.highway;
    if (typeof properties.ref === "string") {
      out.ref = properties.ref.split(";")[0]?.trim() ?? "";
    }
    if (typeof properties.maxspeed === "string") out.maxspeed = properties.maxspeed;
  } else if (layer === "places") {
    if (typeof properties.place === "string") out.place = properties.place;
    if (typeof properties.population === "string") {
      const population = Number(properties.population);
      if (Number.isFinite(population)) out.population = population;
    }
  } else if (layer === "fuel") {
    const brand = properties.brand ?? properties.operator;
    if (typeof brand === "string") out.brand = brand;
  } else if (layer === "junction") {
    if (typeof properties.ref === "string") out.ref = properties.ref;
    if (typeof properties.exit_to === "string") out.exit_to = properties.exit_to;
  }
  return out;
}

/** Read a GeoJSON sequence (RFC 8142: records separated by an ASCII RS and/or newlines). */
function* readSequence(text) {
  for (const chunk of text.split("\u001e")) {
    for (const line of chunk.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length > 0) yield trimmed;
    }
  }
}

/** A varint, as PMTiles encodes its directory (LEB128). */
function writeVarint(value, out) {
  let remaining = value;
  while (remaining >= 0x80) {
    out.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  out.push(remaining);
}

/**
 * The root directory, encoded exactly as the reader's `deserializeIndex` decodes it.
 *
 * The detail that cost a debugging cycle: tile IDs are DELTA-encoded, but run lengths, LENGTHS and
 * OFFSETS are ABSOLUTE. Encoding the lengths as deltas made the library's own reader fail with
 * "Expected varint not more than 10 bytes" — an error that names the format rather than the mistake.
 */
function serializeDirectory(entries) {
  const out = [];
  writeVarint(entries.length, out);

  let lastId = 0;
  for (const entry of entries) {
    writeVarint(entry.tileId - lastId, out);
    lastId = entry.tileId;
  }
  for (const entry of entries) writeVarint(entry.runLength, out);
  // Lengths first, then offsets — the reader reads them in that order.
  for (const entry of entries) writeVarint(entry.length, out);
  for (const entry of entries) {
    // An offset of 0 means "contiguous after the previous entry"; encode offset+1 so 0 can mean that.
    writeVarint(entry.offset + 1, out);
  }
  return Buffer.from(out);
}

function writeUint64LE(file, offset, value) {
  // 64-bit little-endian by hand: Buffer.writeBigUInt64LE needs a BigInt, and these values are file
  // offsets comfortably inside Number.MAX_SAFE_INTEGER.
  file.writeUInt32LE(value % 0x1_0000_0000, offset);
  file.writeUInt32LE(Math.floor(value / 0x1_0000_0000), offset + 4);
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index === -1 ? fallback : args[index + 1];
  };

  const input = flag("input", join(ROOT, ".scratch", "tiles", "tile-layers.geojsonseq"));
  const output = flag("output", join(ROOT, "data", "maps", "tiles", "region.pmtiles"));
  const minZoom = Number(flag("min-zoom", String(MIN_ZOOM)));
  const maxZoom = Number(flag("max-zoom", String(MAX_ZOOM)));

  const bytes = statSync(input).size;
  process.stdout.write(`reading ${input} (${(bytes / 1e6).toFixed(1)} MB)\n`);
  const text = readFileSync(input, "utf8");

  /** "z/x/y" -> layer -> { geometry, attributes }[] */
  const tiles = new Map();
  let kept = 0;
  let skipped = 0;

  for (const line of readSequence(text)) {
    let feature;
    try {
      feature = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    const geometry = feature.geometry;
    if (geometry === null || geometry === undefined) {
      skipped += 1;
      continue;
    }

    // The tiles this feature belongs to, at every zoom the archive carries. `@mapbox/tile-cover`
    // returned tiles at the maximum zoom only, so a bbox-to-tiles loop replaced it (tile-geometry.mjs).
    const box = geometryBox(geometry);
    if (box === null) {
      skipped += 1;
      continue;
    }
    kept += 1;

    for (const z of ZOOMS) {
      // Not every layer is drawn at every zoom (layerOf), and the geometry is thinned with it.
      const layer = layerOf(feature.properties, z);
      if (layer === null) continue;
      const drawn = thinGeometry(geometry, z);
      if (drawn === null) continue;
      const attributes = attributesOf(layer, feature.properties ?? {});
      for (const [x, y] of tileRange(box, z)) {
        const projected = projectGeometry(drawn, z, x, y);
        if (projected === null) continue;
        const key = `${z}/${x}/${y}`;
        let byLayer = tiles.get(key);
        if (byLayer === undefined) {
          byLayer = new Map();
          tiles.set(key, byLayer);
        }
        let features = byLayer.get(layer);
        if (features === undefined) {
          features = [];
          byLayer.set(layer, features);
        }
        features.push({ geometry: projected, attributes });
      }
    }
  }

  process.stdout.write(`kept ${kept} features across ${tiles.size} tiles, skipped ${skipped}\n`);

  /** tileId -> encoded body, in Hilbert order, which is how PMTiles is read. */
  const encoded = [];
  for (const [key, byLayer] of tiles) {
    const [z, x, y] = key.split("/").map(Number);
    if (z === undefined || x === undefined || y === undefined) continue;
    const layers = {};
    for (const [layer, features] of byLayer) {
      layers[layer] = {
        extent: EXTENT,
        // vt-pbf's GeoJSONWrapper (lib/geojson_wrapper.js) reads, per feature:
        //   type: 1 (point), 2 (line) or 3 (polygon) — the MVT geometry type
        //   geometry: a POINT as [x, y]; a LINE or POLYGON as an ARRAY OF RINGS, each ring an array
        //             of [x, y] PAIRS
        //   tags: the attributes
        //
        // The pairs rule is what this file got wrong, and it failed silently: passing a flat
        // [x0, y0, x1, y1 …] list, or the pairs without the ring wrapper, encodes geometry that
        // decodes as points at (0,0) — an archive that verifies as valid, whose labels render, and
        // whose ROADS ARE ALL INVISIBLE. The shape below is the one that round-trips: proved by
        // encoding [100,100]→[300,300]→[500,150] and decoding it back unchanged.
        features: features.map((feature) => ({
          type: feature.geometry.kind,
          geometry:
            feature.geometry.kind === 1
              ? feature.geometry.rings[0]
              : feature.geometry.rings.map((ring) => pairs(ring)),
          tags: feature.attributes,
        })),
      };
    }
    // `fromGeojsonVt` is the entry point that works, and it needs options explicitly: without
    // `{version, extent}` it builds an empty layer set and returns a zero-byte body — which is how
    // this archive first came out with 2556 tiles and no geometry in any of them.
    const body = vtPbf.fromGeojsonVt(layers, { version: 2, extent: EXTENT });
    encoded.push({ tileId: zxyToTileId(z, x, y), body: Buffer.from(body) });
  }

  if (encoded.length === 0) {
    process.stderr.write("pmtiles: no tiles were produced; refusing to write an empty archive\n");
    process.exit(1);
  }
  encoded.sort((a, b) => a.tileId - b.tileId);

  const headerLength = 127;

  // Root directory → leaf directories → tile data → metadata.
  //
  // WHY LEAVES: the `pmtiles` reader decodes a directory with 32-bit varints, so an entry whose
  // offset needs five bytes overruns it ("Expected varint not more than 10 bytes"). A single-level
  // directory for a 293 MB archive has exactly that. PMTiles' answer is the one every real writer
  // uses: a small root of leaf pointers (whose offsets stay inside four bytes), each leaf holding
  // the tile entries. `verify-pmtiles.mjs` reads the result through that reader, so a directory the
  // library cannot parse fails the check instead of reaching the browser.
  // The tile entries' offsets are ABSOLUTE within the tile-data region, computed once over the whole
  // archive and then sliced into leaves. Computing them per leaf from zero made the first leaf correct
  // and every other leaf point at the wrong bytes — a tile body the reader would fetch, decode and
  // fail on with "Unimplemented type: 6".
  const entries = [];
  let dataOffset = 0;
  for (const entry of encoded) {
    entries.push({
      tileId: entry.tileId,
      runLength: 1,
      length: entry.body.length,
      offset: dataOffset,
    });
    dataOffset += entry.body.length;
  }

  const leafEntries = [];
  for (let index = 0; index < entries.length; index += LEAF_ENTRIES) {
    const slice = entries.slice(index, index + LEAF_ENTRIES);
    leafEntries.push({
      firstTileId: slice[0]?.tileId ?? 0,
      serialized: serializeDirectory(slice),
    });
  }

  const rootEntries = [];
  let leafOffset = 0;
  for (const leaf of leafEntries) {
    rootEntries.push({
      tileId: leaf.firstTileId,
      // runLength 0 is what tells the reader "this entry points at a leaf directory, not a tile".
      runLength: 0,
      offset: leafOffset,
      length: leaf.serialized.length,
    });
    leafOffset += leaf.serialized.length;
  }
  const rootDirectory = serializeDirectory(rootEntries);
  const leafDirectoryOffset = headerLength + rootDirectory.length;
  const leafDirectoryLength = leafOffset;
  const tileDataOffset = leafDirectoryOffset + leafDirectoryLength;

  const metadataJson = JSON.stringify({
    name: "RoadHelp DZ — launch region",
    description:
      "Self-hosted vector tiles built from a bbox-clipped Geofabrik extract (ADR-0011); never the public OSM tile servers.",
    attribution: "© OpenStreetMap contributors, ODbL",
    vector_layers: LAYERS,
  });

  const bodyLength = encoded.reduce((sum, entry) => sum + entry.body.length, 0);
  // The metadata length in BYTES, not characters: the string carries an em dash and a copyright
  // sign, and using `String.length` allocated three bytes too few, which silently truncated the
  // metadata to `..."exit_to"]` — a JSON.parse failure at the very last character, and an archive
  // whose style had no layer list. This is the whole reason the verifier exists.
  const metadataBytes = Buffer.byteLength(metadataJson, "utf8");
  const file = Buffer.alloc(
    headerLength + rootDirectory.length + leafDirectoryLength + bodyLength + metadataBytes,
  );

  // The 127-byte header, in the order bytesToHeader reads it.
  file.write("PMTiles", 0, "ascii");
  file.writeUInt8(3, 7); // spec version
  writeUint64LE(file, 8, headerLength); // rootDirectoryOffset
  writeUint64LE(file, 16, rootDirectory.length); // rootDirectoryLength
  writeUint64LE(file, 24, 0); // jsonMetadataOffset, set once known
  writeUint64LE(file, 32, metadataBytes);
  writeUint64LE(file, 40, leafDirectoryOffset); // leafDirectoryOffset
  writeUint64LE(file, 48, leafDirectoryLength); // leafDirectoryLength
  writeUint64LE(file, 56, tileDataOffset);
  writeUint64LE(file, 64, bodyLength);
  writeUint64LE(file, 72, encoded.length); // numAddressedTiles
  writeUint64LE(file, 80, 0); // numTileEntries — deduplicated contents
  writeUint64LE(file, 88, encoded.length); // numTileContents
  file.writeUInt8(1, 96); // clustered: identical tile ids are adjacent, which sorting guarantees
  file.writeUInt8(1, 97); // internalCompression: none
  file.writeUInt8(1, 98); // tileCompression: none
  file.writeUInt8(TileType.Mvt, 99);
  file.writeUInt8(minZoom, 100);
  file.writeUInt8(maxZoom, 101);
  file.writeInt32LE(Math.round(BOUNDS.minLng * 1e7), 102);
  file.writeInt32LE(Math.round(BOUNDS.minLat * 1e7), 106);
  file.writeInt32LE(Math.round(BOUNDS.maxLng * 1e7), 110);
  file.writeInt32LE(Math.round(BOUNDS.maxLat * 1e7), 114);
  file.writeUInt8(Math.round((minZoom + maxZoom) / 2), 118);
  file.writeInt32LE(Math.round(((BOUNDS.minLng + BOUNDS.maxLng) / 2) * 1e7), 119);
  file.writeInt32LE(Math.round(((BOUNDS.minLat + BOUNDS.maxLat) / 2) * 1e7), 123);

  rootDirectory.copy(file, headerLength);
  let cursor = leafDirectoryOffset;
  for (const leaf of leafEntries) {
    leaf.serialized.copy(file, cursor);
    cursor += leaf.serialized.length;
  }
  for (const entry of encoded) {
    entry.body.copy(file, cursor);
    cursor += entry.body.length;
  }
  file.write(metadataJson, cursor, "utf8");
  writeUint64LE(file, 24, cursor);

  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, file);
  process.stdout.write(
    `wrote ${output} (${(file.length / 1e6).toFixed(1)} MB, ${encoded.length} tiles, z${minZoom}-z${maxZoom})\n`,
  );
  process.stdout.write(`next: node scripts/maps/verify-pmtiles.mjs ${output}\n`);
}

/** Project a whole GeoJSON geometry into one tile's coordinate space, or null if nothing survives. */
/**
 * The geometry in the shape the encoder reads: `rings`, a list of FLAT [x0, y0, x1, y1, …] rings.
 *
 * A point carries one ring of two numbers (the wrapper wraps it itself); a line one ring; a polygon
 * its rings, each clipped and closed. `projectRing` returns the flat tile coordinates.
 */
function projectGeometry(geometry, z, x, y) {
  if (geometry.type === "Point") {
    const projected = projectPoint(geometry.coordinates, z, x, y, EXTENT);
    if (projected === null) return null;
    return { kind: 1, rings: [[projected.x, projected.y]] };
  }
  if (geometry.type === "LineString") {
    const ring = projectRing(geometry.coordinates, z, x, y, EXTENT);
    if (ring === null || ring.length < 4) return null;
    const flat = clipGeometry(ring);
    if (flat === null || flat.length < 4) return null;
    return { kind: 2, rings: [flat] };
  }
  if (geometry.type === "MultiPolygon") {
    const clipped = [];
    for (const polygon of geometry.coordinates) {
      const ring = projectRing(polygon[0], z, x, y, EXTENT);
      if (ring === null) continue;
      const flat = clipGeometry(ring);
      if (flat !== null && flat.length >= 9) clipped.push(flat);
    }
    if (clipped.length === 0) return null;
    return { kind: 3, rings: clipped };
  }
  if (geometry.type === "Polygon") {
    const ring = projectRing(geometry.coordinates[0], z, x, y, EXTENT);
    if (ring === null) return null;
    const flat = clipGeometry(ring);
    if (flat === null || flat.length < 9) return null;
    return { kind: 3, rings: [flat] };
  }
  return null;
}

await main();
