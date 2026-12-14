/**
 * Driver proposals: reference price, allowed range, and the customer's selection.
 *
 * The pricing model changes here, deliberately and once (ADR-0017, superseding the "no bidding"
 * decision in ADR-0010's consequences):
 *
 *  1. `service_requests.price_snapshot` stays the REFERENCE price: the existing tariff engine's
 *     output, frozen at creation, NEVER rewritten. ADR-0010's arithmetic is untouched.
 *  2. A provider answers an offer with `ACCEPT_REFERENCE` or `PROPOSE(price)`. Either answer is a
 *     row in `offer_proposals`; the customer selects one. Only that selection moves the request to
 *     ACCEPTED and writes `agreed_price_minor`.
 *  3. The selected price is immutable. A trigger refuses any later change, so the admin-approved
 *     extra-charge flow remains the only way to add money after the fact.
 *  4. A provider still holds at most one open offer. "Open" now means OFFERED or PROPOSED, because a
 *     provider waiting for a customer decision is not free to take a second job.
 *
 * The range configuration is a table, not an environment variable: an administrator changes it per
 * service type and vehicle class, the change is audited, and every offer snapshots the bounds it was
 * made under. A later config change cannot rewrite an offer a provider is already looking at.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  // --- Per service type x vehicle class proposal bounds (percent of the reference price).
  pgm.createTable("proposal_ranges", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    service_type: { type: "service_type", notNull: true },
    vehicle_class: { type: "vehicle_class", notNull: true },
    /** Basis points of the reference: 8000 = 80%. */
    min_bp: { type: "integer", notNull: true },
    max_bp: { type: "integer", notNull: true },
    updated_by: { type: "uuid", references: "users", onDelete: "SET NULL" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.sql(
    `ALTER TABLE proposal_ranges
       ADD CONSTRAINT proposal_ranges_bounds
       CHECK (min_bp > 0 AND max_bp >= min_bp AND max_bp <= 20000)`,
  );
  pgm.addConstraint("proposal_ranges", "proposal_ranges_unique", {
    unique: ["service_type", "vehicle_class"],
  });

  // Defaults for every pair, so a fresh database can propose without an administrator visit.
  pgm.sql(`
    INSERT INTO proposal_ranges (service_type, vehicle_class, min_bp, max_bp)
    SELECT s.service_type, v.vehicle_class, 8000, 15000
      FROM unnest(enum_range(NULL::service_type)) AS s(service_type)
     CROSS JOIN unnest(enum_range(NULL::vehicle_class)) AS v(vehicle_class)
    ON CONFLICT (service_type, vehicle_class) DO NOTHING;
  `);

  // --- Offers learn their pricing snapshot and their outcome.
  pgm.sql(`
    ALTER TABLE offers
      ADD COLUMN reference_price_minor integer,
      ADD COLUMN range_min_minor integer,
      ADD COLUMN range_max_minor integer,
      ADD COLUMN service_type service_type,
      ADD COLUMN selected_price_minor integer,
      ADD COLUMN price_source text,
      ADD COLUMN selected_at timestamptz;
  `);

  // Backfill from the request's frozen reference. `service_type` is the pricing service: the first
  // service the problem maps to (the customer-facing service determines the range).
  pgm.sql(`
    UPDATE offers o
       SET reference_price_minor = (r.price_snapshot->>'totalMinor')::int,
           -- bigint before the multiply: the reference is in minor units, and 8000 × a 800 000
           -- minor cap overflows int4 even though the RESULT fits.
           range_min_minor = (((r.price_snapshot->>'totalMinor')::bigint * 8000) / 10000)::int,
           range_max_minor = (((r.price_snapshot->>'totalMinor')::bigint * 15000) / 10000)::int,
           service_type = CASE r.problem_type
             WHEN 'FLAT_TYRE'   THEN 'TYRE_CHANGE'
             WHEN 'BATTERY_DEAD' THEN 'JUMP_START'
             WHEN 'OUT_OF_FUEL' THEN 'FUEL_DELIVERY'
             WHEN 'ACCIDENT'    THEN 'TOW_TO_DESTINATION'
             WHEN 'ENGINE'      THEN 'MOBILE_MECHANIC_ON_SITE'
             WHEN 'LOCKED_OUT'  THEN 'MOBILE_MECHANIC_ON_SITE'
             ELSE 'MOBILE_MECHANIC_ON_SITE'
           END::service_type
      FROM service_requests r
     WHERE r.id = o.request_id;
  `);
  pgm.sql(`
    ALTER TABLE offers
      ALTER COLUMN reference_price_minor SET NOT NULL,
      ALTER COLUMN range_min_minor SET NOT NULL,
      ALTER COLUMN range_max_minor SET NOT NULL,
      ALTER COLUMN service_type SET NOT NULL;
  `);
  pgm.sql(`
    ALTER TABLE offers
      ADD CONSTRAINT offers_price_range CHECK (
        reference_price_minor > 0
        AND range_min_minor > 0
        AND range_max_minor >= range_min_minor
        AND range_max_minor <= reference_price_minor * 2
      ),
      ADD CONSTRAINT offers_selected_price_positive CHECK (
        selected_price_minor IS NULL OR selected_price_minor > 0
      ),
      ADD CONSTRAINT offers_price_source CHECK (
        price_source IS NULL OR price_source IN ('REFERENCE', 'PROPOSAL')
      );
  `);
  pgm.sql(`
    ALTER TABLE offers DROP CONSTRAINT offers_status_check;
    ALTER TABLE offers ADD CONSTRAINT offers_status_check CHECK (
      status IN ('OFFERED', 'PROPOSED', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED')
    );
  `);

  // Replace the one-open-offer rule: waiting for the customer is still holding the job.
  pgm.sql(`DROP INDEX offers_one_open_per_provider;`);
  pgm.sql(`
    CREATE UNIQUE INDEX offers_one_open_per_provider
      ON offers (provider_id) WHERE status IN ('OFFERED', 'PROPOSED');
  `);

  // --- The proposal itself: one row per offer, one ACTIVE proposal per offer by construction.
  pgm.createTable("offer_proposals", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    offer_id: {
      type: "uuid",
      notNull: true,
      unique: true,
      references: "offers",
      onDelete: "CASCADE",
    },
    request_id: {
      type: "uuid",
      notNull: true,
      references: "service_requests",
      onDelete: "CASCADE",
    },
    provider_id: { type: "uuid", notNull: true, references: "providers", onDelete: "CASCADE" },
    price_minor: { type: "integer", notNull: true },
    /** REFERENCE when the provider accepted the reference; PROPOSAL when they named a price. */
    price_source: { type: "text", notNull: true },
    status: { type: "text", notNull: true, default: "ACTIVE" },
    expires_at: { type: "timestamptz", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    withdrawn_at: { type: "timestamptz" },
    selected_at: { type: "timestamptz" },
  });
  pgm.sql(`
    ALTER TABLE offer_proposals
      ADD CONSTRAINT offer_proposals_price_positive CHECK (price_minor > 0),
      ADD CONSTRAINT offer_proposals_source CHECK (price_source IN ('REFERENCE', 'PROPOSAL')),
      ADD CONSTRAINT offer_proposals_status CHECK (
        status IN ('ACTIVE', 'WITHDRAWN', 'EXPIRED', 'SELECTED', 'CANCELLED')
      ),
      ADD CONSTRAINT offer_proposals_expiry CHECK (expires_at > created_at);
  `);
  pgm.createIndex("offer_proposals", ["request_id", "status"]);
  pgm.createIndex("offer_proposals", ["created_at"]);
  pgm.createIndex("offer_proposals", ["provider_id", "created_at"]);
  // The market statistic reads only explicit prices over a rolling window.
  pgm.sql(`
    CREATE INDEX offer_proposals_market
      ON offer_proposals (created_at, price_source, status);
  `);

  // --- The selection and the agreed price.
  pgm.sql(`
    ALTER TABLE service_requests
      ADD COLUMN selected_offer_id uuid REFERENCES offers(id) ON DELETE SET NULL,
      ADD COLUMN agreed_price_minor integer,
      ADD COLUMN agreed_price_source text,
      ADD COLUMN selected_at timestamptz,
      ADD COLUMN selection_key text,
      ADD COLUMN max_budget_minor integer;
  `);
  pgm.sql(`
    ALTER TABLE service_requests
      ADD CONSTRAINT service_requests_agreed_price_positive CHECK (
        agreed_price_minor IS NULL OR agreed_price_minor > 0
      ),
      ADD CONSTRAINT service_requests_agreed_price_source CHECK (
        agreed_price_source IS NULL OR agreed_price_source IN ('REFERENCE', 'PROPOSAL')
      ),
      ADD CONSTRAINT service_requests_budget_positive CHECK (
        max_budget_minor IS NULL OR max_budget_minor > 0
      );
  `);
  pgm.sql(`
    CREATE UNIQUE INDEX service_requests_selection_key
      ON service_requests (selection_key) WHERE selection_key IS NOT NULL;
  `);

  // Immutability: once the customer has selected, no code path may rewrite the price or the offer.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION reject_agreed_price_change() RETURNS trigger AS $$
    BEGIN
      IF OLD.agreed_price_minor IS NOT NULL
         AND (NEW.agreed_price_minor IS DISTINCT FROM OLD.agreed_price_minor
              OR NEW.selected_offer_id IS DISTINCT FROM OLD.selected_offer_id) THEN
        RAISE EXCEPTION 'the agreed price is immutable after selection (ADR-0017)';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  pgm.sql(`
    CREATE TRIGGER service_requests_agreed_price_immutable
      BEFORE UPDATE ON service_requests
      FOR EACH ROW EXECUTE FUNCTION reject_agreed_price_change();
  `);

  // A selection can only point at an offer of the same request.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION check_selected_offer_belongs() RETURNS trigger AS $$
    BEGIN
      IF NEW.selected_offer_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM offers o
         WHERE o.id = NEW.selected_offer_id AND o.request_id = NEW.id
      ) THEN
        RAISE EXCEPTION 'the selected offer does not belong to this request';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  pgm.sql(`
    CREATE TRIGGER service_requests_selected_offer_belongs
      BEFORE UPDATE ON service_requests
      FOR EACH ROW EXECUTE FUNCTION check_selected_offer_belongs();
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`DROP TRIGGER IF EXISTS service_requests_selected_offer_belongs ON service_requests;`);
  pgm.sql(`DROP FUNCTION IF EXISTS check_selected_offer_belongs();`);
  pgm.sql(`DROP TRIGGER IF EXISTS service_requests_agreed_price_immutable ON service_requests;`);
  pgm.sql(`DROP FUNCTION IF EXISTS reject_agreed_price_change();`);
  pgm.sql(`DROP INDEX IF EXISTS service_requests_selection_key;`);
  pgm.sql(`
    ALTER TABLE service_requests
      DROP COLUMN max_budget_minor,
      DROP COLUMN selection_key,
      DROP COLUMN selected_at,
      DROP COLUMN agreed_price_source,
      DROP COLUMN agreed_price_minor,
      DROP COLUMN selected_offer_id;
  `);
  pgm.dropTable("offer_proposals");
  pgm.sql(`DROP INDEX IF EXISTS offers_one_open_per_provider;`);
  pgm.sql(`
    CREATE UNIQUE INDEX offers_one_open_per_provider
      ON offers (provider_id) WHERE status = 'OFFERED';
  `);
  pgm.sql(`
    ALTER TABLE offers
      DROP CONSTRAINT offers_price_range,
      DROP CONSTRAINT offers_selected_price_positive,
      DROP CONSTRAINT offers_price_source,
      DROP CONSTRAINT offers_status_check;
    ALTER TABLE offers ADD CONSTRAINT offers_status_check CHECK (
      status IN ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED')
    );
  `);
  pgm.sql(`
    ALTER TABLE offers
      DROP COLUMN selected_at,
      DROP COLUMN price_source,
      DROP COLUMN selected_price_minor,
      DROP COLUMN service_type,
      DROP COLUMN range_max_minor,
      DROP COLUMN range_min_minor,
      DROP COLUMN reference_price_minor;
  `);
  pgm.dropTable("proposal_ranges");
};
