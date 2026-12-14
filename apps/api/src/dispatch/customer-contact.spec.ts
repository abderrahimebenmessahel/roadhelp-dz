/**
 * The customer-contact route's authorisation, without a database.
 *
 * WHY THIS TEST IS UNIT-SCOPED: the rule being tested is the QUERY'S predicate — an ACCEPTED offer,
 * held by THIS provider, on a request still in a held status — plus the refusal path. The SQL itself
 * is the same join `jobStatus` uses and is exercised against PostGIS by the integration suite; a fake
 * pool here proves the route returns the number only when that predicate matched, and that a caller
 * who is not a provider never reaches the contact read at all.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "@roadhelp/shared";
import { ProviderJobsController } from "./provider-jobs.controller.js";

/** A pool that answers the scope query first and the contact query second. */
function poolWith(contactRows: readonly { phone_e164: string }[]) {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ id: "provider-1", status: "VERIFIED" }] })
    .mockResolvedValueOnce({ rows: contactRows });
  return { query } as unknown as ConstructorParameters<typeof ProviderJobsController>[0];
}

function controllerWith(pool: ConstructorParameters<typeof ProviderJobsController>[0]) {
  // Only `pool` is touched by this route; the other collaborators belong to routes not under test.
  return new ProviderJobsController(
    pool,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
  );
}

const PROVIDER_CALLER = { userId: randomUUID(), role: "PROVIDER" as const };

describe("GET /providers/me/jobs/:id/customer-contact", () => {
  it("returns the customer's number to the provider holding the job", async () => {
    const controller = controllerWith(poolWith([{ phone_e164: "+213555000001" }]));

    await expect(controller.customerContact(randomUUID(), PROVIDER_CALLER)).resolves.toEqual({
      phone: "+213555000001",
    });
  });

  it("refuses a provider who does not hold the job, without saying whether it exists", async () => {
    const controller = controllerWith(poolWith([]));

    await expect(controller.customerContact(randomUUID(), PROVIDER_CALLER)).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("refuses a customer before any contact read", async () => {
    const query = vi.fn();
    const pool = { query } as unknown as ConstructorParameters<typeof ProviderJobsController>[0];
    const controller = controllerWith(pool);

    await expect(
      controller.customerContact(randomUUID(), { userId: randomUUID(), role: "CUSTOMER" }),
    ).rejects.toBeInstanceOf(DomainError);

    // The scope check is the first thing that runs: no contact SQL for a non-provider.
    expect(query).not.toHaveBeenCalled();
  });
});
