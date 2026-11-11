# ADR-0015: Dispatch concurrency is enforced in the database, not only in code

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Two providers can press "accept" on the same job at the same moment, from different API instances.
If acceptance is checked in application code only (`if (offer.status === 'OFFERED')`), a race
window exists between the read and the write, and the job is double-booked. Double-booking a tow
truck is the worst failure this product can have.

## Decision

1. Acceptance is a **single conditional update**:
   `UPDATE offers SET status='ACCEPTED' WHERE id=$1 AND status='OFFERED'`, and the affected-row
   count decides the winner (0 rows ⇒ the caller loses and receives `409`).
2. The request status transition happens in the **same transaction** that accepted the offer, and is
   re-checked (`SELECT ... FOR UPDATE` on the request row) to deny acceptance when the request has
   already left `SEARCHING`.
3. A **database constraint** is the final backstop: at most one `ACCEPTED` offer per request
   (partial unique index on `request_id WHERE status='ACCEPTED'`), and at most one active offer per
   provider (`partial unique index on provider_id WHERE status IN ('OFFERED')`).
4. An idempotency key is stored on request creation so a customer double-tap or a replayed offline
   queue entry cannot create two requests.

## Consequences

- The interesting tests are integration tests against a real Postgres, not unit tests with a mock —
  a mock cannot reproduce the race. `apps/api/test/dispatch.integration.spec.ts` spawns concurrent
  acceptances and asserts exactly one winner.
- Every job-state transition is a single SQL statement with a guarded `WHERE`, so the state machine
  cannot be violated by concurrent actors.
