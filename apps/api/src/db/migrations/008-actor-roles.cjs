/**
 * The request timeline's actor is an ACTOR, not a user role.
 *
 * The defect this closes was found by review: `request_status_history.actor_role` was the
 * `user_role` enum, but the shared state machine has a fourth actor — `SYSTEM` — used by every
 * transition the platform makes on its own (an offer round, an offer timer, the retention job). The
 * worker's dispatch round therefore failed with `invalid input value for enum user_role: "SYSTEM"`
 * and surfaced as a 500 on a transition that is entirely routine.
 *
 * A system actor is genuinely not a user, so the honest fix is not to pick a plausible user role and
 * lie in the timeline: the column becomes text with a CHECK naming exactly the four actors of
 * `packages/shared/src/request-state-machine.ts`. A user-only role (PARTNER, SUPER_ADMIN) is not an
 * actor kind, so the CHECK is narrower than the old enum — which is the point.
 *
 * The down migration restores the enum. A `SYSTEM` row has no user_role to map to, so it becomes
 * NULL rather than being deleted: the timeline is append-only for a reason, and losing the fact that
 * a transition happened is worse than losing the label of who made it.
 */

/** The actors of packages/shared ACTORS, in the order they are documented there. */
const ACTORS = ["CUSTOMER", "PROVIDER", "SYSTEM", "ADMIN"];

exports.up = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(
    `ALTER TABLE request_status_history
       ALTER COLUMN actor_role TYPE text
       USING actor_role::text`,
  );
  pgm.sql(
    `ALTER TABLE request_status_history
       ADD CONSTRAINT request_status_history_actor_role_is_an_actor
       CHECK (actor_role IS NULL OR actor_role IN (${ACTORS.map((role) => `'${role}'`).join(", ")}))`,
  );
  pgm.sql(
    `COMMENT ON COLUMN request_status_history.actor_role IS
     'One of the four actors of packages/shared ACTORS; a SYSTEM transition has no user behind it'`,
  );
};

exports.down = (/** @type {MigrationBuilder} */ pgm) => {
  pgm.sql(
    `ALTER TABLE request_status_history
       DROP CONSTRAINT request_status_history_actor_role_is_an_actor`,
  );
  // A SYSTEM row cannot be represented as a user_role, so it loses its label instead of its existence.
  pgm.sql(
    `ALTER TABLE request_status_history
       ALTER COLUMN actor_role TYPE user_role
       USING (CASE WHEN actor_role = 'SYSTEM' THEN NULL ELSE actor_role::user_role END)`,
  );
};
