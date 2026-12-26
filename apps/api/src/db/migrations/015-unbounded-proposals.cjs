/**
 * Unbounded driver pricing (ADR-0018): the proposal range is optional and OFF by default.
 *
 *  - `proposal_ranges.enabled` defaults to false. The old percentage bounds stay in the table so a
 *    later legal answer can be applied by configuration without a migration.
 *  - `offers.range_enforced` snapshots whether the offer's bounds came from an enabled band or are
 *    only the technical sanity bounds (1 DZD .. technical ceiling).
 *  - `service_requests.search_radius_m` lets a customer "widen the search" after declining every
 *    proposal; dispatch uses the larger of this column and the deployment's default radius.
 *  - `fill_offer_pricing()` is replaced so an offer inserted without pricing columns gets the open
 *    technical bounds when its service × class band is disabled. The tariff floor/cap no longer clamp
 *    proposals: ADR-0010's cap constrains the reference only.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`ALTER TABLE proposal_ranges ADD COLUMN enabled boolean NOT NULL DEFAULT false;`);

  // Existing open offers were created under the old enforced band; keep their snapshot meaningful.
  pgm.sql(`ALTER TABLE offers ADD COLUMN range_enforced boolean NOT NULL DEFAULT false;`);
  pgm.sql(`UPDATE offers SET range_enforced = true;`);

  pgm.sql(`ALTER TABLE service_requests ADD COLUMN search_radius_m integer;`);
  pgm.sql(`
    ALTER TABLE service_requests
      ADD CONSTRAINT service_requests_search_radius_positive
      CHECK (search_radius_m IS NULL OR search_radius_m > 0);
  `);

  pgm.sql(`
    CREATE OR REPLACE FUNCTION fill_offer_pricing() RETURNS trigger AS $$
    DECLARE
      reference integer;
      range_enabled boolean;
      min_bp integer;
      max_bp integer;
      service service_type;
      ceiling constant integer := 1000000000;
    BEGIN
      IF NEW.reference_price_minor IS NOT NULL THEN
        RETURN NEW;
      END IF;

      SELECT CASE r.problem_type
               WHEN 'FLAT_TYRE' THEN 'TYRE_CHANGE'::service_type
               WHEN 'BATTERY_DEAD' THEN 'JUMP_START'::service_type
               WHEN 'OUT_OF_FUEL' THEN 'FUEL_DELIVERY'::service_type
               WHEN 'ACCIDENT' THEN 'TOW_TO_DESTINATION'::service_type
               WHEN 'ENGINE' THEN 'MOBILE_MECHANIC_ON_SITE'::service_type
               WHEN 'LOCKED_OUT' THEN 'MOBILE_MECHANIC_ON_SITE'::service_type
               ELSE 'MOBILE_MECHANIC_ON_SITE'::service_type
             END
        INTO service
        FROM service_requests r WHERE r.id = NEW.request_id;

      SELECT (r.price_snapshot->>'totalMinor')::integer,
             COALESCE(pr.enabled, false),
             COALESCE(pr.min_bp, 8000),
             COALESCE(pr.max_bp, 15000)
        INTO reference, range_enabled, min_bp, max_bp
        FROM service_requests r
        LEFT JOIN proposal_ranges pr
          ON pr.service_type = service AND pr.vehicle_class = r.vehicle_class
       WHERE r.id = NEW.request_id;

      IF reference IS NULL OR reference <= 0 THEN
        RAISE EXCEPTION 'offer % has no reference price: its request has no frozen quote', NEW.id;
      END IF;

      NEW.reference_price_minor := reference;
      NEW.service_type := service;

      IF range_enabled THEN
        NEW.range_enforced := true;
        NEW.range_min_minor := LEAST(
          GREATEST(1, ((((reference::bigint * min_bp) + 9999) / 10000)::integer)),
          ceiling
        );
        NEW.range_max_minor := LEAST(
          GREATEST((((reference::bigint * max_bp) / 10000)::integer), NEW.range_min_minor),
          ceiling
        );
      ELSE
        NEW.range_enforced := false;
        NEW.range_min_minor := 100;
        NEW.range_max_minor := ceiling;
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`
    ALTER TABLE service_requests
      DROP CONSTRAINT IF EXISTS service_requests_search_radius_positive,
      DROP COLUMN IF EXISTS search_radius_m;
  `);
  pgm.sql(`ALTER TABLE offers DROP COLUMN IF EXISTS range_enforced;`);
  pgm.sql(`ALTER TABLE proposal_ranges DROP COLUMN IF EXISTS enabled;`);

  // Restore the pre-ADR-0018 trigger exactly as migration 013 created it, so a full rollback leaves
  // the schema it started from.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION fill_offer_pricing() RETURNS trigger AS $$
    DECLARE
      reference integer;
      min_bp integer;
      max_bp integer;
      tariff_min integer;
      tariff_max integer;
      service service_type;
    BEGIN
      IF NEW.reference_price_minor IS NOT NULL THEN
        RETURN NEW;
      END IF;

      SELECT CASE r.problem_type
               WHEN 'FLAT_TYRE' THEN 'TYRE_CHANGE'::service_type
               WHEN 'BATTERY_DEAD' THEN 'JUMP_START'::service_type
               WHEN 'OUT_OF_FUEL' THEN 'FUEL_DELIVERY'::service_type
               WHEN 'ACCIDENT' THEN 'TOW_TO_DESTINATION'::service_type
               WHEN 'ENGINE' THEN 'MOBILE_MECHANIC_ON_SITE'::service_type
               WHEN 'LOCKED_OUT' THEN 'MOBILE_MECHANIC_ON_SITE'::service_type
               ELSE 'MOBILE_MECHANIC_ON_SITE'::service_type
             END
        INTO service
        FROM service_requests r WHERE r.id = NEW.request_id;

      SELECT (r.price_snapshot->>'totalMinor')::integer,
             COALESCE(pr.min_bp, 8000), COALESCE(pr.max_bp, 15000),
             t.min_fare_minor, t.max_fare_minor
        INTO reference, min_bp, max_bp, tariff_min, tariff_max
        FROM service_requests r
        JOIN tariffs t ON t.id = r.tariff_version_id
        LEFT JOIN proposal_ranges pr
          ON pr.service_type = service AND pr.vehicle_class = r.vehicle_class
       WHERE r.id = NEW.request_id;

      IF reference IS NULL OR reference <= 0 THEN
        RAISE EXCEPTION 'offer % has no reference price: its request has no frozen quote', NEW.id;
      END IF;

      NEW.reference_price_minor := reference;
      NEW.service_type := service;
      NEW.range_min_minor := GREATEST(
        ((((reference::bigint * min_bp) + 9999) / 10000)::integer),
        tariff_min
      );
      NEW.range_max_minor := LEAST(
        GREATEST(((reference::bigint * max_bp) / 10000)::integer, NEW.range_min_minor),
        tariff_max
      );
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
};
