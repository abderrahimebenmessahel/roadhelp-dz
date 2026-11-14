/**
 * What a customer leaves behind: the rating of a finished job, and the shareable trip link.
 *
 * Both are Phase 3 deliverables the PWA needs, and both are deliberately small:
 *
 *  - `request_ratings` is one row per request, upserted, because a customer correcting their own
 *    rating must not be recorded as a second opinion (the trust-and-safety pipeline reads the last
 *    one; docs/DATA-MODEL.md §7).
 *  - `trip_share_tokens` is a random 16-byte token, expiring in four hours: the shared page shows a
 *    coarse position and the provider's name, never a phone number or an address (docs/API-DESIGN
 *    §5), and a token that outlives the trip would be a permanent leak.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.createTable("request_ratings", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    request_id: {
      type: "uuid",
      notNull: true,
      unique: true,
      references: "service_requests",
      onDelete: "CASCADE",
    },
    customer_id: { type: "uuid", notNull: true, references: "users", onDelete: "CASCADE" },
    stars: { type: "smallint", notNull: true },
    report: { type: "text" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.sql(
    `ALTER TABLE request_ratings ADD CONSTRAINT request_ratings_stars_range
     CHECK (stars BETWEEN 1 AND 5)`,
  );

  pgm.createTable("trip_share_tokens", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    request_id: {
      type: "uuid",
      notNull: true,
      unique: true,
      references: "service_requests",
      onDelete: "CASCADE",
    },
    token: { type: "text", notNull: true, unique: true },
    expires_at: { type: "timestamptz", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
  pgm.createIndex("trip_share_tokens", ["expires_at"]);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.dropTable("trip_share_tokens");
  pgm.dropTable("request_ratings");
};
