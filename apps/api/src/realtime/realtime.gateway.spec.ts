import { describe, expect, it, vi } from "vitest";
import type { Server, Socket } from "socket.io";
import { RealtimeGateway } from "./realtime.gateway.js";
import type { AuthorizationContext, SocketAuthenticator } from "./socket-auth.js";
import { PositionIngest } from "./position.ingest.js";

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

/** A connected socket double: it records whether it was dropped. */
function fakeConnectedSocket(id: string, disconnected: boolean[]): Socket {
  const joined: string[] = [];
  const left: string[] = [];
  return {
    id,
    data: {},
    joined,
    left,
    disconnect: () => void disconnected.push(true),
    join: (room: string) => void joined.push(room),
    leave: (room: string) => void left.push(room),
    handshake: { auth: {}, headers: {} },
  } as unknown as Socket;
}

/** A socket double with a data bag, so the authorizer can read a principal off it. */
function socketWith(): unknown {
  return { id: "s1", data: { user: { userId: "u-1", role: "CUSTOMER" } } };
}

/** A server double that records every emit, including its payload. */
function fakeServer() {
  const emitted: { room: string; event: string }[] = [];
  const payloads: unknown[] = [];
  const to = (room: string) => ({
    emit: (event: string, payload?: unknown) => {
      emitted.push({ room, event });
      payloads.push(payload);
    },
  });
  return { emitted, payloads, to, server: { to, close: vi.fn() } as unknown as Server };
}

/** A server double that records emits per room. */
/**
 * An authorization double.
 *
 * Every method returns a promise, because the real context queries PostgreSQL: whether a caller may
 * watch a request is a question about that request, and it cannot be answered synchronously.
 */
function authzAllowing(): AuthorizationContext {
  return {
    canWatchRequest: () => Promise.resolve(true),
    canWatchProvider: () => Promise.resolve(true),
    canWatchAdmin: () => true,
  };
}

function authzDenying(): AuthorizationContext {
  return {
    canWatchRequest: () => Promise.resolve(false),
    canWatchProvider: () => Promise.resolve(false),
    canWatchAdmin: () => false,
  };
}

/** An authenticator double: every connection is identified, or refused. */
function authenticator(ok = true): SocketAuthenticator {
  return {
    authenticate: () =>
      ok
        ? Promise.resolve({ userId: "u-1", role: "CUSTOMER" })
        : Promise.reject(new Error("refused")),
  };
}

function gateway(
  server: Server,
  authz: AuthorizationContext,
  auth: SocketAuthenticator = authenticator(),
): RealtimeGateway {
  const gateway = new RealtimeGateway(authz, auth);
  (gateway as unknown as { server: Server }).server = server;
  return gateway;
}

/** The uuid-shaped ids the join schema accepts. */
const REQUEST = "11111111-1111-1111-1111-111111111111";
const PROVIDER = "22222222-2222-2222-2222-222222222222";

describe("rooms.join authorization", () => {
  it("joins only the rooms the authorization context allows", async () => {
    const { socket, joined } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onJoin(socket as never, { requestId: REQUEST, providerId: PROVIDER });

    expect(joined).toEqual([`request:${REQUEST}`, `provider:${PROVIDER}`, "admin:live"]);
  });

  it("refuses a request room the caller may not watch", async () => {
    const { socket, joined } = fakeSocket();
    const gw = gateway(fakeServer().server, authzDenying());

    await gw.onJoin(socket as never, { requestId: REQUEST, providerId: PROVIDER });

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

    await gw.onJoin(socket as never, { requestId: REQUEST, providerId: PROVIDER });

    expect(
      joined.some((room) => room.includes("admin:live") && !room.startsWith("admin:live")),
    ).toBe(false);
  });
});

describe("rooms.leave", () => {
  it("leaves the named room", async () => {
    const { socket, left } = fakeSocket();
    const gw = gateway(fakeServer().server, authzAllowing());

    await gw.onLeave(socket as never, { room: `request:${REQUEST}` });

    expect(left).toEqual([`request:${REQUEST}`]);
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

    gw.emitToRequest(REQUEST, "status.changed", { requestId: REQUEST, to: "ACCEPTED", at: "now" });

    expect(emitted).toEqual([{ room: `request:${REQUEST}`, event: "status.changed" }]);
  });

  it("emits an offer to the provider's own room", () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    gw.emitToProvider(PROVIDER, "offer.received", {
      providerId: PROVIDER,
      offerId: "o-1",
      requestId: "r-1",
      expiresAt: "later",
    });

    expect(emitted).toEqual([{ room: `provider:${PROVIDER}`, event: "offer.received" }]);
  });

  it("emits to the admin room", () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    gw.emitToAdmin("job.cancelled", { requestId: REQUEST, by: "PROVIDER" });

    expect(emitted).toEqual([{ room: "admin:live", event: "job.cancelled" }]);
  });

  it("drops a connection whose token does not verify, before it can join anything", async () => {
    const disconnected: boolean[] = [];
    const socket = fakeConnectedSocket("s-evil", disconnected);
    const gw = gateway(fakeServer().server, authzAllowing(), authenticator(false));

    await gw.handleConnection(socket);

    expect(disconnected).toEqual([true]);
    expect((socket.data as { user?: unknown }).user).toBeUndefined();
  });

  it("attaches the principal when the handshake verifies", async () => {
    const socket = fakeConnectedSocket("s-ok", []);
    const gw = gateway(fakeServer().server, authzAllowing(), authenticator());

    await gw.handleConnection(socket);

    expect((socket.data as { user?: unknown }).user).toEqual({ userId: "u-1", role: "CUSTOMER" });
  });

  it("does not throw when no server is attached", () => {
    // A gateway constructed outside Nest has no server; emitting must degrade rather than crash the
    // process that is trying to tell a customer their provider is on the way.
    const gw = new RealtimeGateway(authzAllowing(), authenticator());
    expect(() =>
      gw.emitToAdmin("job.cancelled", { requestId: REQUEST, by: "SYSTEM" }),
    ).not.toThrow();
    expect(() =>
      gw.emitToRequest(REQUEST, "status.changed", { requestId: REQUEST, to: "ACCEPTED", at: "n" }),
    ).not.toThrow();
  });
});

