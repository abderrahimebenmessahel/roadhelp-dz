/**
 * Generates the map's SDF glyph ranges from the committed OFL fonts.
 *
 * Run inside the container by `scripts/maps/build-glyphs.sh` (fontnik's native prebuilds are
 * darwin/linux only — see that script). Committed rather than written into the container so the
 * ranges it produces are reviewable.
 *
 * WHAT IT WRITES: one `.pbf` per (fontstack, unicode range), in
 * `data/maps/tiles/glyphs/<fontstack>/<start>-<end>.pbf`. A map renderer requests exactly this
 * shape — `{fontstack}/{range}.pbf` — so the generated files are what it fetches, served from the
 * same origin as the tiles.
 *
 * The ranges are the launch region's alphabet and nothing more: Latin (place names in OSM come as
 * French spellings), the Arabic block and its supplement for the Arabic names the product actually
 * shows, and the Arabic Presentation Forms, which is where the ligatures of the shaped text live.
 * Generating 0-255 for a font that has no Latin would only cost repository space for empty bitmaps,
 * so the generator reports what each range really contains instead of assuming.
 */

const fs = require("node:fs");
const path = require("node:path");
const fontnik = require("fontnik");

const FONT_DIR = "/repo/data/maps/fonts";
const OUT_DIR = "/repo/data/maps/tiles/glyphs";

/**
 * The fontstack the style asks for, and the file it is generated from.
 *
 * ONE font, on purpose. Noto Naskh Arabic covers both scripts a driver in the launch region reads:
 * it has 181 glyphs in 0-255 (the Latin names OSM carries as French spellings) and 256 in 1536-1791
 * (the Arabic block). Noto Sans was tried too and has ZERO glyphs in the Arabic block — its
 * "no Arabic" range is 32 bytes against this font's 91,192 — so a second font would only add glyph
 * files the map never requests, and a stack of two fonts would need the two merged per range.
 * The generator's coverage table is the evidence, and it runs on every generation.
 */
const FONTSTACKS = [
  { stack: "NotoNaskhArabic", file: "NotoNaskhArabic-Regular.ttf", label: "place names" },
];

/**
 * The ranges, chosen for what the launch region's place names actually contain.
 *
 * Each entry is `[start, end]` inclusive and the start is ALWAYS a multiple of 256: a renderer
 * computes a glyph range as `floor(codepoint / 256) * 256`, so a range that does not begin there is
 * never requested — and the range it DOES request then 404s. That is not a hypothetical: the
 * Presentation Forms B block is U+FE70-FEFF, whose first codepoint lives in the 65024-65279 range,
 * and generating `65136-65279` instead produced a 404 on the first map render with Arabic labels.
 */
const RANGES = [
  [0, 255], // ASCII and Latin-1 (French spellings with accents)
  [256, 511], // Latin Extended A and B
  // The OpenMapTiles labels are transliterations as well as local names: a name with a modifier
  // letter (U+02BC-style apostrophes, IPA characters) asks for this block, and a range that was not
  // generated is a 404 on the first tile that carries one — which the e2e caught when the style
  // moved from the hand-built `places` layer to OpenMapTiles' `place`.
  [512, 767], // Latin Extended-B, IPA extensions, spacing modifier letters
  [768, 1023], // Combining diacritical marks and Greek
  [8192, 8447], // General punctuation: en/em dashes, curly quotes, ellipses in names
  // The North-African transcription letters the archive's labels actually use: ḥ ṭ ṛ ẓ and the
  // dotted capitals are Latin Extended Additional, and Tifinagh is the Berber script OSM carries
  // alongside the Arabic name. Both were found by scanning the archive's labels, not guessed.
  [7680, 7935], // Latin Extended Additional (ḥ ṭ ṛ ẓ Ḥ …)
  [11520, 11775], // Tifinagh (the Berber name some places carry in `name`)
  [1536, 1791], // The Arabic block, including Arabic-Indic digits
  [1792, 2047], // Arabic Supplement
  [64256, 64511], // Arabic Presentation Forms A (initial/medial/final ligatures)
  [65024, 65279], // Arabic Presentation Forms B (the U+FE00-FEFF range as a renderer asks for it)
];

