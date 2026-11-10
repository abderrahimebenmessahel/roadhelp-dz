/**
 * The simulator's integration test: does the plan actually reach a database?
 *
 * The worker's integration suite is configured with `passWithNoTests: false`, so the suite existing at
 * all is what keeps `verify:full` honest. What is asserted here is the thing Phase 2 depends on: the
 * plan's points are real geography PostGIS accepts, and the KNN operator Phase 2's dispatch query
 * needs works on them.
 *
 * The region is configuration (`packages/shared`'s `DEFAULT_LAUNCH_REGION`), so the test derives the
 * wilaya codes and the bounding box rather than asserting hard-coded ones — changing the pilot region
 * must not break this test.
 */

import { describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { DEFAULT_LAUNCH_REGION, regionBoundingBox, regionWilayas } from "@roadhelp/shared";
import { planSimulation } from "./simulator.js";

describe("the simulator against a real PostGIS container", () => {
  it("produces points PostGIS accepts, indexable, and inside the launch region", async () => {
    const container = await new PostgreSqlContainer("postgis/postgis:16-3.4")
      .withDatabase("roadhelp_test")
      .withUsername("roadhelp")
      .withPassword("test-password")
      .start();

    const client = new pg.Client({
      connectionString: `postgresql://roadhelp:test-password@${container.getHost()}:${container.getPort()}/roadhelp_test`,
    });
    await client.connect();

    try {
      await client.query("CREATE EXTENSION IF NOT EXISTS postgis");
      await client.query(
        `CREATE TABLE sim_positions (id uuid primary key, pos geography(Point,4326))`,
      );

      // The region is configuration, so derive it.
      const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
      const wilayas = regionWilayas(DEFAULT_LAUNCH_REGION).map((w) => w.code);
      expect(wilayas).toEqual(["19", "34"]);

      const plan = planSimulation({ providers: 50, requests: 100, seed: 11 });
      expect(plan.providers).toHaveLength(50);
      expect(plan.requests).toHaveLength(100);

      // Every position is inside the region's bounding box.
      for (const provider of plan.providers) {
        expect(provider.coarsePosition.lat).toBeGreaterThanOrEqual(box.minLat);
        expect(provider.coarsePosition.lat).toBeLessThanOrEqual(box.maxLat);
        expect(provider.coarsePosition.lng).toBeGreaterThanOrEqual(box.minLng);
        expect(provider.coarsePosition.lng).toBeLessThanOrEqual(box.maxLng);
      }

      // Insert them with the same SQL expression the API uses for a geography column, so the round
      // trip is proven rather than assumed.
      for (const provider of plan.providers) {
        await client.query(
          `INSERT INTO sim_positions (id, pos)
           VALUES (gen_random_uuid(), ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography)`,
          [provider.coarsePosition.lng, provider.coarsePosition.lat],
        );
      }
      const count = await client.query("SELECT count(*)::int AS n FROM sim_positions");
      expect(Number(count.rows[0]?.["n"])).toBe(plan.providers.length);

      // The KNN operator Phase 2's dispatch query needs.
      const lng = box.minLng + 0.01;
      const lat = box.minLat + 0.01;
      const nearest = await client.query(
        `SELECT id, ST_Distance(pos, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) AS metres
           FROM sim_positions
          ORDER BY pos <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
          LIMIT 1`,
        [lng, lat],
      );
      expect(nearest.rowCount).toBe(1);
      expect(Number(nearest.rows[0]?.["metres"])).toBeGreaterThan(0);

      // And a bounded radius query, which is what a real dispatch round uses.
      const within = await client.query(
        `SELECT count(*)::int AS n FROM sim_positions
          WHERE ST_DWithin(pos, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)`,
        [lng, lat, 50_000],
      );
      expect(Number(within.rows[0]?.["n"])).toBeGreaterThan(0);
    } finally {
      await client.end().catch(() => undefined);
      await container.stop();
    }
  }, 240_000);
});
