/**
 * The map: MapLibre, self-hosted PMTiles, and the tiles the launch region actually has.
 *
 * WHY MapLibre and not a browser map (ADR-0011): the tiles are ours, built from the same
 * bbox-clipped extract as the OSRM graph, and served by the `tileserver` compose service. The public
 * OSM tile servers are development-only and are never contacted from here (AGENTS.md §4).
 *
 * The style is defined in this file rather than fetched: it describes THIS archive — the layers
 * `build-pmtiles.mjs` writes, published through the archive's own metadata. A style that references a
 * layer the archive does not have fails to render, so the two are kept together.
 *
 * WHAT THIS MUST NOT DO: show a position it does not have. When the provider's position has not
 * arrived, the marker is absent rather than drawn at (0, 0) — a pin in the Gulf of Guinea is worse
 * than no pin.
 */

import { useEffect, useRef, useState } from "react";
import maplibre from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import { PMTiles, Protocol } from "pmtiles";
import type { GeoPoint } from "../api/client.js";
import { TILES_URL } from "../api/client.js";

/** The launch region's centre, in the same numbers the tile archive carries. */
export const REGION_CENTER: GeoPoint = { lat: 36.09, lng: 5.05 };
export const REGION_ZOOM = 10;

/** The style, with the launch region's tiles as the only source. */
function buildStyle(): maplibre.StyleSpecification {
  return {
    version: 8,
    sources: {
      region: {
        type: "vector",
        // The PMTiles protocol resolves the archive's own directory and metadata over HTTP ranges.
        url: `pmtiles://${TILES_URL}`,
        attribution: "© OpenStreetMap contributors, ODbL",
      },
      ...markerSources(),
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#e8e2d9" } },
      {
        id: "roads-minor",
        type: "line",
        source: "region",
        "source-layer": "roads",
        minzoom: 11,
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1, 15, 5],
        },
      },
      {
        id: "roads-major",
        type: "line",
        source: "region",
        "source-layer": "roads",
        // `match` with the property READ, not named as a literal: `["in", "highway", "motorway", …]`
        // compares the STRING "highway" against the list, so it never looks at the feature's own
        // value — the layer below renders nothing it does not have to, and this one is what actually
        // shows the road a driver is on.
        //
        // The list is the archive's MAJOR set (scripts/maps/build-pmtiles.mjs, MAJOR_ROADS):
        // motorway, trunk, primary, secondary. Leaving `secondary` out of it drew a map with whole
        // wilaya roads missing, which is the kind of map that looks empty rather than wrong.
        filter: [
          "match",
          ["get", "highway"],
          [
            "motorway",
            "motorway_link",
            "trunk",
            "trunk_link",
            "primary",
            "primary_link",
            "secondary",
          ],
          true,
          false,
        ],
        paint: {
          "line-color": "#f5b942",
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.5, 15, 9],
        },
      },
      // The marks. Each is its own GeoJSON source, so a driver's position, the provider's live
      // position and a hand-placed pin are drawn — and drawn ABSENT when the position has not
      // arrived, which is the rule this file's header promises.
      {
        id: "pickup-mark",
        type: "circle",
        source: "pickup",
        paint: {
          "circle-radius": 7,
          "circle-color": "#ffffff",
          "circle-stroke-color": "#0f766e",
          "circle-stroke-width": 3,
        },
      },
      {
        id: "destination-mark",
        type: "circle",
        source: "destination",
        paint: {
          "circle-radius": 7,
          "circle-color": "#0f766e",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 3,
        },
      },
      {
        id: "draft-mark",
        type: "circle",
        source: "draft",
        paint: {
          "circle-radius": 9,
          "circle-color": "#f5b942",
          "circle-stroke-color": "#1c1b19",
          "circle-stroke-width": 2,
        },
      },
      // The provider is the one that moves, so it is the only one that pulsing size cannot help:
      // it is drawn as a filled dot with a halo, which is what a driver looks for.
      {
        id: "provider-mark",
        type: "circle",
        source: "provider",
        paint: {
          "circle-radius": 9,
          "circle-color": "#b42318",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 3,
        },
      },
    ],
  };
}

/**
 * The four marker sources the style references. They are created here rather than in the style
 * itself so the effect below can feed them: a `geojson` source is the one kind MapLibre can update
 * with `setData`, which is how a live position becomes a moving marker.
 */
const EMPTY_COLLECTION: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function markerSources(): Record<string, maplibre.GeoJSONSourceSpecification> {
  const source = (): maplibre.GeoJSONSourceSpecification => ({
    type: "geojson",
    // `data` must be set for a geojson source to be valid; the effect below replaces it with the
    // marks every render, and an empty collection is the honest initial state (no position yet).
    data: EMPTY_COLLECTION,
  });
  return { pickup: source(), destination: source(), draft: source(), provider: source() };
}

