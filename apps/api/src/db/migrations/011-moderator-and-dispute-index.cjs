/**
 * The MODERATOR role, and the index the dispute queue reads.
 *
 * WHY A NEW ROLE rather than making every administrator do everything: the roadmap's Phase 5 asks for
 * RBAC for admin vs moderator, and an operator who can resolve a dispute or moderate a directory
 * entry is not automatically someone who may verify a provider or change the price of a tow. The
 * matrix lives in docs/SECURITY.md §3 and is enforced in the services, not in the UI.
 *
 * The role is added to the EXISTING enum. A new enum would discard every foreign key and require a
 * rewrite of `users.role`; PostgreSQL's `ADD VALUE` is the boring migration, and it is the one the
 * phase uses.
 *
 * `request_ratings.report` is where a customer's complaint lands (migration 010). The dispute queue
 * reads rows with a report, newest first, so the partial index keeps it cheap without indexing the
 * 99% of ratings that carry no report.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  // IF NOT EXISTS: a re-run after a partial failure is a no-op rather than "type value already
  // exists", which reads like a migration conflict and is not one.
  pgm.sql(`ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'MODERATOR'`);
  pgm.sql(`
    CREATE INDEX IF NOT EXISTS request_ratings_reported
      ON request_ratings (created_at DESC)
      WHERE report IS NOT NULL;
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`DROP INDEX IF EXISTS request_ratings_reported`);
  // An enum value cannot be dropped in PostgreSQL without rewriting the type (and every column that
  // uses it). The down migration removes what it can; leaving an unused value is harmless, and
  // pretending to remove it would be a down migration that does not restore the previous schema.
};
