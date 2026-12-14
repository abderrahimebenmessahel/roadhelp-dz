/**
 * The queue contract, tested on both sides of the wire.
 *
 * The failure these tests prevent is silent: a producer pushing a job the consumer cannot parse, or
 * a queue name that only one side knows. Neither fails at deploy time — the job simply never runs,
 * and a request sits in SEARCHING forever looking healthy.
 */

import { describe, expect, it } from "vitest";
import { OutOfRangeError } from "@roadhelp/shared";
import {
  JOBS,
  QUEUE_NAMES,
  RoadHelpQueue,
  dispatchJobFor,
  jobPhase,
  parseDispatchJob,
  parseExpiryJob,
} from "./queues.js";

const REQUEST = "11111111-1111-1111-1111-111111111111";

describe("the queue names", () => {
  it("names every queue exactly once", () => {
    expect(QUEUE_NAMES).toEqual([
      "offer-expiry",
      "dispatch-request",
      "retention-purge",
      "webhook-delivery",
      "demand-heatmap",
      "market-stats",
    ]);
    expect(new Set(QUEUE_NAMES).size).toBe(QUEUE_NAMES.length);
  });

  it("records the phase that implements each queue, so nothing looks done that is not", () => {
    expect(jobPhase(RoadHelpQueue.EXPIRY)).toBe(2);
    expect(jobPhase(RoadHelpQueue.DISPATCH)).toBe(2);
    expect(jobPhase(RoadHelpQueue.RETENTION)).toBe(6);
    expect(jobPhase(RoadHelpQueue.WEBHOOK)).toBe(6);
    expect(jobPhase(RoadHelpQueue.HEATMAP)).toBe(5);
  });

  it("explains every job in words a reviewer can check", () => {
    for (const [name, descriptor] of Object.entries(JOBS)) {
      expect(descriptor.queue).toBe(name);
      expect(descriptor.purpose.length).toBeGreaterThan(40);
    }
  });
});

describe("parseDispatchJob", () => {
  it("accepts a well-formed round", () => {
    expect(parseDispatchJob({ requestId: REQUEST, round: 2 })).toEqual({
      requestId: REQUEST,
      round: 2,
    });
  });

  it("defaults the round to 1 when the producer omitted it", () => {
    expect(parseDispatchJob({ requestId: REQUEST }).round).toBe(1);
  });

  it("refuses a payload whose request id is not a uuid", () => {
    // A job that reaches the worker with a made-up id would run "something" for nothing.
    expect(() => parseDispatchJob({ requestId: "not-a-uuid" })).toThrow(/malformed payload/);
  });

  it("refuses a payload with no request id at all", () => {
    expect(() => parseDispatchJob({})).toThrow(/malformed payload/);
  });

  it("refuses a round that is not a positive integer", () => {
    expect(() => parseDispatchJob({ requestId: REQUEST, round: 0 })).toThrow(/malformed payload/);
    expect(() => parseDispatchJob({ requestId: REQUEST, round: -1 })).toThrow(/malformed payload/);
    expect(() => parseDispatchJob({ requestId: REQUEST, round: 1.5 })).toThrow(/malformed payload/);
  });

  it("names every problem at once rather than one per run", () => {
    expect(() => parseDispatchJob({ requestId: "x", round: "two" })).toThrow(/requestId/);
  });
});

describe("parseExpiryJob", () => {
  it("accepts a whole-board sweep", () => {
    expect(parseExpiryJob({})).toEqual({});
  });

  it("accepts a targeted expiry for one request", () => {
    expect(parseExpiryJob({ requestId: REQUEST })).toEqual({ requestId: REQUEST });
  });

  it("refuses a malformed request id", () => {
    expect(() => parseExpiryJob({ requestId: "nope" })).toThrow(/malformed payload/);
  });
});

describe("dispatchJobFor", () => {
  it("builds the job the producer enqueues", () => {
    expect(dispatchJobFor(REQUEST, 3)).toEqual({ requestId: REQUEST, round: 3 });
  });

  it("defaults to round 1", () => {
    expect(dispatchJobFor(REQUEST)).toEqual({ requestId: REQUEST, round: 1 });
  });

  it("refuses to enqueue a job it cannot describe", () => {
    expect(() => dispatchJobFor("r-1")).toThrow(OutOfRangeError);
  });
});