/** One GeoJSON feature per mark, or none at all when there is no position to show. */
function featureFor(point: GeoPoint | undefined): GeoJSON.FeatureCollection {
  if (point === undefined) return { type: "FeatureCollection", features: [] };
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [point.lng, point.lat] },
        properties: {},
      },
    ],
  };
}

export interface MapViewProps {
  /** Where the driver is. */
  readonly pickup?: GeoPoint | undefined;
  /** Where the provider is, once the stream has said so. */
  readonly provider?: GeoPoint | undefined;
  /** Where the driver wants to go, when there is a destination. */
  readonly destination?: GeoPoint | undefined;
  /** A pin being placed by hand, which the map shows without committing. */
  readonly draftPin?: GeoPoint | undefined;
  /** Called when the map is tapped, for the manual-pin fallback. */
  readonly onMapClick?: ((point: GeoPoint) => void) | undefined;
  /** Height in CSS pixels. */
  readonly height?: number;
}

/** The map. Renders an explanation when there is no WebGL (a locked-down browser). */
export function MapView(props: MapViewProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  // The click handler reads the LATEST callback through a ref: the map is created once, so a handler
  // closed over at mount time would keep calling the `onMapClick` the map was born with (undefined
  // before the driver taps "place the pin") and the pin would never be placed.
  const onMapClickRef = useRef(props.onMapClick);
  onMapClickRef.current = props.onMapClick;

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;

    let map: maplibre.Map;
    try {
      // The archive, opened over HTTP with range requests — exactly what the tileserver serves, and
      // what `scripts/maps/verify-pmtiles.mjs` proves it answers.
      const archive = new PMTiles(TILES_URL);
      // The PMTiles protocol is registered once, globally: it is what turns the archive's byte ranges
      // into MapLibre's `pmtiles://` source. `tilev4` is MapLibre's own promise-based form, so this
      // is the one it can consume (the callback form compiles against a different signature and
      // returns an unresolved value at runtime).
      const protocol = new Protocol();
      protocol.add(archive);
      const tilev4 = protocol.tilev4.bind(protocol);
      maplibre.addProtocol(
        "pmtiles",
        (request, abortController) =>
          // The cast reconciles `pmtiles`' own union return type with MapLibre's `GetResourceResponse`
          // under `exactOptionalPropertyTypes`: both describe the same four shapes, and the compiler
          // only objects because one of them spells "no cacheControl" as `undefined` rather than
          // omitting the key. The alternative is a wrapper that copies every field by hand, which is
          // more code and no more honest.
          tilev4(request, abortController) as unknown as ReturnType<
            NonNullable<Parameters<typeof maplibre.addProtocol>[1]>
          >,
      );

      map = new maplibre.Map({
        container,
        style: buildStyle(),
        center: [REGION_CENTER.lng, REGION_CENTER.lat],
        zoom: REGION_ZOOM,
        attributionControl: { compact: true },
      });
    } catch {
      // A browser with no WebGL still has to explain itself: the map is a convenience, and the flow
      // works from the coordinates the map also shows as text.
      setFailed(true);
      return;
    }

    map.on("click", (event) => {
      onMapClickRef.current?.({ lng: event.lngLat.lng, lat: event.lngLat.lat });
    });

    // A second effect, keyed on the marks rather than on the map's lifetime: the map is created once,
    // and this is what keeps its marks current as the provider moves and the driver places a pin.
    // Each `setData` replaces the source's features, so an undefined position means an absent mark
    // rather than a pin at (0,0).
    const feed = (id: string, point: GeoPoint | undefined): void => {
      const source = map.getSource(id);
      if (source === undefined) return;
      (source as GeoJSONSource).setData(featureFor(point));
    };
    feed("pickup", props.pickup);
    feed("destination", props.destination);
    feed("draft", props.draftPin);
    feed("provider", props.provider);
    const sync = (): void => {
      feed("pickup", props.pickup);
      feed("destination", props.destination);
      feed("draft", props.draftPin);
      feed("provider", props.provider);
    };
    sync();

    return () => {
      map.remove();
    };
    // The map is created ONCE (the sources and layers live in its style), but the marks are fed on
    // every prop change. MapLibre's own `setData` is what makes a position a moving marker.
  }, [
    props.pickup?.lat,
    props.pickup?.lng,
    props.destination?.lat,
    props.destination?.lng,
    props.draftPin?.lat,
    props.draftPin?.lng,
    props.provider?.lat,
    props.provider?.lng,
  ]);

  if (failed) {
    return (
      <div className="map map--unavailable" style={{ height: props.height ?? 240 }}>
        <p>La carte nécessite WebGL. Les coordonnées restent affichées ci-dessous.</p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="map"
      style={{ height: props.height ?? 240 }}
      data-testid="map"
      aria-label="Carte de la région"
      role="application"
    />
  );
}
