import { describe, expect, it } from "vitest";
import { POSITION_INTERVAL_MS, PositionIngest, type PositionWriter } from "./position.ingest.js";

/** A writer that records the UPDATE, so a test can assert what was stored and when. */
function recordingWriter(): PositionWriter & { updates: unknown[][] } {
  const updates: unknown[][] = [];
  return {
    updates,
    query: (_text: string, values?: readonly unknown[]) => {
      updates.push([...(values ?? [])]);
      return Promise.resolve({ rowCount: 1 });
    },
  };
}

const inertWriter = recordingWriter();

describe("PositionIngest", () => {
  it("accepts a provider's first position", () => {
    const ingest = new PositionIngest(inertWriter);
    expect(ingest.shouldAccept("p-1", 1_000)).toBe(true);
  });

  it("rejects a position inside the throttle window", () => {
    const ingest = new PositionIngest(inertWriter);
    ingest.record("p-1", 1_000);

    expect(ingest.shouldAccept("p-1", 1_000 + POSITION_INTERVAL_MS - 1)).toBe(false);
  });

  it("accepts a position once the window has elapsed", () => {
    const ingest = new PositionIngest(inertWriter);
    ingest.record("p-1", 1_000);

    expect(ingest.shouldAccept("p-1", 1_000 + POSITION_INTERVAL_MS)).toBe(true);
    expect(ingest.shouldAccept("p-1", 999_999)).toBe(true);
  });

  it("throttles per provider, not per socket, so a reconnect earns no fresh budget", () => {
    const ingest = new PositionIngest(inertWriter);
    ingest.record("p-1", 1_000);

    // The same provider from a different socket is still inside the window.
    expect(ingest.shouldAccept("p-1", 1_000 + 10)).toBe(false);
  });

  it("treats two providers independently", () => {
    const ingest = new PositionIngest(inertWriter);
    ingest.record("p-1", 1_000);

    expect(ingest.shouldAccept("p-2", 1_000 + 10)).toBe(true);
  });

  it("forgets a provider, so their next position after going offline is not throttled away", () => {
    const ingest = new PositionIngest(inertWriter);
    ingest.record("p-1", 1_000);
    ingest.forget("p-1");

    expect(ingest.shouldAccept("p-1", 1_000 + 10)).toBe(true);
  });
});

describe("PositionIngest.acceptPosition (KL-39: the socket path stores what it broadcasts)", () => {
  it("stores the reduced position and reports the precision it applied", async () => {
    const writer = recordingWriter();
    const ingest = new PositionIngest(writer);

    const active = await ingest.acceptPosition(
      "p-1",
      { lat: 36.191234, lng: 5.411234 },
      true,
      1_000,
    );
    expect(active.accepted).toBe(true);
    if (active.accepted) {
      expect(active.position).toEqual({ lat: 36.19123, lng: 5.41123 });
      expect(active.precisionDecimals).toBe(5);
    }
    // UPDATE providers SET last_position = ... (providerId, lng, lat)
    expect(writer.updates).toEqual([["p-1", 5.41123, 36.19123]]);

    const idle = await ingest.acceptPosition(
      "p-2",
      { lat: 36.191234, lng: 5.411234 },
      false,
      1_000,
    );
    expect(idle.accepted).toBe(true);
    if (idle.accepted) {
      expect(idle.position).toEqual({ lat: 36.191, lng: 5.411 });
      expect(idle.precisionDecimals).toBe(3);
    }
  });

  it("refuses inside the window WITHOUT writing", async () => {
    const writer = recordingWriter();
    const ingest = new PositionIngest(writer);

    await ingest.acceptPosition("p-1", { lat: 36.19, lng: 5.41 }, true, 1_000);
    const refused = await ingest.acceptPosition("p-1", { lat: 36.2, lng: 5.42 }, true, 1_001);

    expect(refused.accepted).toBe(false);
    expect(writer.updates).toHaveLength(1);
  });

  it("does not consume the window when the write fails, so a retry can land immediately", async () => {
    let fail = true;
    const ingest = new PositionIngest({
      query: () => {
        if (fail) {
          fail = false;
          return Promise.reject(new Error("database is down"));
        }
        return Promise.resolve({ rowCount: 1 });
      },
    });

    await expect(
      ingest.acceptPosition("p-1", { lat: 36.19, lng: 5.41 }, true, 1_000),
    ).rejects.toThrow("database is down");
    expect(ingest.shouldAccept("p-1", 1_001)).toBe(true);

    const retried = await ingest.acceptPosition("p-1", { lat: 36.19, lng: 5.41 }, true, 1_001);
    expect(retried.accepted).toBe(true);
  });
});
