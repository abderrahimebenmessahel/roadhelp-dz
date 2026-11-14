/**
 * Seed data for the pilot region: Sétif and Bordj Bou Arreridj plus the A1 segment.
 *
 * The point of the seed is a demo a partner or an investor can watch, and a load-test run that does
 * not need real users. Everything here is real-shaped data inside the owner's launch region — the
 * region comes from `@roadhelp/shared`'s `DEFAULT_LAUNCH_REGION`, never a hard-coded box.
 *
 * Deterministic: the same seed produces the same rows, so a demo can be reset to a known state and a
 * failing run reproduced from its seed.
 *
 * The generator is local rather than imported from `apps/worker`: the worker's simulator is built to
 * run as a CLI against a JSON contract, and pulling it into the API's dependency graph would mean the
 * API cannot start without the worker's build. Both read `DEFAULT_LAUNCH_REGION`, so the data has the
 * same shape by construction rather than by import.
 */

import { createHash } from "node:crypto";
import pg from "pg";
import {
  DEFAULT_LAUNCH_REGION,
  describeRegion,
  PROBLEM_TYPES,
  PROVIDER_CLASSES,
  regionBoundingBox,
  regionWilayas,
  VEHICLE_CLASSES,
  type ProviderClass,
  type VehicleClass,
} from "@roadhelp/shared";

export interface SeedOptions {
  readonly providers?: number;
  readonly requests?: number;
  readonly seed?: number;
}

export interface SeedReport {
  readonly users: number;
  readonly providers: number;
  readonly directoryEntries: number;
  readonly requests: number;
  readonly region: string;
  readonly boundingBox: { minLat: number; minLng: number; maxLat: number; maxLng: number };
}

interface SeededProvider {
  readonly providerClass: ProviderClass;
  readonly vehicleClass: VehicleClass;
  readonly coordinate: { readonly lat: number; readonly lng: number };
  readonly online: boolean;
  readonly services: readonly string[];
}

interface SeededRequest {
  readonly pickup: { readonly coordinate: { lat: number; lng: number } };
  readonly destination: { readonly coordinate: { lat: number; lng: number } };
  readonly problemType: (typeof PROBLEM_TYPES)[number];
  readonly vehicleClass: VehicleClass;
}

/** A seeded PRNG: small, fast, and reproducible to the bit across platforms. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CLASS_SERVICES: Readonly<Record<ProviderClass, readonly string[]>> = {
  TOW_TRUCK: ["TOW_TO_DESTINATION"],
  MOBILE_MECHANIC: ["MOBILE_MECHANIC_ON_SITE"],
  VULCANISATEUR: ["TYRE_CHANGE"],
  FUEL_DELIVERY: ["FUEL_DELIVERY"],
};

function pointIn(
  box: { minLat: number; maxLat: number; minLng: number; maxLng: number },
  random: () => number,
): { lat: number; lng: number } {
  return {
    lat: box.minLat + random() * (box.maxLat - box.minLat),
    lng: box.minLng + random() * (box.maxLng - box.minLng),
  };
}

function pick<T>(items: readonly T[], random: () => number): T {
  const index = Math.floor(random() * items.length);
  return items[Math.min(Math.max(index, 0), items.length - 1)] as T;
}

/** The seed plan, generated from the launch region so the data is regional by configuration. */
function planSeed(options: Required<SeedOptions>): {
  providers: readonly SeededProvider[];
  requests: readonly SeededRequest[];
} {
  const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
  const random = mulberry32(options.seed);

  const providers: SeededProvider[] = Array.from({ length: options.providers }, () => {
    const providerClass = pick(PROVIDER_CLASSES, random);
    return {
      providerClass,
      // A tow truck's vehicle class is bounded by what it tows.
      vehicleClass:
        providerClass === "TOW_TRUCK" ? "POIDS_LOURD" : pick(VEHICLE_CLASSES.slice(0, 5), random),
      coordinate: pointIn(box, random),
      online: random() < 0.7,
      services: CLASS_SERVICES[providerClass],
    };
  });

  const requests: SeededRequest[] = Array.from({ length: options.requests }, () => ({
    pickup: { coordinate: pointIn(box, random) },
    destination: { coordinate: pointIn(box, random) },
    problemType: pick(PROBLEM_TYPES, random),
    vehicleClass: pick(VEHICLE_CLASSES, random),
  }));

  return { providers, requests };
}