/**
 * The number of glyph entries in a generated range, read straight out of the PBF.
 *
 * The glyph PBF's shape, taken from the bytes rather than from a schema file: the top level holds ONE
 * length-delimited field 1, and inside it are the `mapnik.fontstack` fields — 1 the stack name, 2 the
 * range, 3 the repeated `mapnik.glyph`. So the counter reads the outer field and then counts the
 * field-3 entries inside it.
 *
 * Counting is what makes the report honest about coverage: a range the font does not cover is still
 * emitted (with zero-sized bitmaps), so its byte size alone would say nothing, and Noto Sans's
 * "no Arabic" range is 32 bytes — indistinguishable from a broken write without the count.
 */
function countGlyphsIn(message, from, to) {
  let pos = from;
  let count = 0;
  while (pos < to) {
    let key = 0;
    let shift = 0;
    for (;;) {
      const byte = message[pos++];
      key += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) break;
    }
    const field = key >> 3;
    const wire = key & 0x07;
    if (wire === 2) {
      let length = 0;
      let lengthShift = 0;
      for (;;) {
        const byte = message[pos++];
        length += (byte & 0x7f) * 2 ** lengthShift;
        lengthShift += 7;
        if ((byte & 0x80) === 0) break;
      }
      const end = pos + length;
      if (field === 3) count += 1;
      else if (field === 1) count += countGlyphsIn(message, pos, end);
      pos = end;
    } else {
      // A varint — the other wire type these messages use.
      for (;;) {
        const byte = message[pos++];
        if ((byte & 0x80) === 0) break;
      }
    }
  }
  return count;
}

/** Glyph entries in a generated range. */
function countGlyphs(buffer) {
  return countGlyphsIn(buffer, 0, buffer.length);
}

function generate(fontPath, stack, [start, end]) {
  return new Promise((resolve, reject) => {
    const font = fs.readFileSync(fontPath);
    fontnik.range({ font, start, end }, (error, buffer) => {
      if (error) {
        reject(new Error(`${stack} ${start}-${end}: ${error.message}`));
        return;
      }
      const target = path.join(OUT_DIR, stack, `${start}-${end}.pbf`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buffer);
      resolve({ bytes: buffer.length, glyphs: countGlyphs(buffer) });
    });
  });
}

async function main() {
  const rows = [];
  for (const { stack, file, label } of FONTSTACKS) {
    const fontPath = path.join(FONT_DIR, file);
    if (!fs.existsSync(fontPath)) {
      throw new Error(`the committed font ${file} is missing from ${FONT_DIR}`);
    }
    for (const range of RANGES) {
      const { bytes, glyphs } = await generate(fontPath, stack, range);
      rows.push({ stack, label, range: `${range[0]}-${range[1]}`, bytes, glyphs });
    }
  }

  process.stdout.write("\nglyph ranges generated:\n");
  process.stdout.write("  stack              range         glyphs     bytes\n");
  for (const row of rows) {
    process.stdout.write(
      `  ${row.stack.padEnd(18)} ${row.range.padEnd(13)} ${String(row.glyphs).padStart(5)} ${String(
        row.bytes,
      ).padStart(9)}\n`,
    );
  }

  // A range with no glyphs is not an error — Noto Sans has no Arabic and Noto Naskh Arabic may have
  // no Latin — but it IS reported, because a style that asks for a script its font cannot draw shows
  // boxes and no test would notice. The map's e2e suite is what catches that; this is the number the
  // suite's labels depend on.
  const empty = rows.filter((row) => row.glyphs === 0);
  if (empty.length > 0) {
    process.stdout.write(
      `\n  note: ${String(empty.length)} empty range(s) — the font does not cover them:\n` +
        empty.map((row) => `    ${row.stack} ${row.range}`).join("\n") +
        "\n",
    );
  }
  process.stdout.write(`\nwrote ${String(rows.length)} files under ${OUT_DIR}\n`);
}

main().catch((error) => {
  process.stderr.write(`glyph generation failed: ${error.message}\n`);
  process.exit(1);
});
