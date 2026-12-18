import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDriveSchedule,
  buildRouteMetrics,
  haversineMeters,
  parseArgs,
  pointAtDistance,
} from "./route.mjs";

describe("route sampling", () => {
  const square = [
    [5.0, 36.0],
    [5.0, 36.001],
    [5.001, 36.001],
  ];

  it("measures a known latitude delta (~111 m per 0.001 degree)", () => {
    const meters = haversineMeters({ lat: 36, lng: 5 }, { lat: 36.001, lng: 5 });
    assert.ok(meters > 110 && meters < 112, `expected ~111 m, got ${meters}`);
  });

  it("interpolates midpoints along both segments", () => {
    const metrics = buildRouteMetrics(square);
    assert.ok(metrics.totalMeters > 200);
    const onFirst = pointAtDistance(metrics.points, metrics.cumulative, metrics.cumulative[1] / 2);
    assert.ok(onFirst.lat > 36.0004 && onFirst.lat < 36.0006);
    assert.equal(onFirst.lng, 5);
    const end = pointAtDistance(metrics.points, metrics.cumulative, metrics.totalMeters * 2);
    assert.deepEqual(end, { lat: 36.001, lng: 5.001 });
  });

  it("builds a schedule that moves at the chosen speed and ends at the destination", () => {
    const line = [
      [5.0, 36.0],
      [5.0, 36.01],
    ];
    const metrics = buildRouteMetrics(line);
    const speedKmh = 36; // 10 m/s
    const schedule = buildDriveSchedule(metrics.points, metrics.cumulative, speedKmh, 1000);
    assert.equal(schedule.samples[0].distanceMeters, 0);
    assert.equal(schedule.samples.at(-1).distanceMeters, schedule.totalMeters);
    assert.ok(Math.abs(schedule.durationSeconds - schedule.totalMeters / 10) < 1e-6);
    assert.equal(schedule.samples.at(-1).lat, 36.01);
    assert.equal(schedule.samples.at(-1).lng, 5.0);
    assert.equal(schedule.samples[1].atSeconds, 1);
    assert.ok(Math.abs(schedule.samples[1].distanceMeters - 10) < 1e-6);
  });

  it("rejects a non-positive speed and parses flags", () => {
    const metrics = buildRouteMetrics(square);
    assert.throws(
      () => buildDriveSchedule(metrics.points, metrics.cumulative, 0, 1000),
      /speed must be a positive/,
    );
    const parsed = parseArgs([
      "--from-lat",
      "36.1",
      "--from-lng",
      "5.4",
      "--to-lat",
      "36.2",
      "--to-lng",
      "5.5",
      "--speed",
      "25",
    ]);
    assert.equal(parsed.fromLat, 36.1);
    assert.equal(parsed.toLng, 5.5);
    assert.equal(parsed.speedKmh, 25);
  });
});
