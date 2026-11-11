import { describe, expect, it } from "vitest";
import { POSITION_INTERVAL_MS, PositionIngest } from "./position.ingest.js";

describe("PositionIngest", () => {
  it("accepts a provider's first position", () => {
    const ingest = new PositionIngest();
    expect(ingest.shouldAccept("p-1", 1_000)).toBe(true);
  });

  it("rejects a position inside the throttle window", () => {
    const ingest = new PositionIngest();
    ingest.record("p-1", 1_000);

    expect(ingest.shouldAccept("p-1", 1_000 + POSITION_INTERVAL_MS - 1)).toBe(false);
  });

  it("accepts a position once the window has elapsed", () => {
    const ingest = new PositionIngest();
    ingest.record("p-1", 1_000);

    expect(ingest.shouldAccept("p-1", 1_000 + POSITION_INTERVAL_MS)).toBe(true);
    expect(ingest.shouldAccept("p-1", 999_999)).toBe(true);
  });

  it("throttles per provider, not per socket, so a reconnect earns no fresh budget", () => {
    const ingest = new PositionIngest();
    ingest.record("p-1", 1_000);

    // The same provider from a different socket is still inside the window.
    expect(ingest.shouldAccept("p-1", 1_000 + 10)).toBe(false);
  });

  it("treats two providers independently", () => {
    const ingest = new PositionIngest();
    ingest.record("p-1", 1_000);

    expect(ingest.shouldAccept("p-2", 1_000 + 10)).toBe(true);
  });

  it("forgets a provider, so their next position after going offline is not throttled away", () => {
    const ingest = new PositionIngest();
    ingest.record("p-1", 1_000);
    ingest.forget("p-1");

    expect(ingest.shouldAccept("p-1", 1_000 + 10)).toBe(true);
  });
});
