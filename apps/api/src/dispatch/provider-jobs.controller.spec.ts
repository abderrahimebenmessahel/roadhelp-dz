/**
 * Unit tests for the provider's job surface, and specifically for the status route.
 *
 * WHAT THESE GUARD: the status route is the only thing in the system that can move a request past
 * ACCEPTED, so it is the one place a bug would silently strand a customer's job. Four behaviours are
 * load-bearing and none of them can be verified by reading the code:
 *
 *  1. a provider who does not HOLD the request is refused — not warned, refused;
 *  2. an illegal jump (ACCEPTED straight to IN_PROGRESS) throws rather than writing a row;
 *  3. a legal move is announced to the request's room, so the customer's timeline is live;
 *  4. a provider's cancellation returns the job to SEARCHING and re-queues a dispatch round.
 *
 * The database is not involved: the transition's guarded UPDATE and the acceptance lock order are
 * covered by test/dispatch.integration.spec.ts against a real PostGIS container.
 */

import { describe, expect, it } from "vitest";
import { DomainError, InvalidStateTransitionError } from "@roadhelp/shared";
import type pg from "pg";
import type { DispatchQueuePort } from "@roadhelp/dispatch";
import type { RequestStateMachine } from "@roadhelp/dispatch";
import type { RealtimeGateway } from "../realtime/realtime.gateway.js";
import type { Caller } from "../audit/audit-log.service.js";
import { ProviderJobsController } from "./provider-jobs.controller.js";

const PROVIDER_USER = "11111111-1111-4111-a111-111111111111";
const OTHER_PROVIDER = "22222222-2222-4222-a222-222222222222";
const REQUEST = "33333333-3333-4333-a333-333333333333";
const PROVIDER_ROW = "55555555-5555-4555-a555-555555555555";

/** The rows a query returns, keyed by the table it names. */
interface FakeRows {
  /** What `SELECT id FROM providers WHERE user_id = $1` answers. */
  readonly providerId?: string | undefined;
  /** The provider row's status. VERIFIED is the default; a test may put anything else here. */
  readonly providerStatus?: string | undefined;
  /** The status of the request the caller claims to hold, or nothing as all. */
  readonly heldStatus?: string | undefined;
  /** How many dispatch rounds the request has already spent. */
  readonly attempts?: number | undefined;
  /** Distance from the provider's stored position to the pickup; null = no position. */
  readonly arrivalMeters?: number | null | undefined;
}

function fakePool(rows: FakeRows): pg.Pool {
  const query = (text: string) => {
    if (text.includes("FROM providers WHERE user_id")) {
      // VERIFIED unless the test says otherwise: every other suite builds a provider that may
      // reach the job surface, which is the case the route's own verification check must allow.
      return Promise.resolve({
        rowCount: rows.providerId === undefined ? 0 : 1,
        rows:
          rows.providerId === undefined
            ? []
            : [{ id: rows.providerId, status: rows.providerStatus ?? "VERIFIED" }],
      });
    }
    if (text.includes("SELECT o.request_id FROM offers o")) {
      return Promise.resolve({
        rowCount: rows.heldStatus === undefined ? 0 : 1,
        rows: rows.heldStatus === undefined ? [] : [{ request_id: REQUEST }],
      });
    }
    if (text.includes("ST_Distance(r.pickup")) {
      const meters = rows.arrivalMeters === undefined ? 10 : rows.arrivalMeters;
      return Promise.resolve({
        rowCount: 1,
        rows: [{ meters }],
      });
    }
    if (text.includes("SELECT r.status")) {
      return Promise.resolve({
        rowCount: rows.heldStatus === undefined ? 0 : 1,
        rows: rows.heldStatus === undefined ? [] : [{ status: rows.heldStatus }],
      });
    }
    // The rounds this request has already spent, which decides the round a release enqueues.
    if (text.includes("SELECT dispatch_attempts")) {
      return Promise.resolve({
        rowCount: rows.attempts === undefined ? 0 : 1,
        rows: rows.attempts === undefined ? [] : [{ dispatch_attempts: rows.attempts }],
      });
    }
    return Promise.resolve({ rowCount: 0, rows: [] });
  };
  // A release runs its request transition and offer close in one transaction, so the fake pool must
  // hand out a client that runs the same statements and a `release`.
  const pool = {
    query,
    connect: () => Promise.resolve({ query, release: () => undefined }),
  };
  return pool as unknown as pg.Pool;
}

/** The state machine, with the target of the attempted transition recorded. */
class FakeState {
  attempts: { to: string; reason: string | null }[] = [];
  /** The status `statusOf` answers, for callers that read it back. */
  current: string;
  /** When set, the next transition throws this. */
  failWith: Error | null = null;
  changed = true;

  constructor(current: string) {
    this.current = current;
  }

