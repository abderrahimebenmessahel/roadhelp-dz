/**
 * The seed, against a real database.
 *
 * What this proves beyond "the script runs":
 *  - the seeded data is inside the owner's launch region, because the region is configuration and a
 *    region change must not leave stale coordinates behind;
 *  - every seeded request carries a frozen price snapshot (ADR-0010);
 *  - the seed is idempotent, so a second run does not duplicate rows (a demo that doubles its
 *    customers on the second start is not a demo anyone can trust).
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_LAUNCH_REGION, regionBoundingBox, regionWilayas } from "@roadhelp/shared";
import { runSeed } from "../src/db/seed.js";
import { startTestDatabase } from "./postgis-container.js";

describe("the seed against a real PostGIS container", () => {
  it("populates the pilot region and nothing else", async () => {
    const db = await startTestDatabase();
    try {
      const report = await runSeed(db.connectionString, {
        providers: 20,
        requests: 30,
        seed: 2026,
      });

      expect(report.providers).toBe(20);
      // The report names the region the owner chose, and its bounding box matches the region config.
      expect(report.region).toContain("Sétif");
      expect(report.region).toContain("Bordj Bou Arreridj");
      expect(report.boundingBox).toEqual(regionBoundingBox(DEFAULT_LAUNCH_REGION));

      // Every seeded directory entry is in one of the launch region's wilayas.
      const wilayas = regionWilayas(DEFAULT_LAUNCH_REGION).map((w) => w.code);
      const rows = await db.client.query(
        "SELECT DISTINCT wilaya FROM directory_entries ORDER BY wilaya",
      );
      expect(rows.rows.map((r) => String(r["wilaya"]))).toEqual(wilayas);

      // Every seeded point is inside the region's bounding box, extended by the margin.
      const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
      const points = await db.client.query(
        `SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
           FROM directory_entries`,
      );
      for (const point of points.rows) {
        expect(Number(point["lat"])).toBeGreaterThanOrEqual(box.minLat);
        expect(Number(point["lat"])).toBeLessThanOrEqual(box.maxLat);
        expect(Number(point["lng"])).toBeGreaterThanOrEqual(box.minLng);
        expect(Number(point["lng"])).toBeLessThanOrEqual(box.maxLng);
      }
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("freezes a price snapshot on every seeded request", async () => {
    const db = await startTestDatabase();
    try {
      await runSeed(db.connectionString, { providers: 10, requests: 20, seed: 7 });
      const rows = await db.client.query(
        `SELECT price_snapshot, tariff_version_id FROM service_requests`,
      );
      expect(rows.rowCount).toBe(20);
      for (const row of rows.rows) {
        const snapshot = row["price_snapshot"] as { totalMinor?: number; tariffVersionId?: string };
        expect(snapshot.totalMinor).toBeGreaterThan(0);
        // The snapshot points at a real tariff row, so a dispute can be replayed (ADR-0010).
        expect(row["tariff_version_id"]).toBeTruthy();
        const tariff = await db.client.query("SELECT id FROM tariffs WHERE id = $1", [
          String(row["tariff_version_id"]),
        ]);
        expect(tariff.rowCount).toBe(1);
      }
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("is idempotent: a second run does not duplicate anything", async () => {
    const db = await startTestDatabase();
    try {
      await runSeed(db.connectionString, { providers: 12, requests: 24, seed: 3 });
      const counts = async (): Promise<Record<string, number>> => {
        const out: Record<string, number> = {};
        for (const table of ["users", "providers", "directory_entries", "service_requests"]) {
          const r = await db.client.query(`SELECT count(*)::int AS n FROM ${table}`);
          out[table] = Number(r.rows[0]?.["n"]);
        }
        return out;
      };
      const first = await counts();
      const secondReport = await runSeed(db.connectionString, {
        providers: 12,
        requests: 24,
        seed: 3,
      });
      const second = await counts();

      expect(second).toEqual(first);
      // The second run reports zero new requests, not "I inserted 24 again".
      expect(secondReport.requests).toBe(0);
    } finally {
      await db.stop();
    }
  }, 240_000);
});
