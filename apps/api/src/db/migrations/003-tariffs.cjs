/**
 * Tariffs, with effective dates and a hard cap.
 *
 * The rule (ADR-0010): a computed price is frozen into an immutable snapshot, and a tariff change
 * never alters an existing one. That is enforced here by the exclusion constraint on the effective
 * range — two active versions overlapping in time is a database error, not a validation message — and
 * by the CHECKs that make the cap larger than the floor and every fare non-negative.
 *
 * Money is integer minor units plus an explicit currency, never a float.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.createType("currency_code", ["DZD"]);

  pgm.createTable("tariffs", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    // A stable business key. The exclusion constraint below cannot use `id`, because the PK already
    // guarantees uniqueness on it and an EXCLUDE on a unique column can never match two rows — it
    // would be vacuous (found by code review, fixed in Phase 1).
    tariff_key: { type: "text", notNull: true },
    name: { type: "text", notNull: true },
    version: { type: "integer", notNull: true, unique: true },
    currency: { type: "currency_code", notNull: true, default: "DZD" },
    base_fare_minor: { type: "bigint", notNull: true },
    per_km_minor: { type: "bigint", notNull: true },
    min_fare_minor: { type: "bigint", notNull: true },
    // THE hard cap (ADR-0010). A quote never exceeds it, and hitting it is surfaced, never clamped.
    max_fare_minor: { type: "bigint", notNull: true },
    cancel_fee_minor: { type: "bigint", notNull: true },
    grace_window_seconds: { type: "integer", notNull: true },
    night_surcharge_bp: { type: "integer", notNull: true },
    remote_surcharge_bp: { type: "integer", notNull: true },
    remote_threshold_km: { type: "integer", notNull: true },
    night_window_start_hour: { type: "integer", notNull: true },
    night_window_end_hour: { type: "integer", notNull: true },
    effective_from: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    // null means "still in force".
    effective_to: { type: "timestamptz" },
    created_by: { type: "uuid", references: "users", onDelete: "SET NULL" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  // Fares are non-negative, the cap is above the floor, and the window is an hour of the day.
  pgm.addConstraint("tariffs", "tariffs_amounts_non_negative", {
    check:
      "base_fare_minor >= 0 AND per_km_minor >= 0 AND min_fare_minor >= 0 " +
      "AND max_fare_minor >= 0 AND cancel_fee_minor >= 0",
  });
  pgm.addConstraint("tariffs", "tariffs_cap_above_floor", {
    check: "max_fare_minor >= min_fare_minor",
  });
  pgm.addConstraint("tariffs", "tariffs_surcharges_non_negative", {
    check:
      "night_surcharge_bp >= 0 AND remote_surcharge_bp >= 0 AND night_surcharge_bp <= 20000 " +
      "AND remote_surcharge_bp <= 20000",
  });
  // The shared engine's validateTariff allows graceWindowSeconds >= 0; the column demands > 0. The
  // stricter of the two is the database, and the mismatch is deliberate: a zero-length grace window
  // would charge a customer who cancelled while still reading the price confirmation.
  pgm.addConstraint("tariffs", "tariffs_grace_positive", { check: "grace_window_seconds > 0" });
  pgm.addConstraint("tariffs", "tariffs_night_window_is_hour_of_day", {
    check:
      "night_window_start_hour >= 0 AND night_window_start_hour <= 23 " +
      "AND night_window_end_hour >= 0 AND night_window_end_hour <= 24",
  });
  pgm.addConstraint("tariffs", "tariffs_remote_threshold_non_negative", {
    check: "remote_threshold_km >= 0",
  });
  // Two active versions of the SAME tariff overlapping in time would make "which price applies"
  // ambiguous, which is a dispute engine: a request's snapshot points at a version id, and two rows
  // could share a version or both be in force.
  //
  // The exclusion is on `tariff_key`, not `id`. An EXCLUDE including a column is only meaningful when
  // two rows can share that column's value, and `id` is unique — so excluding on it excluded nothing.
  pgm.addConstraint("tariffs", "tariffs_no_overlapping_versions", {
    exclude:
      "USING gist (tariff_key WITH =, tstzrange(effective_from, COALESCE(effective_to, 'infinity'::timestamptz)) WITH &&)",
  });
  // Without this, a retried `createVersion` (whose SELECT MAX(version)+1 has no guard) can mint two
  // rows with the same version, and byVersion() then returns an arbitrary one.
  pgm.addConstraint("tariffs", "tariffs_version_unique", { unique: ["version"] });

  // The active-tariff lookup reads (effective_from, effective_to); the GiST exclusion already serves
  // the overlap query, this one serves the "which is in force now" scan.
  pgm.createIndex("tariffs", ["effective_from", "effective_to"]);
  pgm.createIndex("tariffs", ["tariff_key"]);

  pgm.createTable("tariff_vehicle_classes", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    tariff_id: { type: "uuid", notNull: true, references: "tariffs", onDelete: "CASCADE" },
    vehicle_class: { type: "text", notNull: true },
    // Basis points, so 10000 = x1.0. An integer, because a float multiplier is a money bug.
    multiplier_bp: { type: "integer", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.addConstraint("tariff_vehicle_classes", "tariff_vehicle_multiplier_positive", {
    check: "multiplier_bp > 0",
  });
  pgm.addConstraint("tariff_vehicle_classes", "tariff_vehicle_class_unique", {
    unique: ["tariff_id", "vehicle_class"],
  });
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.dropTable("tariff_vehicle_classes");
  pgm.dropTable("tariffs");
  pgm.dropType("currency_code");
};
