/**
 * The live map: MapLibre Native on the self-hosted vector tiles.
 *
 * WHAT IT DRAWS: the driver, the pickup, the destination, and any number of route lines with their
 * own colour — the offer preview uses two (approach in brand green, customer trip in ink), the
 * navigation screen uses one. Geometry arrives from the API's held-offer/job route endpoints, which
 * call OSRM through the same routing port dispatch uses.
 *
 * THE CAMERA has two modes: a fitted box around the points an offer must show, or a FOLLOW mode for
 * navigation (centre on the driver, heading up the road, zoomed in). A `recenterKey` remounts the
 * camera for the "locate me" button.
 *
 * WITHOUT TILE ENDPOINTS the component shows a card, not a blank rectangle and never a public server.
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
import { isCoordinate, isPoint } from "../api/geo";

/** Where the map points when nothing else is known: the launch region's centre (Sétif). */
export const DEFAULT_MAP_CENTER: GeoPoint = { lat: 36.19, lng: 5.41 };

export interface MapLine {
  readonly id: string;
  /** `[lng, lat]` pairs, the order MapLibre uses. */
  readonly coordinates: readonly (readonly [number, number])[];
  readonly color: string;
  readonly width?: number;
  readonly dashed?: boolean;
}

export interface MapCanvasProps {
  readonly center?: GeoPoint;
  readonly pickup?: GeoPoint | null;
  readonly destination?: GeoPoint | null;
  /** Route geometry, drawn in order (later lines on top). */
  readonly lines?: readonly MapLine[];
  /** Points the camera frames together (an offer passes provider + pickup + destination). */
  readonly fit?: readonly GeoPoint[] | null;
  /** Navigation mode: centre on `center`, rotate to `heading`, at `zoomLevel`. */
  readonly follow?: boolean;
  readonly heading?: number;
  readonly zoomLevel?: number;
  /** Bump to re-apply the camera (the locate-me button). */
  readonly recenterKey?: number;
  readonly unavailableLabel: string;
  readonly testID?: string;
}

function lineFeature(coordinates: readonly (readonly [number, number])[]): Feature<LineString> {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: coordinates
        .filter(isCoordinate)
        .map((pair) => [pair[0], pair[1]] as [number, number]),
    },
  };
}

type CameraStop =
  | {
      readonly centerCoordinate: [number, number];
      readonly zoomLevel: number;
      readonly heading: number;
    }
  | {
      readonly bounds: {
        readonly ne: [number, number];
        readonly sw: [number, number];
        readonly paddingTop: number;
        readonly paddingBottom: number;
        readonly paddingLeft: number;
        readonly paddingRight: number;
      };
    };

/**
 * The camera stop.
 *
 * Follow mode wins: navigation must not be dragged back by a stale fit box. Otherwise a box around
 * the fit points with room at the bottom for the sheet/card, or the plain centre at city zoom.
 */
export function cameraSettings(
  center: GeoPoint | null | undefined,
  fit: readonly (GeoPoint | null | undefined)[] | null | undefined,
  follow: boolean,
  heading: number,
  zoomLevel: number,
): CameraStop {
  const safeCenter = isPoint(center) ? center : DEFAULT_MAP_CENTER;
  const points = (Array.isArray(fit) ? fit : []).filter((point) => isPoint(point));
  const safeHeading = Number.isFinite(heading) ? heading : 0;
  const safeZoom = Number.isFinite(zoomLevel) ? zoomLevel : 16;
  if (follow) {
    return {
      centerCoordinate: [safeCenter.lng, safeCenter.lat],
      zoomLevel: safeZoom,
      heading: safeHeading,
    };
  }
  if (points.length === 0) {
    return { centerCoordinate: [safeCenter.lng, safeCenter.lat], zoomLevel: 14, heading: 0 };
  }
  if (points.length === 1) {
    const only = points[0];
    return {
      centerCoordinate:
        only === undefined ? [safeCenter.lng, safeCenter.lat] : [only.lng, only.lat],
      zoomLevel: 15,
      heading: 0,
    };
  }
  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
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
      paddingTop: 120,
      paddingBottom: 360,
      paddingLeft: 40,
      paddingRight: 40,
    },
  };
}

export function MapCanvas({
  center = DEFAULT_MAP_CENTER,
  pickup = null,
  destination = null,
  lines = [],
  fit = null,
  follow = false,
  heading = 0,
  zoomLevel = 17,
  recenterKey = 0,
  unavailableLabel,
  testID = "map",
}: MapCanvasProps): ReactElement {
  const endpoints = useMemo(() => readMapEndpoints(), []);
  const style = useMemo(() => (endpoints === null ? null : buildMapStyle(endpoints)), [endpoints]);
  const safeFit = useMemo(
    () => (Array.isArray(fit) ? fit.filter((point) => isPoint(point)) : []),
    [fit],
  );
  const safeCenter = isPoint(center) ? center : DEFAULT_MAP_CENTER;
  const settings = useMemo(
    () => cameraSettings(safeCenter, safeFit, follow, heading, zoomLevel),
    [safeCenter, safeFit, follow, heading, zoomLevel],
  );
  const cameraKey = `${String(recenterKey)}|${follow ? `follow:${String(zoomLevel)}` : safeFit.length === 0 ? "center" : safeFit.map((point) => `${point.lat},${point.lng}`).join("|")}`;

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
        <Camera key={cameraKey} defaultSettings={settings} />
        {lines.map((line) => {
          const coordinates = line.coordinates.filter(isCoordinate);
          return coordinates.length < 2 ? null : (
            <ShapeSource key={line.id} id={line.id} shape={lineFeature(coordinates)}>
              <LineLayer
                id={`${line.id}-line`}
                style={{
                  lineColor: line.color,
                  lineWidth: line.width ?? 5,
                  lineCap: "round",
                  lineJoin: "round",
                  ...(line.dashed === true ? { lineDasharray: [1.6, 1.2] } : {}),
                }}
              />
            </ShapeSource>
          );
        })}
        <PointAnnotation id="provider" coordinate={[safeCenter.lng, safeCenter.lat]}>
          <View style={styles.me} accessibilityLabel="provider-position">
            <Ionicons name="navigate" size={12} color="#ffffff" />
          </View>
        </PointAnnotation>
        {isPoint(pickup) ? (
          <PointAnnotation id="pickup" coordinate={[pickup.lng, pickup.lat]}>
            <View style={styles.pickup} accessibilityLabel="pickup">
              <Ionicons name="person" size={15} color="#ffffff" />
            </View>
          </PointAnnotation>
        ) : null}
        {isPoint(destination) ? (
          <PointAnnotation id="destination" coordinate={[destination.lng, destination.lat]}>
            <View style={styles.destination} accessibilityLabel="destination">
              <Ionicons name="flag" size={15} color="#ffffff" />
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
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "#1d6ff2",
    borderWidth: 3,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  pickup: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#0e7c66",
    borderWidth: 3,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  destination: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#14201c",
    borderWidth: 3,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
});
