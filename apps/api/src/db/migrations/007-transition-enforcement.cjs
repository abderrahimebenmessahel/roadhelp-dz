/**
 * Legal transitions, enforced by the database.
 *
 * The gap this closes was found by a test, not by reading (`docs/PHASE-REPORTS/phase-1.md`): the
 * `status` column was an enum with no constraint, so `UPDATE service_requests SET status = 'DONE'`
 * succeeded on a `CANCELLED` request. The shared state machine in `@roadhelp/shared` blocked that
 * pair in TypeScript — but a future developer writing a migration, a data fix, or a backfill, would
 * not go through it. A guarantee that only holds when the code path is respected is not a guarantee.
 *
 * So the legal pairs live in a table, and a BEFORE UPDATE trigger rejects any transition that is not
 * in it. The table mirrors `REQUEST_STATUSES` / `TRANSITIONS` in `packages/shared` exactly, and the
 * integration test asserts the two agree — so the SQL and the TypeScript cannot drift.
 *
 * The `allowed` set is data, so a new legal transition is a row and not a code change; and the trigger
 * is the thing that makes the state machine real rather than advisory.
 */

/** The legal pairs, mirroring packages/shared/src/request-state-machine.ts. */
const TRANSITIONS = [
  ["DRAFT", "PENDING_PRICING"],
  ["DRAFT", "CANCELLED"],
  ["PENDING_PRICING", "AWAITING_CONFIRMATION"],
  ["PENDING_PRICING", "CANCELLED"],
  ["AWAITING_CONFIRMATION", "SEARCHING"],
  ["AWAITING_CONFIRMATION", "PENDING_PRICING"],
  ["AWAITING_CONFIRMATION", "CANCELLED"],
  ["SEARCHING", "OFFERED"],
  ["SEARCHING", "CANCELLED"],
  ["OFFERED", "SEARCHING"],
  ["OFFERED", "ACCEPTED"],
  ["OFFERED", "CANCELLED"],
  ["ACCEPTED", "EN_ROUTE"],
  ["ACCEPTED", "SEARCHING"],
  ["ACCEPTED", "CANCELLED"],
  ["EN_ROUTE", "ARRIVED"],
  ["EN_ROUTE", "SEARCHING"],
  ["EN_ROUTE", "CANCELLED"],
  ["ARRIVED", "LOADING"],
  ["ARRIVED", "IN_PROGRESS"],
  ["ARRIVED", "SEARCHING"],
  ["ARRIVED", "CANCELLED"],
  ["LOADING", "DONE"],
  ["LOADING", "SEARCHING"],
  ["LOADING", "CANCELLED"],
  ["IN_PROGRESS", "DONE"],
  ["IN_PROGRESS", "SEARCHING"],
  ["IN_PROGRESS", "CANCELLED"],
  ["DONE", "DISPUTED"],
  ["DISPUTED", "RESOLVED"],
];

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.createTable(
    "request_transitions",
    {
      from_status: {
        type: "request_status",
        primaryKey: true,
      },
      to_status: {
        type: "request_status",
        primaryKey: true,
      },
    },
    { ifNotExists: true },
  );
  pgm.sql("COMMENT ON TABLE request_transitions IS 'Legal transitions; mirrors @roadhelp/shared'");

  // A primary key cannot be conditional, so a terminal state's self-pair is not inserted: the
  // terminal states are CANCELLED and RESOLVED, and neither accepts anything (not even itself).
  for (const [from, to] of TRANSITIONS) {
    pgm.sql(
      `INSERT INTO request_transitions (from_status, to_status) VALUES ('${from}', '${to}')
       ON CONFLICT DO NOTHING`,
    );
  }

  pgm.sql(`
    CREATE OR REPLACE FUNCTION enforce_legal_request_transition() RETURNS trigger AS $$
    DECLARE
      transition_legal boolean;
    BEGIN
      -- INSERT is NOT a free pass. A row created directly as ACCEPTED or DONE would bypass the state
      -- machine entirely, which is the exact hole this trigger exists to close (found by review):
      -- "INSERT is always allowed" made the guarantee hold only for callers who politely used UPDATE.
      -- A request now starts where the column default puts it.
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'DRAFT' THEN
          RAISE EXCEPTION 'a request must be created as DRAFT, received %', NEW.status;
        END IF;
        RETURN NEW;
      END IF;

      -- An UPDATE that does not move the status is a no-op, not a transition.
      IF NEW.status = OLD.status THEN
        RETURN NEW;
      END IF;

      SELECT EXISTS (
        SELECT 1 FROM request_transitions r
        WHERE r.from_status = OLD.status AND r.to_status = NEW.status
      )
      INTO transition_legal;

      IF NOT transition_legal THEN
        RAISE EXCEPTION 'illegal request transition % -> % (docs/ARCHITECTURE.md §4, ADR-0015)',
          OLD.status, NEW.status;
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  pgm.sql(`
    CREATE TRIGGER request_transition_is_legal
      BEFORE INSERT OR UPDATE ON service_requests
      FOR EACH ROW EXECUTE FUNCTION enforce_legal_request_transition();
  `);
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql("DROP TRIGGER IF EXISTS request_transition_is_legal ON service_requests;");
  pgm.sql("DROP FUNCTION IF EXISTS enforce_legal_request_transition();");
  pgm.dropTable("request_transitions");
};
