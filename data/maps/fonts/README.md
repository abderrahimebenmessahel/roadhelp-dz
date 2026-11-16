# The map's fonts

This TrueType file is the only font the map draws labels with. It is committed, not downloaded at
build time, so `pnpm maps:glyphs` works on a machine with no network — and so the licence that
governs it cannot be separated from it by a later dependency change.

| File                          | Used for                    | Licence     |
| ----------------------------- | --------------------------- | ----------- |
| `NotoNaskhArabic-Regular.ttf` | every place name on the map | SIL OFL 1.1 |

## Why one font

Noto Naskh Arabic covers both scripts a driver in the launch region reads, so a second font would
add nothing but weight. The generator prints the evidence every time it runs:

```
stack              range         glyphs     bytes
NotoNaskhArabic    0-255             181     75529     ← the Latin names (French spellings)
NotoNaskhArabic    256-511            89     45677     ← Latin Extended A/B
NotoNaskhArabic    1536-1791         256     91192     ← the Arabic block
NotoNaskhArabic    1792-2047          48     22891     ← Arabic Supplement
NotoNaskhArabic    64256-64511       160     62385     ← Arabic Presentation Forms A (ligatures)
NotoNaskhArabic    65136-65279       141     52200     ← Arabic Presentation Forms B
```

Noto Sans was generated alongside it for comparison and removed: its Arabic range is **32 bytes with
zero glyphs** against this font's 91,192, and a two-font stack would need the two ranges merged per
fontstack — an extra, bug-prone step in the pipeline for a script set one file already covers.

## Licence record

- The licence text is in this directory as [`OFL-1.1.txt`](./OFL-1.1.txt) (SIL Open Font License,
  Version 1.1, 94 lines), and it is the full text of this font's licence.
- Under OFL 1.1 the font may be used, embedded and redistributed with the software, including in a
  compiled form — the generated glyph `.pbf` ranges are exactly that. It may not be sold on its own,
  and a derivative font must also be released under the OFL. Neither applies here: the font is
  redistributed unchanged, with its licence, inside a free non-profit product (AGENTS.md §3).
- The Reserved Font Name for Noto fonts is "Noto". This file is an unmodified upstream release, so no
  derivative-font naming obligation arises — and a future change to the file must be recorded here
  with the reason.

## Provenance

- Downloaded 2026-11-15 from Google Fonts, which serves the unmodified upstream release:
  `https://fonts.gstatic.com/s/notonaskharabic/v44/RrQ5bpV-9Dd1b1OAGA6M9PkyDuVBePeKNaxcsss0Y7bwvc5krA.ttf`
  (the truetype branch of `https://fonts.googleapis.com/css2?family=Noto+Naskh+Arabic`, requested
  with a legacy user agent so it returns TTF rather than WOFF2).
- SIL Open Font License 1.1, per the Google Fonts licence page for
  [Noto Naskh Arabic](https://fonts.google.com/noto/specimen/Noto+Naskh+Arabic).

## Regenerating

`pnpm maps:glyphs` converts this file into the SDF glyph ranges the map loads, in
`data/maps/tiles/glyphs/` (gitignored, like every other generated map artifact). The generator uses
`fontnik`, the tool map renderers use for exactly this; see `scripts/maps/build-glyphs.sh` for why it
runs in a container — fontnik ships native prebuilds for darwin and linux only, so a Windows host has
none, and the alternative is a native build toolchain this repository does not depend on
(AGENTS.md §3).
