/**
 * Extensions RoadHelp DZ depends on.
 *
 * `postgis` is required, not optional: the dispatch query is a nearest-neighbour search over
 * candidate providers (docs/ARCHITECTURE.md §Dispatch), and haversine on stored lat/lng cannot use an
 * index.
 *
 * The other two support specific schema decisions recorded in docs/DATA-MODEL.md:
 *  - `pgcrypto` was needed on older PostgreSQL for gen_random_uuid(), but PostgreSQL 16 has it in
 *    core. It is installed anyway because the UUID v7-shaped ordering the seed data relies on comes
 *    from the application, not the database, and a deployment on an older server must still work.
 *  - `btree_gist` makes a multi-column EXCLUDE constraint possible, which the one-accepted-offer
 *    invariant (ADR-0015) is expressed with.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.createExtension("postgis", { ifNotExists: true });
  pgm.createExtension("btree_gist", { ifNotExists: true });
  pgm.createExtension("pgcrypto", { ifNotExists: true });
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.dropExtension("pgcrypto");
  pgm.dropExtension("btree_gist");
  pgm.dropExtension("postgis");
};
