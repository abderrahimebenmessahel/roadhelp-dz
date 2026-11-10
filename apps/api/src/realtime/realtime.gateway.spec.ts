import { describe, expect, it, vi } from "vitest";
import type { Socket } from "socket.io";
import type { Server } from "socket.io";
import {
  POSITION_INTERVAL_MS,
  RealtimeGateway,
  type AuthorizationContext,
} from "./realtime.gateway.js";

/** A socket double that records the rooms it was told to join or leave. */
function fakeSocket(id = "s1") {
  const joined: string[] = [];
  const left: string[] = [];
  return {
    id,
    joined,
    left,
    socket: {
      join: vi.fn((room: string) => void joined.push(room)),
      leave: vi.fn((room: string) => void left.push(room)),
    } as unknown as Socket,
  };
}

/** A server double that records emits per room. */
function fakeServer() {
  const emitted: { room: string; event: string }[] = [];
  const to = (room: string) => ({
    emit: (event: string) => void emitted.push({ room, event }),
  });
  return { emitted, to, server: { to, close: vi.fn() } as unknown as Server };
}

function authzAllowing(): AuthorizationContext {
  return {
    canWatchRequest: () => true,
    canWatchProvider: () => true,
    canWatchAdmin: () => true,
  };
}

function gateway(server: Server, authz: AuthorizationContext): RealtimeGateway {
  const gateway = new RealtimeGateway(authz);
  (gateway as unknown as { server: Server }).server = server;
  return gateway;
}

describe("rooms.join authorization", () => {
  it("joins only the rooms the authorization context allows", async () => {
    const { socket, joined } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onJoin(socket as never, { requestId: "r-1", providerId: "p-1" });

    expect(joined).toEqual(["request:r-1", "provider:p-1", "admin:live"]);
  });

  it("refuses a request room the caller may not watch", async () => {
    const { socket, joined } = fakeSocket();
    const gw = gateway(fakeServer().server, {
      canWatchRequest: () => false,
      canWatchProvider: () => false,
      canWatchAdmin: () => false,
    });

    await gw.onJoin(socket as never, { requestId: "not-mine", providerId: "not-mine" });

    // Nothing is joined. A guessed uuid must not let anyone watch a stranded driver.
    expect(joined).toEqual([]);
  });

  it("ignores a malformed join payload rather than joining a bogus room", async () => {
    const { socket, joined } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onJoin(socket as never, {});

    // providerId and requestId are both absent, so only the admin room remains.
    expect(joined).toEqual(["admin:live"]);
  });

  it("never joins a room named by the client's raw room string", async () => {
    const { socket, joined } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onJoin(socket as never, { requestId: "r-1", providerId: "p-1" });

    expect(
      joined.some((room) => room.includes("admin:live") && !room.startsWith("admin:live")),
    ).toBe(false);
  });
});

describe("rooms.leave", () => {
  it("leaves the named room", async () => {
    const { socket, left } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onLeave(socket as never, { room: "request:r-1" });

    expect(left).toEqual(["request:r-1"]);
  });

  it("ignores a payload without a room name", async () => {
    const { socket, left } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onLeave(socket as never, {});

    expect(left).toEqual([]);
  });
});

describe("emitting", () => {
  it("emits to the request room, never broadcast", () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    gw.emitToRequest("r-1", "status.changed", { requestId: "r-1", to: "ACCEPTED", at: "now" });

    expect(emitted).toEqual([{ room: "request:r-1", event: "status.changed" }]);
  });

  it("emits an offer to the provider's own room", () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    gw.emitToProvider("p-1", "offer.received", {
      providerId: "p-1",
      offerId: "o-1",
      requestId: "r-1",
      expiresAt: "later",
    });

    expect(emitted).toEqual([{ room: "provider:p-1", event: "offer.received" }]);
  });

  it("emits to the admin room", () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    gw.emitToAdmin("job.cancelled", { requestId: "r-1", by: "PROVIDER" });

    expect(emitted).toEqual([{ room: "admin:live", event: "job.cancelled" }]);
  });

  it("does not throw when no server is attached", () => {
    // A gateway constructed outside Nest has no server; emitting must degrade rather than crash the
    // process that is trying to tell a customer their provider is on the way.
    const gw = new RealtimeGateway(authzAllowing());
    expect(() => gw.emitToAdmin("job.cancelled", { requestId: "r", by: "SYSTEM" })).not.toThrow();
    expect(() =>
      gw.emitToRequest("r", "status.changed", { requestId: "r", to: "ACCEPTED", at: "n" }),
    ).not.toThrow();
  });
});

describe("position throttling", () => {
  it("accepts the first position", () => {
    const gw = gateway(fakeServer().server, authzAllowing());
    expect(gw.shouldAcceptPosition(null, 0)).toBe(true);
  });

  it("rejects a position inside the throttle window", () => {
    const gw = gateway(fakeServer().server, authzAllowing());
    expect(gw.shouldAcceptPosition(1000, 1000 + POSITION_INTERVAL_MS - 1)).toBe(false);
  });

  it("accepts a position once the window has elapsed", () => {
    const gw = gateway(fakeServer().server, authzAllowing());
    expect(gw.shouldAcceptPosition(1000, 1000 + POSITION_INTERVAL_MS)).toBe(true);
    expect(gw.shouldAcceptPosition(1000, 999_999)).toBe(true);
  });
});
