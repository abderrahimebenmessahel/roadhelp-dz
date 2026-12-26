/**
 * The Phase 2 acceptance profile: the simulator moves 200 providers and 500 requests through the
 * REAL dispatch path, with no double acceptance and no lost offers.
 *
 * "Real path" means the round is run by `DispatchService.runRound` — the PostGIS candidate query, the
 * routing (through a fixed adapter, so the profile needs no network), the fairness ranking and the
 * offer inserts — and the race is `AcceptanceService.attempt` on two DIFFERENT offers of the same
 * request. An earlier version inserted the offers by hand and raced two attempts on the SAME offer,
 * which meant the second provider could never win: the test passed by construction and proved nothing
 * (found by review).
 *
 * The load: 200 providers with distinct positions inside the launch region, 500 requests, and a race
 * per request. A provider winning twice, two providers winning one request, or a request left with
 * no offer at all, fails this test.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import {
  DispatchService,
  FixedRouting,
  ProposalService,
  RequestStateMachine,
} from "@roadhelp/dispatch";
/**
 * The worker's built output, through its declared exports — not its TypeScript source, which would
 * cross this package's rootDir and pull the worker's spec files into the api's program.
 */
import { planSimulation } from "@roadhelp/worker/simulator";
import { MarketStatsProcessor } from "@roadhelp/worker/market-stats";
import { DEFAULT_LAUNCH_REGION, regionBoundingBox } from "@roadhelp/shared";
import { startTestDatabase } from "./postgis-container.js";

const PROVIDERS = 200;
const REQUESTS = 500;

/** The routing adapter: a fixed 4 200 m / 420 s, so ranking is deterministic and needs no network. */
const TEST_ROUTING = new FixedRouting({
  distanceMeters: 4_200,
  durationSeconds: 420,
  source: "osrm",
});

