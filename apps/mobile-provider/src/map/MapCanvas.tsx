/**
 * The live map: MapLibre Native on the self-hosted vector tiles.
 *
 * WHY THIS COMPONENT EXISTS: the provider's home and active job are a map first. The old app had no
 * map at all, so "where is the job" was a pair of coordinates. MapLibre Native needs a `{z}/{x}/{y}`
 * tile template (it has no PMTiles protocol), which `tiles-xyz` serves from the same archive the
 * customer PWA reads — never a public tile server (AGENTS.md §4).
 *
 * WHAT IT SHOWS: the provider's position (the blue dot), the pickup (a green pin), and a dashed
 * connector from one to the other. The connector is NOT turn-by-turn geometry: the turn-by-turn route
 * is the navigation hand-off's job (`openNavigation`), and the API does not yet expose OSRM geometry.
 * Drawing a straight line as if it were a road would be the kind of lie this repo refuses.
 *
 * WITHOUT ENDPOINTS the component shows a card, not a blank rectangle and never a public server.
 */

import { useMemo, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  Camera,
  LineLayer,
  MapView,
  PointAnnotation,
  ShapeSource,
} from "@maplibre/maplibre-react-native";
import type { Feature, LineString } from "geojson";
import type { GeoPoint } from "@roadhelp/api-client";
import { buildMapStyle, readMapEndpoints } from "./style";

/** Where the map points when nothing else is known: the launch region's centre (Sétif). */
export const DEFAULT_MAP_CENTER: GeoPoint = { lat: 36.19, lng: 5.41 };

export interface MapCanvasProps {
  /** The provider's own position, or the launch-region centre until a fix arrives. */
  readonly center?: GeoPoint;
  /** The job's pickup, drawn only while a job is held. */
  readonly pickup?: GeoPoint | null;
  /** A straight connector from the provider to the pickup; null when no job is held. */
  readonly connector?: GeoPoint | null;
  /**
   * Points the camera must frame together. An offer passes [provider, pickup] so the pin and the
   * driver are visible at once; null keeps the plain centre/zoom.
   */
  readonly fit?: readonly GeoPoint[] | null;
  /** Shown when no tile endpoint is configured (the i18n string, never hard-coded copy). */
  readonly unavailableLabel: string;
  readonly testID?: string;
}

function connectorFeature(from: GeoPoint, to: GeoPoint): Feature<LineString> {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: [
        [from.lng, from.lat],
        [to.lng, to.lat],
      ],
    },
  };
}

export function MapCanvas({
  center = DEFAULT_MAP_CENTER,
  pickup = null,
  connector = null,
  fit = null,
  unavailableLabel,
  testID = "map",
}: MapCanvasProps): ReactElement {
  const endpoints = useMemo(() => readMapEndpoints(), []);
  const style = useMemo(() => (endpoints === null ? null : buildMapStyle(endpoints)), [endpoints]);

  if (style === null) {
    return (
      <View style={styles.unavailable} testID="map-unavailable">
        <Ionicons name="map-outline" size={28} color="#5b6863" />
        <Text style={styles.unavailableText}>{unavailableLabel}</Text>
      </View>
    );
  }

  return (
    <View style={styles.container} testID={testID}>
      <MapView
        style={StyleSheet.absoluteFill}
        mapStyle={style}
        logoEnabled={false}
        compassEnabled={false}
        rotateEnabled={false}
        attributionEnabled={true}
      >
        <Camera
          // Remounting on a new fit target re-frames; otherwise MapLibre keeps the first camera stop.
          key={fit === null ? "center" : fit.map((point) => `${point.lat},${point.lng}`).join("|")}
          defaultSettings={cameraSettings(center, fit)}
        />
        {pickup !== null && connector !== null ? (
          <ShapeSource id="job-connector" shape={connectorFeature(connector, pickup)}>
            <LineLayer
              id="job-connector-line"
              style={{
                lineColor: "#0e7c66",
                lineWidth: 5,
                lineDasharray: [1.6, 1.2],
                lineCap: "round",
              }}
            />
          </ShapeSource>
        ) : null}
        <PointAnnotation id="provider" coordinate={[center.lng, center.lat]}>
          <View style={styles.me} accessibilityLabel="provider-position" />
        </PointAnnotation>
        {pickup !== null ? (
          <PointAnnotation id="pickup" coordinate={[pickup.lng, pickup.lat]}>
            <View style={styles.pickup} accessibilityLabel="pickup">
              <Ionicons name="car" size={16} color="#ffffff" />
            </View>
          </PointAnnotation>
        ) : null}
      </MapView>
      <Text style={styles.attribution}>© OpenMapTiles © OpenStreetMap</Text>
    </View>
  );
}

/** The camera stop: a box around every fit point, or the plain centre at city zoom. */
function cameraSettings(
  center: GeoPoint,
  fit: readonly GeoPoint[] | null,
):
  | { centerCoordinate: [number, number]; zoomLevel: number }
  | {
      bounds: {
        ne: [number, number];
        sw: [number, number];
        // MapLibre's camera padding is flat, not a nested object.
        paddingTop: number;
        paddingBottom: number;
        paddingLeft: number;
        paddingRight: number;
      };
    } {
  if (fit === null || fit.length === 0) {
    return { centerCoordinate: [center.lng, center.lat], zoomLevel: 14 };
  }
  if (fit.length === 1) {
    // Only the pickup is known (no position fix yet): frame the pin instead of the default centre.
    const only = fit[0];
    if (only === undefined) return { centerCoordinate: [center.lng, center.lat], zoomLevel: 14 };
    return { centerCoordinate: [only.lng, only.lat], zoomLevel: 15 };
  }
  const lats = fit.map((point) => point.lat);
  const lngs = fit.map((point) => point.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  // A minimum span, so a provider standing on the pickup does not zoom to a rooftop.
  const spanLat = Math.max(maxLat - minLat, 0.01);
  const spanLng = Math.max(maxLng - minLng, 0.01);
  const centreLat = (minLat + maxLat) / 2;
  const centreLng = (minLng + maxLng) / 2;
  return {
    bounds: {
      ne: [centreLng + spanLng / 2, centreLat + spanLat / 2],
      sw: [centreLng - spanLng / 2, centreLat - spanLat / 2],
      // The offer sheet covers the lower half; framing under it would hide the pickup.
      paddingTop: 90,
      paddingBottom: 330,
      paddingLeft: 40,
      paddingRight: 40,
    },
  };
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#e6ece3" },
  unavailable: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
    backgroundColor: "#e6ece3",
  },
  unavailableText: { fontSize: 14, color: "#3d4a45", textAlign: "center", lineHeight: 21 },
  attribution: {
    position: "absolute",
    right: 8,
    bottom: 6,
    fontSize: 9,
    color: "#45514b",
    backgroundColor: "rgba(255,255,255,0.85)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  me: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#1d6ff2",
    borderWidth: 3,
    borderColor: "#ffffff",
  },
  pickup: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "#0e7c66",
    borderWidth: 3,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
});