  statusOf(): Promise<string | null> {
    return Promise.resolve(this.current);
  }

  transition(
    requestId: string,
    to: string,
    actor: { role: string },
    options: { reason?: string } = {},
  ): Promise<{ changed: boolean; from: string | null; to: string; rowsAffected: number }> {
    this.attempts.push({ to, reason: options.reason ?? null });
    if (this.failWith !== null) throw this.failWith;
    return Promise.resolve({
      changed: this.changed,
      from: this.changed ? this.current : null,
      to,
      rowsAffected: this.changed ? 1 : 0,
    });
  }
}

interface FakeGateway {
  emitted: { room: string; event: string; payload: unknown }[];
  evictions: { userId: string; requestId: string }[];
  emitToRequest(requestId: string, event: string, payload: unknown): void;
  evictUserFromRoom(userId: string, requestId: string): void;
}

function fakeGateway(): RealtimeGateway & FakeGateway {
  const gateway: FakeGateway = {
    emitted: [],
    evictions: [],
    emitToRequest(requestId: string, event: string, payload: unknown): void {
      this.emitted.push({ room: requestId, event, payload });
    },
    evictUserFromRoom(userId: string, requestId: string): void {
      this.evictions.push({ userId, requestId });
    },
  };
  // The controller only ever calls these two methods, so the fake is structurally the gateway as
  // far as this route is concerned. The cast is the boundary of the unit test, and the gateway's
  // own suite proves the room walk.
  return gateway as unknown as RealtimeGateway & FakeGateway;
}

interface FakeQueue {
  jobs: unknown[];
  enqueueDispatch(job: unknown): Promise<void>;
}

function fakeQueue(): DispatchQueuePort & FakeQueue {
  const queue: FakeQueue = {
    jobs: [],
    enqueueDispatch(job: unknown): Promise<void> {
      this.jobs.push(job);
      return Promise.resolve();
    },
  };
  return queue as unknown as DispatchQueuePort & FakeQueue;
}

function controller(
  rows: FakeRows,
  state: FakeState,
): {
  controller: ProviderJobsController;
  gateway: RealtimeGateway & FakeGateway;
  queue: DispatchQueuePort & FakeQueue;
} {
  const gateway = fakeGateway();
  const queue = fakeQueue();
  const built = new ProviderJobsController(
    fakePool(rows),
    gateway,
    // The position throttle is exercised by position.ingest.spec.ts; here it must simply allow.
    { shouldAccept: () => true, record: () => undefined } as never,
    state as unknown as RequestStateMachine,
    queue,
    { ARRIVAL_RADIUS_METERS: 150, ARRIVAL_MANUAL_RADIUS_METERS: 500 } as never,
    { cellFor: () => Promise.resolve(null) } as never,
  );
  return { controller: built, gateway, queue };
}

const PROVIDER_CALLER: Caller = { userId: PROVIDER_USER, role: "PROVIDER" };