/** Stable ids derived from a label, so re-running the seed is idempotent on conflict. */
function seededUuid(label: string): string {
  const hash = createHash("sha256").update(`roadhelp-seed:${label}`).digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(14, 17)}`,
    `9${hash.slice(19, 22)}`,
    hash.slice(23, 35),
  ].join("-");
}

/**
 * A small square around a point, as WKT.
 *
 * WKT, because a polygon with five corners as separate parameters makes the SQL unreadable.
 */
function coverageWkt(centre: { lat: number; lng: number }): string {
  const delta = 0.01;
  const { lat, lng } = centre;
  const ring = [
    [lng - delta, lat - delta],
    [lng + delta, lat - delta],
    [lng + delta, lat + delta],
    [lng - delta, lat + delta],
    [lng - delta, lat - delta],
  ]
    .map(([long, latt]) => `${String(long)} ${String(latt)}`)
    .join(", ");
  return `SRID=4326;POLYGON((${ring}))`;
}

/** Straight-line metres, for a seed snapshot's own bookkeeping — never a dispatch distance. */
function distanceBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Seed the database.
 *
 * Idempotent: `ON CONFLICT DO NOTHING` throughout and `seededUuid` labels, so a second run does not
 * duplicate rows. A demo that needs a fresh start uses `pnpm db:reset`, not this.
 */
export async function runSeed(databaseUrl: string, options: SeedOptions = {}): Promise<SeedReport> {
  const providerCount = options.providers ?? 25;
  const requestCount = options.requests ?? 40;
  const seed = options.seed ?? 2026;

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  const wilayas = regionWilayas(DEFAULT_LAUNCH_REGION);
  const box = regionBoundingBox(DEFAULT_LAUNCH_REGION);
  const plan = planSeed({ providers: providerCount, requests: requestCount, seed });

  try {
    await client.query("BEGIN");

    // 1. A customer and an admin. Both phones are Algerian and normalised to E.164.
    const userIds = [seededUuid("user-customer-1"), seededUuid("user-admin-1")];
    for (const [index, id] of userIds.entries()) {
      await client.query(
        `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $5, now(), '2026-11-09')
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          index === 0 ? "+213555000001" : "+213555000002",
          index === 0 ? "CUSTOMER" : "ADMIN",
          index === 0 ? "زبون تجريبي" : "Administrateur",
          "ar",
        ],
      );
    }

    // 2. Providers, each with the capability rows dispatch filters on.
    const providerIds: string[] = [];
    for (const [index, seeded] of plan.providers.entries()) {
      const padded = String(index + 1).padStart(4, "0");
      const providerUserId = seededUuid(`provider-user-${padded}`);
      await client.query(
        `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
         VALUES ($1, $2, 'PROVIDER', 'ACTIVE', $3, 'fr', now(), '2026-11-09')
         ON CONFLICT (id) DO NOTHING`,
        [
          providerUserId,
          `+213555${String(index + 100).padStart(6, "0")}`,
          `Fournisseur ${String(index + 1)}`,
        ],
      );

      const id = seededUuid(`provider-${padded}`);
      // The point is built in SQL so the two coordinates stay parameters: node-postgres has no
      // geography serialiser, and interpolating them would put numbers into the statement text.
      await client.query(
        `INSERT INTO providers (
           id, user_id, provider_class, legal_name, status, accepted_terms_at,
           coverage, is_online, last_position, last_position_at
         ) VALUES ($1, $2, $3, $4, 'VERIFIED', now(), $5, $6,
           ST_SetSRID(ST_MakePoint($7, $8), 4326)::geography, now())
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          providerUserId,
          seeded.providerClass,
          `Entreprise ${String(index + 1)}`,
          coverageWkt(seeded.coordinate),
          seeded.online,
          seeded.coordinate.lng,
          seeded.coordinate.lat,
        ],
      );

      // The capability records what the generator decided for THIS provider. Writing a constant
      // instead of `seeded.vehicleClass` is not a shortcut: dispatch matches `pc.vehicle_class` to the
      // request's class exactly (ADR-0015 §candidate eligibility), so a provider whose row says
      // POIDS_LOURD while its own class is CITADINE is invisible to every citadine job — a seeded
      // fleet that a real request can never match.
      for (const service of seeded.services) {
        await client.query(
          `INSERT INTO provider_capabilities (provider_id, service_type, vehicle_class)
           VALUES ($1, $2, $3)
           ON CONFLICT (provider_id, service_type, vehicle_class) DO NOTHING`,
          [id, service, seeded.vehicleClass],
        );
      }
      providerIds.push(id);
    }

    // 3. Directory entries: real-shaped mechanics and stations in the two wilayas.
    const directoryCount = Math.min(12, providerCount);
    for (let index = 0; index < directoryCount; index += 1) {
      const provider = plan.providers[index];
      if (provider === undefined) continue;
      const wilaya = wilayas[index % wilayas.length];
      await client.query(
        `INSERT INTO directory_entries (
           id, type, name, phone_e164, location, address, wilaya, status, added_by, source, created_at, updated_at
         ) VALUES ($1, $2, $3, $4,
           ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography, $7, $8, 'APPROVED', $9, 'SEED', now(), now())
         ON CONFLICT (id) DO NOTHING`,
        [
          seededUuid(`directory-${String(index + 1).padStart(4, "0")}`),
          provider.providerClass === "VULCANISATEUR" ? "VULCANISATEUR" : "MECHANIC",
          `ميكانيكي تجريبي ${String(index + 1)}`,
          `+213555${String(index + 200).padStart(6, "0")}`,
          provider.coordinate.lng,
          provider.coordinate.lat,
          `${wilaya?.nameAr ?? DEFAULT_LAUNCH_REGION.nameAr} - الطريق`,
          wilaya?.code ?? "19",
          userIds[0],
        ],
      );
    }

    // 4. Requests, each with a frozen price snapshot (ADR-0010).
    let seededRequests = 0;
    for (const [index, seeded] of plan.requests.entries()) {
      if (index >= requestCount) break;
      const tariff = await client.query(
        "SELECT id, base_fare_minor, per_km_minor FROM tariffs ORDER BY version LIMIT 1",
      );
      const tariffRow = tariff.rows[0] as Record<string, unknown> | undefined;
      if (tariffRow === undefined) {
        throw new Error("no tariff row exists; run the migrations before seeding");
      }

      const snapshot = {
        tariffVersionId: String(tariffRow["id"]),
        currency: "DZD",
        baseFareMinor: Number(tariffRow["base_fare_minor"]),
        perKmFareMinor: Number(tariffRow["per_km_minor"]),
        distanceMeters: Math.round(
          distanceBetween(seeded.pickup.coordinate, seeded.destination.coordinate),
        ),
        totalMinor: Number(tariffRow["base_fare_minor"]) + Number(tariffRow["per_km_minor"]) * 12,
        computedAt: new Date().toISOString(),
      };

      const result = await client.query(
        `INSERT INTO service_requests (
           id, request_key, customer_id, problem_type, vehicle_class, pickup, pickup_manual,
           destination, destination_type, status, price_snapshot, tariff_version_id, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5,
           ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography, true,
           ST_SetSRID(ST_MakePoint($8, $9), 4326)::geography,
           'CUSTOM_PIN', 'DRAFT', $10, $11, now(), now())
         ON CONFLICT (request_key) DO NOTHING`,
        [
          seededUuid(`request-${String(index + 1).padStart(4, "0")}`),
          `seed-req-${String(index + 1).padStart(4, "0")}`,
          userIds[0],
          seeded.problemType,
          seeded.vehicleClass,
          seeded.pickup.coordinate.lng,
          seeded.pickup.coordinate.lat,
          seeded.destination.coordinate.lng,
          seeded.destination.coordinate.lat,
          JSON.stringify(snapshot),
          String(tariffRow["id"]),
        ],
      );
      if ((result.rowCount ?? 0) > 0) seededRequests += 1;
    }

    await client.query("COMMIT");

    return {
      users: providerCount + 2,
      providers: providerIds.length,
      directoryEntries: directoryCount,
      requests: seededRequests,
      region: describeRegion(DEFAULT_LAUNCH_REGION),
      boundingBox: box,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
