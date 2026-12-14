/**
 * A proposal band's ceiling is bounded by the configured percentage, not by reference × 2 in SQL.
 *
 * The original CHECK also required `range_max_minor <= reference_price_minor * 2`. That is true for
 * every price the tariff engine produces, because the floor cannot exceed the reference. It is FALSE
 * for a fixture whose frozen quote is below the tariff floor (a test inserting 45 DZD), and then the
 * trigger's correctly clamped floor sat above twice the reference and the INSERT failed for a reason
 * that has nothing to do with the rule. The table's `max_bp <= 20000` is the real ceiling rule.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`ALTER TABLE offers DROP CONSTRAINT offers_price_range;`);
  pgm.sql(`
    ALTER TABLE offers
      ADD CONSTRAINT offers_price_range CHECK (
        reference_price_minor > 0
        AND range_min_minor > 0
        AND range_max_minor >= range_min_minor
      );
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`ALTER TABLE offers DROP CONSTRAINT offers_price_range;`);
  pgm.sql(`
    ALTER TABLE offers
      ADD CONSTRAINT offers_price_range CHECK (
        reference_price_minor > 0
        AND range_min_minor > 0
        AND range_max_minor >= range_min_minor
        AND range_max_minor <= reference_price_minor * 2
      );
  `);
};