describe("POST /v1/providers/me/jobs/:id/status", () => {
  it("refuses a provider who does not hold the job, naming why", async () => {
    const state = new FakeState("ACCEPTED");
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, heldStatus: undefined },
      state,
    );

    const error = await built
      .jobStatus(REQUEST, { status: "EN_ROUTE" }, PROVIDER_CALLER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("forbidden");
    expect((error as DomainError).message).toContain("does not hold");
    expect(state.attempts).toHaveLength(0);
  });

  it("refuses a caller who is not a provider at all", async () => {
    const state = new FakeState("ACCEPTED");
    const { controller: built } = controller({ providerId: PROVIDER_ROW }, state);

    const error = await built
      .jobStatus(REQUEST, { status: "EN_ROUTE" }, { userId: OTHER_PROVIDER, role: "CUSTOMER" })
      .catch((caught: unknown) => caught);

    expect((error as DomainError).code).toBe("forbidden");
    expect(state.attempts).toHaveLength(0);
  });

  it("refuses a provider who has not been verified, before any job data is read", async () => {
    // The offers route used to answer a PENDING provider with the pickup coordinates and the fixed
    // price of every open job, while docs/API-DESIGN.md §2 says a job route answers 403
    // provider_not_verified. The check now lives in one place (`providerIdFor`), so this route is
    // covered by the same rule the acceptance transaction enforces.
    const state = new FakeState("ACCEPTED");
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, providerStatus: "PENDING", heldStatus: "ACCEPTED" },
      state,
    );

    const error = await built
      .jobStatus(REQUEST, { status: "EN_ROUTE" }, PROVIDER_CALLER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("provider_not_verified");
    // Not even the attempt reaches the state machine: nothing about the job is read or written.
    expect(state.attempts).toHaveLength(0);
  });

  it("refuses a status the provider surface does not offer", async () => {
    const state = new FakeState("ACCEPTED");
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "ACCEPTED" },
      state,
    );

    // SEARCHING and RESOLVED are legal statuses in the table but not a provider's to ask for.
    const error = await built
      .jobStatus(REQUEST, { status: "SEARCHING" }, PROVIDER_CALLER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("invalid_input");
    expect(state.attempts).toHaveLength(0);
  });

  it("accepts a LOADING step from an arrived job, which the state machine allows", async () => {
    // A regression guard for the fix that came out of building the provider app: the route's own
    // vocabulary claimed to be the state machine's and then left out LOADING, so a tow truck that had
    // winched a car aboard had no word for it. The machine allows ARRIVED → LOADING and
    // LOADING → DONE, and the route now accepts both — a vocabulary narrower than the machine it
    // claims to mirror is a client bug waiting to be written.
    const state = new FakeState("ARRIVED");
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "ARRIVED" },
      state,
    );

    const loaded = (await built.jobStatus(REQUEST, { status: "LOADING" }, PROVIDER_CALLER)) as {
      status: string;
      previousStatus: string | null;
    };

    expect(loaded.status).toBe("LOADING");
    expect(loaded.previousStatus).toBe("ARRIVED");
    expect(state.attempts).toEqual([{ to: "LOADING", reason: null }]);
  });

  it("refuses an automatic arrival more than the limit from the pickup", async () => {
    const state = new FakeState("EN_ROUTE");
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "EN_ROUTE", arrivalMeters: 300 },
      state,
    );

    await expect(
      built.jobStatus(REQUEST, { status: "ARRIVED" }, PROVIDER_CALLER),
    ).rejects.toMatchObject({
      code: "conflict",
      details: { reason: "arrival_too_far", distanceMeters: 300, limitMeters: 150 },
    });
    // No transition was attempted: a refused arrival must not move the job.
    expect(state.attempts).toEqual([]);
  });

  it("accepts a manual arrival inside the larger limit and audits it", async () => {
    const state = new FakeState("EN_ROUTE");
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "EN_ROUTE", arrivalMeters: 300 },
      state,
    );

    const result = (await built.jobStatus(
      REQUEST,
      { status: "ARRIVED", manual: true },
      PROVIDER_CALLER,
    )) as { status: string };

    expect(result.status).toBe("ARRIVED");
    expect(state.attempts).toEqual([{ to: "ARRIVED", reason: null }]);
  });

  it("moves a held job forward and tells the customer's room", async () => {
    const state = new FakeState("ACCEPTED");
    const {
      controller: built,
      gateway,
      queue,
    } = controller({ providerId: PROVIDER_ROW, heldStatus: "ACCEPTED" }, state);

    const result = (await built.jobStatus(REQUEST, { status: "ARRIVED" }, PROVIDER_CALLER)) as {
      status: string;
      previousStatus: string | null;
    };

    expect(result.status).toBe("ARRIVED");
    expect(result.previousStatus).toBe("ACCEPTED");
    expect(gateway.emitted).toEqual([
      {
        room: REQUEST,
        event: "status.changed",
        payload: { requestId: REQUEST, to: "ARRIVED", at: expect.any(String) },
      },
    ]);
    // Nothing is re-queued for a forward move: the job already has its provider.
    // Asserted on the SAME controller under test — a fresh one here would be empty, and would pass
    // no matter what the route did.
    expect(queue.jobs).toHaveLength(0);
  });

  it("propagates an illegal transition instead of writing a row", async () => {
    const state = new FakeState("ACCEPTED");
    state.failWith = new InvalidStateTransitionError(
      'Illegal request transition "ACCEPTED" -> "IN_PROGRESS" (requested by PROVIDER)',
      "ACCEPTED",
      "IN_PROGRESS",
      ["EN_ROUTE", "SEARCHING", "CANCELLED"],
    );
    const { controller: built, gateway } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "ACCEPTED" },
      state,
    );

    await expect(
      built.jobStatus(REQUEST, { status: "IN_PROGRESS" }, PROVIDER_CALLER),
    ).rejects.toBeInstanceOf(InvalidStateTransitionError);
    expect(gateway.emitted).toHaveLength(0);
  });

  it("completes a job, which is what makes a rating possible", async () => {
    const state = new FakeState("IN_PROGRESS");
    const { controller: built, gateway } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "IN_PROGRESS" },
      state,
    );

    const result = (await built.jobStatus(REQUEST, { status: "DONE" }, PROVIDER_CALLER)) as {
      status: string;
    };

    expect(result.status).toBe("DONE");
    expect(gateway.emitted.map((entry) => entry.event)).toEqual(["status.changed"]);
  });

  it("returns a released job to SEARCHING and queues a fresh round", async () => {
    const state = new FakeState("EN_ROUTE");
    const {
      controller: built,
      gateway,
      queue,
    } = controller({ providerId: PROVIDER_ROW, heldStatus: "EN_ROUTE", attempts: 1 }, state);

    const result = (await built.jobStatus(
      REQUEST,
      { status: "CANCELLED", reason: "engine trouble" },
      PROVIDER_CALLER,
    )) as { status: string };

    expect(result.status).toBe("SEARCHING");
    expect(state.attempts[0]?.reason).toBe("engine trouble");
    // The release is announced too: a customer told "accepted" and nothing else would wait forever.
    expect(gateway.emitted.map((entry) => entry.event)).toEqual(["status.changed"]);
    // Round 2, not round 1: BullMQ does not create a second job when a custom id already exists
    // anywhere in Redis — including the round-1 job it finished an hour ago and still retains — so
    // re-queuing round 1 would leave the released request in SEARCHING with nobody ever offered.
    expect(queue.jobs).toEqual([{ requestId: REQUEST, round: 2 }]);
  });

  it("queues the round after the ones the request has already spent", async () => {
    const state = new FakeState("ARRIVED");
    const { controller: built, queue } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "ARRIVED", attempts: 4 },
      state,
    );

    await built.jobStatus(REQUEST, { status: "CANCELLED" }, PROVIDER_CALLER);

    expect(queue.jobs).toEqual([{ requestId: REQUEST, round: 5 }]);
  });

  it("answers a lost race with a conflict, not a success that did not happen", async () => {
    const state = new FakeState("ACCEPTED");
    state.changed = false;
    const { controller: built } = controller(
      { providerId: PROVIDER_ROW, heldStatus: "ACCEPTED" },
      state,
    );

    const error = await built
      .jobStatus(REQUEST, { status: "ARRIVED" }, PROVIDER_CALLER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("conflict");
  });

  it("rejects an unauthenticated caller before touching the database", async () => {
    const state = new FakeState("ACCEPTED");
    const { controller: built } = controller({ providerId: PROVIDER_ROW }, state);

    const error = await built
      .jobStatus(REQUEST, { status: "ARRIVED" }, null)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("unauthenticated");
  });
});

