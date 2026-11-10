/**
 * The audit log.
 *
 * One table, owned by this migration only, so that no other migration needs to create it and no
 * module can decide "this change is too small to audit".
 *
 * Two rules the schema encodes (docs/DATA-MODEL.md §10, docs/SECURITY.md §5):
 *
 *  1. **Append-only.** The trigger refuses UPDATE and DELETE, so a tampered audit trail is a database
 *     error rather than something an application bug could produce.
 *  2. **Never pruned by retention** (docs/DATA-MODEL.md §11). This is the one table the retention
 *     purge job must not touch, because it is the evidence for a dispute, a ban, or a Law 18-07
 *     request — so the retention job has no path to it and CI asserts that.
 *
 * `before` and `after` are jsonb rather than typed columns because the audited entities are many and
 * changing; a typed audit table would need a migration per audited entity, which is how audit trails
 * silently stop covering new features.
 */

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.createTable("audit_log", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    // null for a system action (a cron job, a purge run) rather than a person.
    actor_id: { type: "uuid", references: "users", onDelete: "SET NULL" },
    actor_role: { type: "user_role" },
    action: { type: "text", notNull: true },
    entity_type: { type: "text", notNull: true },
    entity_id: { type: "text", notNull: true },
    before: { type: "jsonb" },
    after: { type: "jsonb" },
    ip: { type: "inet" },
    user_agent: { type: "text" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  // No `updated_at`: the table is append-only by construction, and a column that cannot be used is a
  // column someone eventually writes to.
  pgm.createIndex("audit_log", ["entity_type", "entity_id", "created_at"]);
  pgm.createIndex("audit_log", ["actor_id", "created_at"]);
  pgm.createIndex("audit_log", ["created_at"]);

  pgm.sql(`
    CREATE OR REPLACE FUNCTION reject_audit_mutation() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'audit_log is append-only and is never pruned (docs/DATA-MODEL.md §10-11)';
    END;
    $$ LANGUAGE plpgsql;
  `);
  // FOR EACH ROW, because the message names the offending statement. TRUNCATE does not fire a row
  // trigger, so the statement-level guard closes that path too: an append-only table that a
  // `TRUNCATE ... CASCADE` can silently empty is not append-only.
  pgm.sql(`
    CREATE TRIGGER audit_log_append_only
      BEFORE UPDATE OR DELETE ON audit_log
      FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
  `);
  pgm.sql(`
    CREATE TRIGGER audit_log_no_truncate
      BEFORE TRUNCATE ON audit_log
      FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(`DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit_log;`);
  pgm.sql(`DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log;`);
  pgm.sql(`DROP FUNCTION IF EXISTS reject_audit_mutation();`);
  pgm.dropTable("audit_log");
};
