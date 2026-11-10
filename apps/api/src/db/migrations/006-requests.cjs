/**
 * Requests: the request record, its status history, and the offers that dispatch made.
 *
 * The invariants this migration enforces (ADR-0015, docs/ARCHITECTURE.md §4):
 *
 *  1. **A request has at most one ACCEPTED offer.** A partial unique index makes double acceptance a
 *     database error rather than an application race (docs/DATA-MODEL.md §7).
 *  2. **A provider holds at most one OFFERED offer at a time.** Same mechanism, same reason.
 *  3. **Status history is append-only.** The timeline the customer sees and the evidence a dispute
 *     needs must not be editable, so there is no UPDATE path and no updated_at column.
 *  4. **The price snapshot is immutable.** A tariff change after the fact never rewrites a quote
 *     (ADR-0010), so `price_snapshot` is a jsonb column with no trigger and no update path.
 *
 * The seed tariff is deliberately a row, not a constant: Phase 1's TariffStore reads it, and the
 * seed below is what the quote endpoint served before this migration.
 *
 * ORDERING: `offers` references `providers`, which migration 004 creates. The guard below states
 * that explicitly, because a bare "relation \`providers\` does not exist\`" from a filename-ordered
 * runner is the kind of error that costs an afternoon.
 */

/**
 * Refuse to run unless migration 004's `providers` table exists.
 *
 * A plain `references "providers"` in the CREATE TABLE below would fail with a cryptic error if the
 * application runs the migrations out of order; naming the missing dependency makes it obvious.
 */
