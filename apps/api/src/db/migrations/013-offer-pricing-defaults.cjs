/**
 * Every offer carries its pricing snapshot, even when it was inserted by a test or a migration.
 *
 * The application always supplies these columns (DispatchService reads the band once per round).
 * This trigger is the database's own guarantee: an offer without a reference price cannot be
 * answered meaningfully, so a row that omits them is filled from the request's frozen quote, the
 * tariff floor/cap and the configured band — or the INSERT fails because those do not exist.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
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
  pgm.sql(`
    CREATE TRIGGER offers_fill_pricing
      BEFORE INSERT ON offers
      FOR EACH ROW EXECUTE FUNCTION fill_offer_pricing();
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`DROP TRIGGER IF EXISTS offers_fill_pricing ON offers;`);
  pgm.sql(`DROP FUNCTION IF EXISTS fill_offer_pricing();`);
};
