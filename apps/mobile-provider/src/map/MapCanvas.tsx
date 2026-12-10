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
          defaultSettings={{
            centerCoordinate: [center.lng, center.lat],
            zoomLevel: 14,
          }}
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
