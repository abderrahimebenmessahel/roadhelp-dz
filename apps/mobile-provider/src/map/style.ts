/**
 * The map's style, built from the deployment's own tile endpoints.
 *
 * THE RULE (AGENTS.md §4, ADR-0011): no public tile server. The provider app renders the same
 * OpenMapTiles archive the customer PWA reads, but through MapLibre Native, which has no `pmtiles://`
 * protocol — so the compose stack serves `/region/{z}/{x}/{y}.mvt` from a go-pmtiles proxy
 * (`tiles-xyz`) and glyphs from the nginx tile server. Both addresses come from `.env.local`, written
 * by `pnpm device:prepare` for the LAN or the emulator (10.0.2.2).
 *
 * WHEN THE ENDPOINTS ARE MISSING the app does NOT fall back to a public server: `readMapEndpoints`
 * returns null and the map component shows an honest "map needs the self-hosted stack" card. A blank
 * map is better than a map that phones OpenStreetMap's public servers from a driver's phone.
 */

export interface MapEndpoints {
  /** Base of the Z/X/Y template, e.g. `http://10.0.2.2:8083/region`. */
  readonly tilesUrl: string;
  /** Base of the glyph ranges, e.g. `http://10.0.2.2:8081/tiles/glyphs`; null = no labels. */
  readonly glyphsUrl: string | null;
}

/** Read the two public endpoints Expo inlines at build time. Null when tiles are not configured. */
export function readMapEndpoints(): MapEndpoints | null {
  const env = process.env as Readonly<Record<string, string | undefined>>;
  const tiles = env["EXPO_PUBLIC_TILES_URL"]?.trim();
  if (tiles === undefined || tiles.length === 0) return null;
  const glyphs = env["EXPO_PUBLIC_GLYPHS_URL"]?.trim();
  return {
    tilesUrl: tiles.replace(/\/+$/, ""),
    glyphsUrl: glyphs === undefined || glyphs.length === 0 ? null : glyphs.replace(/\/+$/, ""),
  };
}

/** The layer shape MapLibre accepts; typed only as far as this file writes it. */
interface Layer {
  readonly id: string;
  readonly type: "background" | "fill" | "line" | "symbol";
  readonly [key: string]: unknown;
}

export interface MapStyle {
  readonly version: 8;
  readonly name: string;
  readonly glyphs?: string;
  readonly sources: Record<string, unknown>;
  readonly layers: readonly Layer[];
}

const ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary"];

/**
 * The style: a light, high-contrast map for sunlight — pale ground, blue water, white roads with a
 * grey casing, dark labels with a white halo. Deliberately few layers: a tow driver needs the road,
 * the water and the place name, not landcover.
 */
export function buildMapStyle(endpoints: MapEndpoints): MapStyle {
  const layers: Layer[] = [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#e6ece3" },
    },
    {
      id: "water",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "water",
      paint: { "fill-color": "#bcd8e6" },
    },
    {
      id: "road-casing",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: ["match", ["get", "class"], ROAD_CLASSES, true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#d3ddd1",
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 12],
      },
    },
    {
      id: "road",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: ["match", ["get", "class"], ROAD_CLASSES, true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2, 16, 9],
      },
    },
  ];

  if (endpoints.glyphsUrl !== null) {
    layers.push({
      id: "place-labels",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      filter: ["match", ["get", "class"], ["city", "town", "village"], true, false],
      layout: {
        "text-field": ["coalesce", ["get", "name:ar"], ["get", "name:latin"], ["get", "name"]],
        "text-font": ["NotoNaskhArabic"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 8, 11, 14, 14],
      },
      paint: {
        "text-color": "#3d4a45",
        "text-halo-color": "#ffffff",
        "text-halo-width": 1.2,
      },
    });
  }

  const style: MapStyle = {
    version: 8,
    name: "RoadHelp DZ",
    sources: {
      openmaptiles: {
        type: "vector",
        tiles: [`${endpoints.tilesUrl}/{z}/{x}/{y}.mvt`],
        minzoom: 0,
        maxzoom: 14,
        attribution: "© OpenMapTiles © OpenStreetMap contributors",
      },
    },
    layers,
  };
  return endpoints.glyphsUrl === null
    ? style
    : { ...style, glyphs: `${endpoints.glyphsUrl}/{fontstack}/{range}.pbf` };
}
