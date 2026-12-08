/**
 * The admin live map: the same self-hosted archive as the customer app, with the board's own marks.
 *
 * WHY THE CSP BUILD (ADR-0016 applies here too): MapLibre's default build creates its parsing worker
 * from a `blob:` URL, and the admin CSP has no `blob:` anywhere. `maplibre-gl-csp.js` plus a
 * same-origin worker keeps `worker-src 'self'`; the tiles are requested RELATIVE so `connect-src
 * 'self'` is enough. Nothing here reaches a public tile server (AGENTS.md §4).
 *
 * The positions come from `GET /v1/admin/live`, already rounded to three decimals by the API: the
 * dashboard draws a board, not a door.
 */

import { useEffect, useRef, useState } from "react";
import * as maplibre from "maplibre-gl/dist/maplibre-gl-csp.js";
import MAPLIBRE_WORKER_URL from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";
import type { LiveProvider, LiveRequest } from "../api/admin.js";
import type { Translator } from "../i18n/messages.js";

/** The archive, relative so the browser sees this app's own origin. */
const TILES_URL: string = import.meta.env.VITE_TILES_URL ?? "/tiles/region.pmtiles";

let protocolRegistered = false;
let workerConfigured = false;

function configureMapLibre(): void {
  if (!workerConfigured) {
    maplibre.setWorkerUrl(MAPLIBRE_WORKER_URL);
    void maplibre.setRTLTextPlugin("/rtl/mapbox-gl-rtl-text.min.js", false).catch(() => {
      // The map still draws without shaping; the e2e console assertion would catch a hard failure.
    });
    workerConfigured = true;
  }
  if (!protocolRegistered) {
    const protocol = new Protocol();
    protocol.add(new PMTiles(TILES_URL));
    maplibre.addProtocol(
      "pmtiles",
      (request, abortController) =>
        protocol.tilev4(request, abortController) as unknown as ReturnType<
          NonNullable<Parameters<typeof maplibre.addProtocol>[1]>
        >,
    );
    protocolRegistered = true;
  }
}

function buildStyle(): maplibre.StyleSpecification {
  return {
    version: 8,
    glyphs: "/tiles/glyphs/{fontstack}/{range}.pbf",
    sources: {
      region: {
        type: "vector",
        url: `pmtiles://${TILES_URL}`,
        attribution: "© OpenMapTiles © OpenStreetMap contributors",
      },
      requests: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      providers: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#e8e2d9" } },
      {
        id: "water",
        type: "fill",
        source: "region",
        "source-layer": "water",
        paint: { "fill-color": "#a9cbe3" },
      },
      {
        id: "roads-minor",
        type: "line",
        source: "region",
        "source-layer": "transportation",
        minzoom: 11,
        filter: ["match", ["get", "class"], ["tertiary", "minor", "service"], true, false],
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1, 15, 5],
        },
      },
      {
        id: "roads-major",
        type: "line",
        source: "region",
        "source-layer": "transportation",
        filter: [
          "match",
          ["get", "class"],
          ["motorway", "trunk", "primary", "secondary"],
          true,
          false,
        ],
        paint: {
          "line-color": "#f5b942",
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.5, 15, 9],
        },
      },
      {
        id: "places-label",
        type: "symbol",
        source: "region",
        "source-layer": "place",
        filter: [
          "match",
          ["get", "class"],
          ["city", "town", "village", "hamlet", "suburb", "neighbourhood"],
          true,
          false,
        ],
        layout: {
          "text-field": ["coalesce", ["get", "name:ar"], ["get", "name:latin"], ["get", "name"]],
          "text-font": ["NotoNaskhArabic"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10, 14, 13],
          "text-max-width": 9,
          "text-padding": 4,
        },
        paint: {
          "text-color": "#3b3a36",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      },
      {
        id: "request-marks",
        type: "circle",
        source: "requests",
        paint: {
          "circle-radius": 7,
          "circle-color": "#0f766e",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      },
      {
        id: "provider-marks",
        type: "circle",
        source: "providers",
        paint: {
          "circle-radius": 6,
          "circle-color": "#b42318",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      },
    ],
  };
}

function pointsOf(
  requests: readonly LiveRequest[],
  providers: readonly LiveProvider[],
): {
  readonly requests: GeoJSON.FeatureCollection;
  readonly providers: GeoJSON.FeatureCollection;
} {
  const requestFeatures: GeoJSON.Feature[] = [];
  for (const request of requests) {
    if (request.pickup === null) continue;
    requestFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [request.pickup.lng, request.pickup.lat] },
      properties: { status: request.status },
    });
  }
  const providerFeatures: GeoJSON.Feature[] = [];
  for (const provider of providers) {
    if (provider.position === null) continue;
    providerFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [provider.position.lng, provider.position.lat] },
      properties: { class: provider.providerClass },
    });
  }
  return {
    requests: { type: "FeatureCollection", features: requestFeatures },
    providers: { type: "FeatureCollection", features: providerFeatures },
  };
}

export interface AdminMapProps {
  readonly requests: readonly LiveRequest[];
  readonly providers: readonly LiveProvider[];
  readonly t: Translator;
  readonly height?: number;
}

export function AdminMap({
  requests,
  providers,
  t,
  height = 420,
}: AdminMapProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibre.Map | null>(null);
  const [failed, setFailed] = useState(false);

  // Create the map once; feed the marks on every data change.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    configureMapLibre();
    let map: maplibre.Map;
    try {
      map = new maplibre.Map({
        container,
        style: buildStyle(),
        center: [5.05, 36.09],
        zoom: 9,
        attributionControl: { compact: true },
      });
    } catch {
      setFailed(true);
      return;
    }
    mapRef.current = map;
    return () => {
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map === null) return;
    const data = pointsOf(requests, providers);
    const feed = (id: string, collection: GeoJSON.FeatureCollection): void => {
      const source = map.getSource(id);
      if (source !== undefined) (source as maplibre.GeoJSONSource).setData(collection);
    };
    feed("requests", data.requests);
    feed("providers", data.providers);
  }, [requests, providers]);

  if (failed) {
    return (
      <p className="admin-map__fallback" role="note">
        {t("live.noPosition")}
      </p>
    );
  }

  return (
    <div className="admin-map" style={{ height }}>
      <div
        ref={containerRef}
        className="admin-map__canvas"
        role="region"
        aria-label={t("live.mapLabel")}
      />
      <ul className="admin-map__legend" aria-label={t("live.title")}>
        <li>
          <span className="admin-map__dot admin-map__dot--request" aria-hidden="true" />
          {t("live.legendRequest")}
        </li>
        <li>
          <span className="admin-map__dot admin-map__dot--provider" aria-hidden="true" />
          {t("live.legendProvider")}
        </li>
      </ul>
    </div>
  );
}
