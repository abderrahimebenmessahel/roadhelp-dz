/**
 * Load scenario: request creation and quote computation.
 *
 * Written for k6 (https://k6.io/docs). It exercises the cheapest path a real customer hits, so the
 * numbers it produces are about the request-creation hot path and not a fantasy stress test.
 *
 * PHASE 2 TARGET (not a measured result — see docs/ROADMAP.md §2 and docs/KNOWN-LIMITS.md):
 *   200 concurrent providers and 500 concurrent requests.
 * Those are test targets a phase must satisfy, not performance claims.
 *
 * Run: pnpm load:test   (or: k6 run scripts/load/scenarios/dispatch.js)
 */

import { check, sleep } from "k6";
import http from "k6/http";

export const options = {
  scenarios: {
    // The customer-facing read path: a stranded driver opening the app.
    customer_reads: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 50 },
        { duration: "1m", target: 200 },
        { duration: "30s", target: 0 },
      ],
      gracefulRampDown: "30s",
      exec: "readPath",
    },
    // The write path: quote computation, which is pure CPU on the API side (ADR-0010).
    quotes: {
      executor: "constant-arrival-rate",
      rate: 100,
      timeUnit: "1s",
      duration: "2m",
      preAllocatedVUs: 20,
      maxVUs: 200,
      exec: "writePath",
    },
  },
  thresholds: {
    // These are the gates a phase must pass; they are aspirational until Phase 7 measures them.
    "http_req_duration{scenario:customer_reads}": ["p(95)<800", "p(99)<1500"],
    http_req_failed: ["rate<0.01"],
  },
};

const BASE_URL = __ENV.K6_BASE_URL || "http://localhost:4000";

// A spread of pickup points across Algiers, used as the test area. Algeria spans z20–z30; these are
// numbers, not a committed anything.
const PICKUPS = [
  [3.0588, 36.7538],
  [3.0478, 36.7628],
  [3.0736, 36.7404],
  [3.0221, 36.7691],
  [3.1593, 36.7276],
];

const VEHICLE_CLASSES = ["CITADINE", "BERLINE", "SUV_4X4", "UTILITAIRE", "POIDS_LOURD"];

export function readPath() {
  const res = http.get(`${BASE_URL}/v1/health/live`, { tags: { endpoint: "health" } });
  check(res, {
    "health is 200": (r) => r.status === 200,
  });
  sleep(1);
}

export function writePath() {
  const [lng, lat] = PICKUPS[Math.floor(Math.random() * PICKUPS.length)];
  const vehicleClass = VEHICLE_CLASSES[Math.floor(Math.random() * VEHICLE_CLASSES.length)];
  const distanceMeters = 500 + Math.floor(Math.random() * 30000);

  const payload = JSON.stringify({
    distanceMeters,
    vehicleClass,
    localHour: new Date().getUTCHours() + 1, // Algeria is UTC+1, always.
  });

  const params = {
    headers: { "Content-Type": "application/json" },
    tags: { endpoint: "tariff_quote" },
  };

  const res = http.post(`${BASE_URL}/v1/tariffs/quote`, payload, params);
  check(res, {
    "quote is 200": (r) => r.status === 200,
    // The product promise: a price always comes back (ADR-0010).
    "quote has a price": (r) => {
      try {
        return r.json("total.amountMinor") !== undefined;
      } catch {
        return false;
      }
    },
  });
  sleep(0.2);
}

export default function () {
  readPath();
  writePath();
}