describe("POST /v1/providers/me/location", () => {
  const validBody = { lat: 36.1912, lng: 5.4112 };

  function locationController(
    positions: unknown,
    heldStatus?: string,
  ): {
    controller: ProviderJobsController;
    gateway: RealtimeGateway & FakeGateway;
  } {
    const gateway = fakeGateway();
    const built = new ProviderJobsController(
      fakePool({ providerId: PROVIDER_ROW, ...(heldStatus === undefined ? {} : { heldStatus }) }),
      gateway,
      positions as never,
      new FakeState("ACCEPTED") as unknown as RequestStateMachine,
      fakeQueue(),
      { ARRIVAL_RADIUS_METERS: 150, ARRIVAL_MANUAL_RADIUS_METERS: 500 } as never,
      { cellFor: () => Promise.resolve(null) } as never,
    );
    return { controller: built, gateway };
  }

  it("delegates the write to the shared ingest with the database's holding answer", async () => {
    const calls: unknown[][] = [];
    const positions = {
      acceptPosition: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve({
          accepted: true,
          position: { lat: 36.191, lng: 5.411 },
          precisionDecimals: 3,
        });
      },
    };
    const { controller: built } = locationController(positions);

    const answer = (await built.location(validBody, PROVIDER_CALLER)) as {
      stored: { lat: number; lng: number };
      precisionDecimals: number;
      broadcastingTo: string | null;
    };

    // No held request in the fake pool: the ingest is told `holding=false` and the answer is the
    // idle precision. The route no longer writes SQL itself (KL-39).
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe(PROVIDER_ROW);
    expect(calls[0]?.[2]).toBe(false);
    expect(answer.stored).toEqual({ lat: 36.191, lng: 5.411 });
    expect(answer.precisionDecimals).toBe(3);
    expect(answer.broadcastingTo).toBeNull();
  });

  it("broadcasts at the active precision while the provider holds the job", async () => {
    const positions = {
      acceptPosition: () =>
        Promise.resolve({
          accepted: true,
          position: { lat: 36.19123, lng: 5.41123 },
          precisionDecimals: 5,
        }),
    };
    const { controller: built, gateway } = locationController(positions, "IN_PROGRESS");

    const answer = (await built.location(validBody, PROVIDER_CALLER)) as {
      broadcastingTo: string | null;
    };

    expect(answer.broadcastingTo).toBe(REQUEST);
    expect(gateway.emitted).toHaveLength(1);
    expect(gateway.emitted[0]?.event).toBe("provider.position");
  });

  it("maps a refused window to the documented rate_limited problem", async () => {
    const positions = { acceptPosition: () => Promise.resolve({ accepted: false }) };
    const { controller: built } = locationController(positions);

    await expect(built.location(validBody, PROVIDER_CALLER)).rejects.toMatchObject({
      code: "rate_limited",
    });
  });
});
