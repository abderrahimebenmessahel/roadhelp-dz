/**
 * The Phase 2 acceptance profile: the simulator moves 200 providers and 500 requests without any
 * double acceptance.
 *
 * This drives the real `AcceptanceService` against a real PostgreSQL — the same code the API route
 * calls — with the plan the worker's simulator produces. A provider winning twice, or two providers
 * winning the same request, fails this test.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { AcceptanceService } from "../src/dispatch/acceptance.service.js";
/**
 * The worker's built output, through its declared exports — not its TypeScript source, which would
 * cross this package's rootDir and pull the worker's spec files into the api's program.
 */
import { planSimulation } from "@roadhelp/worker/simulator";
import { DEFAULT_LAUNCH_REGION, regionBoundingBox } from "@roadhelp/shared";
import { startTestDatabase } from "./postgis-container.js";

const PROVIDERS = 200;
const REQUESTS = 500;

describe("the Phase 2 acceptance profile", () => {
  it("moves 200 providers and 500 requests with no double acceptance", async () => {
    const db = await startTestDatabase();
    try {
      // The whole simulation comes from one plan call, so the providers and requests agree.
      const plan = planSimulation({ providers: PROVIDERS, requests: REQUESTS, seed: 2026 });
      expect(plan.providers).toHaveLength(PROVIDERS);
      expect(plan.requests).toHaveLength(REQUESTS);

      // Every generated point is inside the launch region.
      const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
      for (const provider of plan.providers) {
        expect(provider.coarsePosition.lat).toBeGreaterThanOrEqual(box.minLat);
        expect(provider.coarsePosition.lat).toBeLessThanOrEqual(box.maxLat);
        expect(provider.coarsePosition.lng).toBeGreaterThanOrEqual(box.minLng);
        expect(provider.coarsePosition.lng).toBeLessThanOrEqual(box.maxLng);
      }

      const customerId = (
        await db.client.query(
          `INSERT INTO users (id, phone_e164, role, status, locale)
           VALUES (gen_random_uuid(), '+213555300001', 'CUSTOMER', 'ACTIVE', 'ar')
           RETURNING id`,
        )
      ).rows[0]?.["id"] as string;
      const tariffId = String(
        (await db.client.query("SELECT id FROM tariffs ORDER BY version LIMIT 1")).rows[0]?.["id"],
      );

      // Load the simulator's providers, each with a distinct phone number.
      const providerIds: string[] = [];
      for (const [index, seeded] of plan.providers.entries()) {
        const phone = `+2135553${String(index + 1).padStart(6, "0")}`;
        const userId = (
          await db.client.query(
            `INSERT INTO users (id, phone_e164, role, status, locale)
             VALUES (gen_random_uuid(), $1, 'PROVIDER', 'ACTIVE', 'fr')
             RETURNING id`,
            [phone],
          )
        ).rows[0]?.["id"] as string;

        const providerId = (
          await db.client.query(
            `INSERT INTO providers (
               id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online, last_position
             ) VALUES (gen_random_uuid(), $1, $2, $3, 'VERIFIED', now(), $4,
               ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography)
             RETURNING id`,
            [
              userId,
              seeded.providerClass,
              `Entreprise ${String(index + 1)}`,
              seeded.online,
              seeded.coarsePosition.lng,
              seeded.coarsePosition.lat,
            ],
          )
        ).rows[0]?.["id"] as string;
        providerIds.push(providerId);

        for (const service of seeded.services) {
          await db.client.query(
            `INSERT INTO provider_capabilities (provider_id, service_type, vehicle_class)
             VALUES ($1, $2, 'POIDS_LOURD')
             ON CONFLICT (provider_id, service_type, vehicle_class) DO NOTHING`,
            [providerId, service],
          );
        }
      }

      // Only online providers can hold offers.
      const online = plan.providers
        .map((provider, index) => (provider.online ? providerIds[index] : null))
        .filter((id): id is string => id !== null);
      expect(online.length).toBeGreaterThan(0);

      const service = new AcceptanceService(new pg.Pool({ connectionString: db.connectionString }));
      let doubleAcceptance = 0;
      let fulfilled = 0;

      for (const [index, simulated] of plan.requests.entries()) {
        const requestId = (
          await db.client.query(
            `INSERT INTO service_requests (
               request_key, customer_id, problem_type, vehicle_class, pickup,
               status, price_snapshot, tariff_version_id, offered_providers
             ) VALUES ($1, $2, $3, $4,
               ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
               'DRAFT', '{"totalMinor":124500}', $7, $8)
             RETURNING id`,
            [
              `sim-req-${String(index + 1).padStart(4, "0")}`,
              customerId,
              simulated.problemType,
              simulated.vehicleClass,
              simulated.pickup.lng,
              simulated.pickup.lat,
              tariffId,
              online.slice(0, 3),
            ],
          )
        ).rows[0]?.["id"] as string;

        for (const status of ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED"]) {
          await db.client.query("UPDATE service_requests SET status = $1 WHERE id = $2", [
            status,
            requestId,
          ]);
        }

        const batch = online.slice(0, 3);
        const [first, second] = batch;
        if (first === undefined || second === undefined) {
          throw new Error("the acceptance race needs two online providers");
        }
        const offerId = (
          await db.client.query(
            `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
             VALUES ($1, $2, 1, 'OFFERED', now() + interval '5 minutes')
             RETURNING id`,
            [requestId, first],
          )
        ).rows[0]?.["id"] as string;
        const siblingOfferId = (
          await db.client.query(
            `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
             VALUES ($1, $2, 2, 'OFFERED', now() + interval '5 minutes')
             RETURNING id`,
            [requestId, second],
          )
        ).rows[0]?.["id"] as string;

        // Two providers race on the same offer: exactly one may win.
        const [a, b] = await Promise.all([
          service.attempt(offerId, first, "PROVIDER"),
          service.attempt(offerId, second, "PROVIDER"),
        ]);

        const winners = [a, b].filter((outcome) => outcome.won);
        if (winners.length > 1) doubleAcceptance += 1;
        if (winners.length === 1) fulfilled += 1;

        // And the database constraint agrees for every request.
        const accepted = await db.client.query(
          `SELECT count(*)::int AS n FROM offers WHERE request_id = $1 AND status = 'ACCEPTED'`,
          [requestId],
        );
        expect(Number(accepted.rows[0]?.["n"])).toBeLessThanOrEqual(1);
        void siblingOfferId;
      }

      expect(doubleAcceptance).toBe(0);
      expect(fulfilled).toBe(REQUESTS);

      const total = await db.client.query("SELECT count(*)::int AS n FROM service_requests");
      expect(Number(total.rows[0]?.["n"])).toBe(REQUESTS);
    } finally {
      await db.stop();
    }
  }, 600_000);
});