describe("provider.position", () => {
  const payload = {
    requestId: "11111111-1111-1111-1111-111111111111",
    providerId: "22222222-2222-2222-2222-222222222222",
    lat: 36.19,
    lng: 5.41,
  };

  it("broadcasts a position to the request room when the caller may watch both", async () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    await gw.onPosition(socketWith() as never, payload);

    expect(emitted).toEqual([
      { room: "request:11111111-1111-1111-1111-111111111111", event: "provider.position" },
    ]);
  });

  it("reduces the broadcast position to the precision the platform stores", async () => {
    // A client that could publish 5 decimals while idle would paint a more exact position on the
    // customer's map than the platform stores (found by the Phase 2 security audit). The assertion is
    // on the payload the room received, through a server double that records it.
    const { server, payloads } = fakeServer();
    const gw = gateway(server, authzAllowing());

    await gw.onPosition(socketWith() as never, {
      ...payload,
      lat: 36.191234567,
      lng: 5.4123456789,
    });

    const broadcast = payloads[0] as { lat: number; lng: number } | undefined;
    expect(broadcast?.lat).toBeCloseTo(36.19123, 5);
    expect(broadcast?.lng).toBeCloseTo(5.41235, 5);
    // Fewer decimals than the client sent: the reduction is real, not a pass-through.
    expect(String(broadcast?.lat).length).toBeLessThan("36.191234567".length);
  });

  it("answers a repeated join from its cache, so a join storm costs one query per pair", async () => {
    const { server } = fakeServer();
    let queries = 0;
    const countingAuthz: AuthorizationContext = {
      canWatchRequest: () => {
        queries += 1;
        return Promise.resolve(true);
      },
      canWatchProvider: () => Promise.resolve(true),
      canWatchAdmin: () => true,
    };
    const gw = gateway(server, countingAuthz, authenticator());
    const socket = fakeConnectedSocket("s-join", []);

    await gw.onJoin(socket, { requestId: REQUEST });
    await gw.onJoin(socket, { requestId: REQUEST });
    await gw.onJoin(socket, { requestId: REQUEST });

    expect(queries).toBe(1);
  });

  it("re-proves a room after the client leaves it", async () => {
    const { server } = fakeServer();
    let queries = 0;
    const countingAuthz: AuthorizationContext = {
      canWatchRequest: () => {
        queries += 1;
        return Promise.resolve(true);
      },
      canWatchProvider: () => Promise.resolve(true),
      canWatchAdmin: () => true,
    };
    const gw = gateway(server, countingAuthz, authenticator());
    const socket = fakeConnectedSocket("s-leave", []);

    await gw.onJoin(socket, { requestId: REQUEST });
    await gw.onLeave(socket, { room: `request:${REQUEST}` });
    await gw.onJoin(socket, { requestId: REQUEST });

    // Leaving a room drops the memoised answer: the caller's relationship to it may have changed
    // while they were out, so re-joining re-proves.
    expect(queries).toBe(2);
  });

  it("ignores a position for a room the caller may not watch", async () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzDenying());

    await gw.onPosition(socketWith() as never, payload);

    expect(emitted).toEqual([]);
  });

  it("ignores a position outside Algeria's plausible box", async () => {
    const { server, emitted } = fakeServer();
    const gw = gateway(server, authzAllowing());

    await gw.onPosition(socketWith() as never, { ...payload, lat: 91, lng: 181 });

    expect(emitted).toEqual([]);
  });

  it("throttles a burst of positions for the same provider", async () => {
    const { server, emitted } = fakeServer();
    const positions = new PositionIngest();
    const gw = new RealtimeGateway(authzAllowing(), authenticator(), positions);
    (gw as unknown as { server: Server }).server = server;

    await gw.onPosition(socketWith() as never, payload);
    await gw.onPosition(socketWith() as never, payload);

    expect(emitted).toHaveLength(1);
  });
});