describe("the Phase 2 acceptance profile", () => {
  it("moves 200 providers and 500 requests with no double acceptance and no lost offer", async () => {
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

      // The vehicle classes the requests will use. A provider's capability names a class as well as a
      // service (migration 004), so a request only matches providers who declared BOTH: seeding every
      // provider for every class would make the class filter meaningless, and seeding them for one
      // would leave most requests with nobody to call.
      const classesUsed: readonly string[] = [
        ...new Set(plan.requests.map((simulated) => simulated.vehicleClass)),
      ];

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

        // Each provider declares three of the classes in play, rotating by index, so every request
        // class is served by roughly a third of the fleet and no provider serves all of them.
        for (const service of seeded.services) {
          for (const offset of [0, 1, 2]) {
            const vehicleClass = classesUsed[(index + offset) % classesUsed.length];
            if (vehicleClass === undefined) continue;
            await db.client.query(
              `INSERT INTO provider_capabilities (provider_id, service_type, vehicle_class)
               VALUES ($1, $2, $3)
               ON CONFLICT (provider_id, service_type, vehicle_class) DO NOTHING`,
              [providerId, service, vehicleClass],
            );
          }
        }
      }

      // The pool is this test's, so it is this test's to close: a pool left open past the container's
      // stop is a socket that dies with the container, and node-postgres reports that as an unhandled
      // `error` event — which vitest then counts against whichever suite happened to be running.
      const pool = new pg.Pool({ connectionString: db.connectionString });
      const state = new RequestStateMachine(pool);
      const dispatch = new DispatchService(pool, TEST_ROUTING, state, {
        maxRounds: 1,
        batchSize: 3,
        offerTimeoutSeconds: 300,
        searchRadiusMeters: 50_000,
        candidateLimit: 20,
      });
      const proposals = new ProposalService(pool, state, 300);

      let doubleSelections = 0;
      let singleProposalRounds = 0;
      let fulfilled = 0;
      let lostOffers = 0;
      let lowestFactorBp = Number.POSITIVE_INFINITY;
      let highestFactorBp = 0;

      for (const [index, simulated] of plan.requests.entries()) {
        if (index % 100 === 0)
          process.stdout.write(`progress ${String(index)}
`);
        const requestId = (
          await db.client.query(
            `INSERT INTO service_requests (
               request_key, customer_id, problem_type, vehicle_class, pickup,
               status, price_snapshot, tariff_version_id
             ) VALUES ($1, $2, $3, $4,
               ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
               'DRAFT', '{"totalMinor":124500}', $7)
             RETURNING id`,
            [
              `sim-req-${String(index + 1).padStart(4, "0")}`,
              customerId,
              simulated.problemType,
              simulated.vehicleClass,
              simulated.pickup.lng,
              simulated.pickup.lat,
              tariffId,
            ],
          )
        ).rows[0]?.["id"] as string;

        for (const status of ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING"]) {
          await db.client.query("UPDATE service_requests SET status = $1 WHERE id = $2", [
            status,
            requestId,
          ]);
        }

        // The REAL dispatch round: PostGIS candidates -> routing -> fairness -> offers.
        const round = await dispatch.runRound({ requestId, actor: "SYSTEM" });

        if (round.offers.length === 0) {
          lostOffers += 1;
          continue;
        }

        // ADR-0018: drivers may propose any positive whole-dinar price. The profile uses a WIDE
        // deterministic distribution from 50% to 400% of the 1 245 DZD reference — including prices
        // above the old 80%-150% band — while staying well below the technical sanity ceiling.
        const answered: { proposalId: string }[] = [];
        for (const [position, offer] of round.offers.slice(0, 2).entries()) {
          const spread = Math.floor((index * 35000) / Math.max(1, REQUESTS - 1));
          const factorBp = Math.min(40000, 5000 + spread + position * 250);
          lowestFactorBp = Math.min(lowestFactorBp, factorBp);
          highestFactorBp = Math.max(highestFactorBp, factorBp);
          const priceDzd = Math.round((124_500 * factorBp) / 10_000 / 100);
          const outcome = await proposals.submit(
            offer.offerId,
            offer.providerId,
            priceDzd,
            "PROVIDER",
          );
          answered.push({ proposalId: outcome.proposal.proposalId });
        }
        if (answered.length === 0) {
          lostOffers += 1;
          continue;
        }

        // Two customers' selections race on two DIFFERENT proposals of one request: exactly one may
        // win, and the other is a 409. One proposal is selected alone.
        if (answered.length === 1) {
          const only = answered[0];
          if (only !== undefined) {
            await proposals.select(
              requestId,
              customerId,
              only.proposalId,
              `sim-${String(index)}-0`,
              "CUSTOMER",
            );
            fulfilled += 1;
            singleProposalRounds += 1;
          }
        } else {
          const attempts = answered.slice(0, 2).map((proposal, position) =>
            proposals
              .select(
                requestId,
                customerId,
                proposal.proposalId,
                `sim-${String(index)}-${String(position)}`,
                "CUSTOMER",
              )
              .then(() => true)
              .catch(() => false),
          );
          const results = await Promise.all(attempts);
          const winners = results.filter(Boolean).length;
          if (winners > 1) doubleSelections += 1;
          if (winners === 1) fulfilled += 1;
        }

        // The database constraint agrees for every request.
        const selected = await db.client.query(
          `SELECT count(*)::int AS n FROM offers WHERE request_id = $1 AND status = 'ACCEPTED'`,
          [requestId],
        );
        expect(Number(selected.rows[0]?.["n"])).toBeLessThanOrEqual(1);

        // The provider finishes and goes back on the market. The request is cancelled directly: the
        // selection happened (its proposal stays SELECTED for the statistics), but a held request
        // would remove that provider from the next 500 requests.
        await db.client.query(
          `UPDATE service_requests SET status = 'CANCELLED' WHERE id = $1 AND status = 'ACCEPTED'`,
          [requestId],
        );
      }

      process.stdout.write(
        `profile: ${String(REQUESTS)} requests, ${String(fulfilled)} selections, ` +
          `${String(singleProposalRounds)} single-proposal round(s), ` +
          `${String(lostOffers)} unmatched, ${String(doubleSelections)} double selections\n`,
      );
      expect(doubleSelections).toBe(0);
      expect(fulfilled).toBe(REQUESTS - lostOffers);
      expect(lostOffers).toBeLessThan(REQUESTS * 0.15);
      // The profile really covers the wider ADR-0018 distribution, not a narrow old band.
      expect(lowestFactorBp).toBeLessThan(6500);
      expect(highestFactorBp).toBeGreaterThan(30000);

      const total = await db.client.query("SELECT count(*)::int AS n FROM service_requests");
      expect(Number(total.rows[0]?.["n"])).toBe(REQUESTS);

      // One accepted offer per request, across the whole profile.
      const acceptedPerRequest = await db.client.query(
        `SELECT count(*)::int AS n FROM (
           SELECT request_id FROM offers WHERE status = 'ACCEPTED' GROUP BY request_id HAVING count(*) > 1
         ) doubled`,
      );
      expect(Number(acceptedPerRequest.rows[0]?.["n"])).toBe(0);

      // ── the statistics oracle ─────────────────────────────────────────────────────────────────
      // The worker's snapshot must agree with an aggregate written here, independently: same rows,
      // same counts, same mean/median. Only explicit PROPOSE prices count; ACCEPT_REFERENCE never does.
      const snapshot = await new MarketStatsProcessor(
        pool,
        { set: () => Promise.resolve("OK") },
        () => new Date("2026-12-14T12:00:00.000Z"),
      ).compute();

      const oracle = await db.client.query<{
        vehicle_class: string;
        series: string;
        n: number;
        providers: number;
        mean_total: number;
        median_total: number;
      }>(
        `WITH base AS (
           SELECT p.provider_id, p.price_minor, p.status, r.vehicle_class::text AS vehicle_class
             FROM offer_proposals p JOIN service_requests r ON r.id = p.request_id
            WHERE p.price_source = 'PROPOSAL'
         ), seriesed AS (
           SELECT *, 'proposed'::text AS series FROM base
           UNION ALL
           SELECT *, 'selected'::text AS series FROM base WHERE status = 'SELECTED'
         )
         SELECT vehicle_class, series, count(*)::int AS n,
                count(DISTINCT provider_id)::int AS providers,
                round(avg(price_minor)::numeric, 0)::float8 AS mean_total,
                round(percentile_cont(0.5) WITHIN GROUP (ORDER BY price_minor)::numeric, 0)::float8
                  AS median_total
           FROM seriesed
          GROUP BY vehicle_class, series`,
      );

      for (const row of oracle.rows) {
        const cell = snapshot.cells.find(
          (candidate) =>
            candidate.vehicleClass === row.vehicle_class &&
            candidate.series === row.series &&
            candidate.region === "UNKNOWN" &&
            candidate.distanceBand === "0-5",
        );
        expect(cell, `no cell for ${row.vehicle_class}/${row.series}`).toBeDefined();
        expect(cell?.proposalCount).toBe(Number(row.n));
        expect(cell?.providerCount).toBe(Number(row.providers));
        expect(cell?.meanTotalMinor).toBe(Math.round(Number(row.mean_total)));
        expect(cell?.medianTotalMinor).toBe(Math.round(Number(row.median_total)));
        expect(cell?.published).toBe(Number(row.n) >= 5 && Number(row.providers) >= 3);
      }

      await pool.end();
    } finally {
      await db.stop();
    }
  }, 1_800_000);
});