function assertProvidersExists(/** @type {MigrationBuilder} */ pgm) {
  pgm.sql(`
    DO $$
    BEGIN
      IF to_regclass('providers') IS NULL THEN
        RAISE EXCEPTION 'migration 006 needs the providers table from migration 004; run the migrations in order';
      END IF;
    END $$;
  `);
}

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  assertProvidersExists(pgm);
  pgm.createType("request_status", [
    "DRAFT",
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
    "ARRIVED",
    "LOADING",
    "IN_PROGRESS",
    "DONE",
    "CANCELLED",
    "DISPUTED",
    "RESOLVED",
  ]);
  pgm.createType("problem_type", [
    "FLAT_TYRE",
    "BATTERY_DEAD",
    "OUT_OF_FUEL",
    "ACCIDENT",
    "ENGINE",
    "LOCKED_OUT",
    "UNKNOWN",
    "OTHER",
  ]);
  pgm.createType("vehicle_class", [
    "MOTORBIKE",
    "CITADINE",
    "BERLINE",
    "SUV_4X4",
    "UTILITAIRE",
    "POIDS_LOURD",
  ]);
  pgm.createType("destination_type", ["CUSTOM_PIN", "FUEL_STATION", "DIRECTORY_ENTRY", "NONE"]);
  pgm.createType("cancelled_by", ["CUSTOMER", "PROVIDER", "SYSTEM", "ADMIN"]);

  pgm.createTable("service_requests", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    // The idempotency key the client minted on its device, persisted in the offline queue.
    request_key: { type: "text", notNull: true, unique: true },
    customer_id: { type: "uuid", notNull: true, references: "users", onDelete: "RESTRICT" },
    problem_type: { type: "problem_type", notNull: true },
    vehicle_class: { type: "vehicle_class", notNull: true },
    pickup: { type: "geography(Point,4326)", notNull: true },
    // The driver placed the pin rather than GPS: the server must not silently re-derive it.
    pickup_manual: { type: "boolean", notNull: true, default: false },
    destination: { type: "geography(Point,4326)" },
    destination_type: { type: "destination_type", notNull: true, default: "NONE" },
    distance_m: { type: "integer" },
    duration_s: { type: "integer" },
    status: { type: "request_status", notNull: true, default: "DRAFT" },
    // Immutable jsonb: the frozen quote (ADR-0010). There is no update path for this column.
    price_snapshot: { type: "jsonb", notNull: true },
    tariff_version_id: { type: "uuid", notNull: true, references: "tariffs", onDelete: "RESTRICT" },
    dispatch_attempts: { type: "integer", notNull: true, default: 0 },
    offered_providers: { type: "uuid[]", notNull: true, default: pgm.func("'{}'") },
    cancel_reason: { type: "text" },
    cancelled_by: { type: "cancelled_by" },
    // Optimistic-concurrency backstop; the state machine's guarded UPDATE is the primary control.
    version: { type: "integer", notNull: true, default: 1 },
    confirmed_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  // GiST, not btree: `pickup` is a geography column and Phase 2's candidate query is ST_DWithin/KNN,
  // which a btree index cannot serve at all. A btree here would look indexed while being useless.
  pgm.sql(`CREATE INDEX service_requests_pickup_gist ON service_requests USING GIST (pickup);`);
  pgm.createIndex("service_requests", ["status", "created_at"]);
  pgm.createIndex("service_requests", ["customer_id", "created_at"], {
    where: "status NOT IN ('DONE','CANCELLED','RESOLVED')",
  });

  pgm.createTable("request_status_history", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    request_id: {
      type: "uuid",
      notNull: true,
      references: "service_requests",
      onDelete: "CASCADE",
    },
    from_status: { type: "request_status" },
    to_status: { type: "request_status", notNull: true },
    actor_id: { type: "uuid", references: "users", onDelete: "SET NULL" },
    actor_role: { type: "user_role" },
    reason: { type: "text" },
    // Append-only by construction: no updated_at, and the trigger below refuses UPDATE and DELETE.
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("request_status_history", ["request_id", "created_at"]);

  // Append-only enforcement in the database, so no application bug can rewrite a timeline.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION reject_history_mutation() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'request_status_history is append-only (docs/DATA-MODEL.md §7)';
    END;
    $$ LANGUAGE plpgsql;
  `);
  pgm.sql(`
    CREATE TRIGGER request_status_history_no_update
      BEFORE UPDATE OR DELETE ON request_status_history
      FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
  `);
  // A row trigger does not fire for TRUNCATE, and `TRUNCATE service_requests CASCADE` would empty
  // the timeline of every request at once.
  pgm.sql(`
    CREATE TRIGGER request_status_history_no_truncate
      BEFORE TRUNCATE ON request_status_history
      FOR EACH STATEMENT EXECUTE FUNCTION reject_history_mutation();
  `);

  pgm.createTable("offers", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    request_id: {
      type: "uuid",
      notNull: true,
      references: "service_requests",
      onDelete: "CASCADE",
    },
    provider_id: { type: "uuid", notNull: true, references: "providers", onDelete: "CASCADE" },
    rank: { type: "integer", notNull: true },
    status: {
      type: "text",
      notNull: true,
      check: "status IN ('OFFERED','ACCEPTED','DECLINED','EXPIRED','CANCELLED')",
    },
    expires_at: { type: "timestamptz", notNull: true },
    distance_m: { type: "integer" },
    eta_s: { type: "integer" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    responded_at: { type: "timestamptz" },
  });

  // ADR-0015: the two partial unique indexes that make concurrency safe.
  pgm.sql(`
    CREATE UNIQUE INDEX offers_one_accepted_per_request
      ON offers (request_id) WHERE status = 'ACCEPTED';
  `);
  pgm.sql(`
    CREATE UNIQUE INDEX offers_one_open_per_provider
      ON offers (provider_id) WHERE status = 'OFFERED';
  `);
  pgm.sql(`CREATE INDEX offers_request_status ON offers (request_id, status);`);
  pgm.addConstraint("offers", "offers_expiry_after_creation", {
    check: "expires_at > created_at",
  });

  // The seed tariff: exactly what the Phase 0 quote endpoint served from env, now a row so a dispute
  // can be replayed from the snapshot's tariff_version_id.
  pgm.sql(`
    INSERT INTO tariffs (
      id, tariff_key, name, version, currency, base_fare_minor, per_km_minor, min_fare_minor, max_fare_minor,
      cancel_fee_minor, grace_window_seconds, night_surcharge_bp, remote_surcharge_bp,
      remote_threshold_km, night_window_start_hour, night_window_end_hour
    ) VALUES (
      '00000000-0000-4000-8000-000000000001'::uuid, 'base',
      'Tarif de base 2026', 1, 'DZD',
      120000, 450, 80000, 800000,
      30000, 120, 2000, 1500,
      40, 22, 6
    )
    ON CONFLICT (id) DO NOTHING;
  `);

  for (const [vehicleClass, multiplierBp] of [
    ["MOTORBIKE", 10000],
    ["CITADINE", 10000],
    ["BERLINE", 11500],
    ["SUV_4X4", 12500],
    ["UTILITAIRE", 13500],
    ["POIDS_LOURD", 18000],
  ]) {
    pgm.sql(`
      INSERT INTO tariff_vehicle_classes (tariff_id, vehicle_class, multiplier_bp)
      VALUES ('00000000-0000-4000-8000-000000000001'::uuid, '${vehicleClass}', ${multiplierBp})
      ON CONFLICT (tariff_id, vehicle_class) DO NOTHING;
    `);
  }
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`DROP INDEX IF EXISTS offers_one_open_per_provider;`);
  pgm.sql(`DROP INDEX IF EXISTS offers_one_accepted_per_request;`);
  pgm.dropTable("offers");
  pgm.dropTable("request_status_history");
  pgm.dropTable("service_requests");
  pgm.sql(`DROP FUNCTION IF EXISTS reject_history_mutation();`);
  pgm.sql(`DELETE FROM tariffs WHERE id = '00000000-0000-4000-8000-000000000001';`);

  pgm.dropType("cancelled_by");
  pgm.dropType("destination_type");
  pgm.dropType("vehicle_class");
  pgm.dropType("problem_type");
  pgm.dropType("request_status");
};
