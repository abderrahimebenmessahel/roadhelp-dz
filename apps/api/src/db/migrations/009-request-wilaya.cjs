/**
 * The wilaya a request belongs to, as a label for reporting.
 *
 * Why a column at all: the demand heatmap (Phase 5), the retention policy's reporting, and the
 * partner-facing statistics all group by wilaya, and computing that per request from the wilaya
 * centres in `packages/shared` means duplicating a nearest-centre match in every consumer.
 *
 * Why NULL is allowed: a pin outside Algeria is refused by the boundary schema, but a pin on a
 * wilaya border is a legitimate edge case, and a NULL label is honest where a guess is not.
 *
 * This is a LABEL, never a dispatch input: the candidate search uses the pickup geography, and
 * nothing in `@roadhelp/dispatch` reads this column (docs/ARCHITECTURE.md §4).
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  // Plain SQL rather than `pgm.addColumn`: the migration builder's own helper does not express a
  // nullable text column with a comment, and ALTER TABLE is what it would emit anyway.
  pgm.sql(`ALTER TABLE service_requests ADD COLUMN wilaya text`);
  pgm.sql(
    `COMMENT ON COLUMN service_requests.wilaya IS
     'Wilaya code (packages/shared ALGERIA_WILAYAS) for reporting only; dispatch never reads it'`,
  );
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`ALTER TABLE service_requests DROP COLUMN wilaya`);
};
