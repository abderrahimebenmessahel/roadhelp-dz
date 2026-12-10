/**
 * The offer countdown, as a ring.
 *
 * WHY SVG: the ring is the one piece of the offer that must be readable at a glance from a mount, and
 * a rotated pair of half-circles (the usual no-dependency trick) renders a seam at some angles. The
 * app already depends on `react-native-svg` for nothing else, so it is one small native module for a
 * control a driver looks at for twenty seconds.
 *
 * The number and the arc are computed from the SAME remaining milliseconds, so they cannot disagree.
 */

import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

export interface CountdownRingProps {
  readonly remainingMs: number;
  /** The offer's whole window, so the arc starts full. */
  readonly totalMs: number;
  readonly size?: number;
  readonly testID?: string;
}

export function CountdownRing({
  remainingMs,
  totalMs,
  size = 56,
  testID,
}: CountdownRingProps): ReactElement {
  const stroke = 5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const ratio = totalMs <= 0 ? 0 : Math.max(0, Math.min(1, remainingMs / totalMs));
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));

  return (
    <View
      style={{ width: size, height: size }}
      testID={testID}
      accessibilityLabel={`${String(seconds)}s`}
    >
      <Svg width={size} height={size} style={styles.svg}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="#e4e0d6"
          strokeWidth={stroke}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="#8a5200"
          strokeWidth={stroke}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${String(circumference)}`}
          strokeDashoffset={circumference * (1 - ratio)}
        />
      </Svg>
      <Text style={[styles.label, { fontSize: size / 3.5 }]} accessibilityElementsHidden>
        {String(seconds)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  svg: { transform: [{ rotate: "-90deg" }] },
  label: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    textAlignVertical: "center",
    textAlign: "center",
    fontWeight: "800",
    color: "#14201c",
    fontVariant: ["tabular-nums"],
  },
});
