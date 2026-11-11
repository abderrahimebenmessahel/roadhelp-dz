/**
 * Socket authentication and room authorization.
 *
 * The scenario that matters: someone with a real token tries to watch a request that is not theirs.
 * The authenticator proves who they are; the authorizer decides what they may watch, and it decides
 * from the database — never from the room name they typed.
 */

import { describe, expect, it } from "vitest";
import type pg from "pg";
import type { Socket } from "socket.io";
import {
  ADMIN_ROLES,
  JwtSocketAuthenticator,
  SocketAuthorizationContext,
  principalOf,
} from "./socket-auth.js";
import type { AuthStore, UserRow } from "../auth/auth.store.js";
import type { TokenService } from "../auth/token.service.js";

/** A socket double carrying a handshake and a data bag, the way socket.io builds one. */
function fakeSocket(options: { token?: string; authorization?: string; user?: unknown }): Socket {
  return {
    id: "s1",
    handshake: {
      auth: options.token === undefined ? {} : { token: options.token },
      headers: options.authorization === undefined ? {} : { authorization: options.authorization },
    },
    data: options.user === undefined ? {} : { user: options.user },
  } as unknown as Socket;
}

/** A token verifier double: every token maps to a subject, or fails. */
function tokens(fn: (token: string) => Promise<{ sub: string; role: string }>): TokenService {
  return { verifyAccessToken: fn } as unknown as TokenService;
}

/** An identity store double. */
function store(lookup: (userId: string) => Promise<UserRow | null>): AuthStore {
  return { findUserById: lookup } as unknown as AuthStore;
}

const ACTIVE: UserRow = {
  id: "u-1",
  role: "CUSTOMER",
  status: "ACTIVE",
  locale: "ar",
} as unknown as UserRow;

describe("JwtSocketAuthenticator", () => {
  it("returns the principal when the token verifies and the account is active", async () => {
    const authenticator = new JwtSocketAuthenticator(
      tokens(() => Promise.resolve({ sub: "u-1", role: "CUSTOMER" })),
      store(() => Promise.resolve(ACTIVE)),
    );

    await expect(authenticator.authenticate(fakeSocket({ token: "good" }))).resolves.toEqual({
      userId: "u-1",
      role: "CUSTOMER",
    });
  });

  it("accepts a token in the Authorization header, for clients that cannot set handshake auth", async () => {
    // The principal's id comes from the ACCOUNT ROW the subject resolves to, not from the token's
    // literal text: a token is a claim about a user, and the user is what the socket is.
    const authenticator = new JwtSocketAuthenticator(
      tokens((token) => Promise.resolve({ sub: `subject-of-${token}`, role: "CUSTOMER" })),
      store((userId) =>
        Promise.resolve(userId === "subject-of-in-header" ? { ...ACTIVE, id: userId } : null),
      ),
    );

    await expect(
      authenticator.authenticate(fakeSocket({ authorization: "Bearer in-header" })),
    ).resolves.toEqual({ userId: "subject-of-in-header", role: "CUSTOMER" });
  });

  it("refuses a handshake with no token at all", async () => {
    const authenticator = new JwtSocketAuthenticator(
      tokens(() => Promise.resolve({ sub: "u-1", role: "CUSTOMER" })),
      store(() => Promise.resolve(ACTIVE)),
    );

    await expect(authenticator.authenticate(fakeSocket({}))).rejects.toThrow(
      /requires an access token/,
    );
  });

  it("refuses a token for an account that may not act", async () => {
    const authenticator = new JwtSocketAuthenticator(
      tokens(() => Promise.resolve({ sub: "u-1", role: "CUSTOMER" })),
      store(() => Promise.resolve({ ...ACTIVE, status: "SUSPENDED" })),
    );

    await expect(authenticator.authenticate(fakeSocket({ token: "suspended" }))).rejects.toThrow(
      /no longer valid/,
    );
  });

  it("refuses a token whose subject has no account", async () => {
    const authenticator = new JwtSocketAuthenticator(
      tokens(() => Promise.resolve({ sub: "u-1", role: "CUSTOMER" })),
      store(() => Promise.resolve(null)),
    );

    await expect(authenticator.authenticate(fakeSocket({ token: "orphan" }))).rejects.toThrow(
      /no longer valid/,
    );
  });

  it("gives a client nothing to tell the reasons apart, whatever went wrong", async () => {
    // The specific reason is logged server-side; what a client observes is that the connection was
    // dropped. That uniformity is the protection: a verifier that answers "expired" differently from
    // "forged" hands an attacker the signal they need (ADR-0007, AGENTS.md §2.8).
    const authenticator = new JwtSocketAuthenticator(
      tokens((token) =>
        token === "forged"
          ? Promise.reject(new Error("bad signature"))
          : Promise.reject(new Error("expired")),
      ),
      store(() => Promise.resolve(ACTIVE)),
    );

    for (const socket of [
      fakeSocket({ token: "forged" }),
      fakeSocket({ token: "expired" }),
      fakeSocket({}),
    ]) {
      await expect(authenticator.authenticate(socket)).rejects.toThrow();
    }
  });

  it("treats an unreachable identity store as an outage, not as a denial", async () => {
    const authenticator = new JwtSocketAuthenticator(
      tokens(() => Promise.resolve({ sub: "u-1", role: "CUSTOMER" })),
      store(() => Promise.reject(new Error("connection terminated"))),
    );

    await expect(authenticator.authenticate(fakeSocket({ token: "good" }))).rejects.toThrow(
      /identity store is unreachable/,
    );
  });
});

describe("SocketAuthorizationContext", () => {
  const REQUEST = "11111111-1111-1111-1111-111111111111";
  const PROVIDER = "22222222-2222-2222-2222-222222222222";

  /** A pool double answering the two access queries this context makes. */
  /** A pool double answering the two access queries, and recording the SQL it was asked. */
  function poolWith(rows: {
    request?: number;
    provider?: number;
  }): pg.Pool & { readonly sql: () => readonly string[] } {
    const sql: string[] = [];
    return Object.assign(
      {
        query: (text: string) => {
          sql.push(text);
          if (/FROM service_requests/.test(text)) {
            return Promise.resolve({ rows: [{ n: rows.request ?? 0 }] });
          }
          if (/FROM providers/.test(text)) {
            return Promise.resolve({ rows: [{ n: rows.provider ?? 0 }] });
          }
          return Promise.reject(new Error(`no handler for ${text.slice(0, 60)}`));
        },
      } as unknown as pg.Pool,
      { sql: (): readonly string[] => sql },
    );
  }

  const customer = fakeSocket({ user: { userId: "customer-1", role: "CUSTOMER" } });
  const stranger = fakeSocket({ user: { userId: "stranger", role: "CUSTOMER" } });
  const admin = fakeSocket({ user: { userId: "admin-1", role: "ADMIN" } });
  const anonymous = fakeSocket({});

  it("lets the request's own customer watch it", async () => {
    const context = new SocketAuthorizationContext(poolWith({ request: 1 }));

    expect(await context.canWatchRequest(REQUEST, customer)).toBe(true);
  });

  it("asks the database about the WON offer, not about any offer", async () => {
    // The regression: the query used to admit any offer-holder, so a provider who declined, or whose
    // offer expired, kept watching the winning provider's live position (docs/SECURITY.md §3-I).
    const pool = poolWith({ request: 0 });
    const context = new SocketAuthorizationContext(pool);

    await context.canWatchRequest(REQUEST, customer);

    expect(capturedSql(pool)).toMatch(/o\.status = 'ACCEPTED'/);
  });

  it("refuses a stranger, even with a perfectly valid token", async () => {
    // The room name is not a secret, so the only thing standing between a stranger and a stranded
    // driver's position is this check.
    const context = new SocketAuthorizationContext(poolWith({ request: 0 }));

    expect(await context.canWatchRequest(REQUEST, stranger)).toBe(false);
  });

  it("lets an administrator watch any request", async () => {
    const context = new SocketAuthorizationContext(poolWith({ request: 0 }));

    expect(await context.canWatchRequest(REQUEST, admin)).toBe(true);
  });

  it("lets a SUPER_ADMIN watch any request too, on both surfaces", async () => {
    // The regression: `role === "ADMIN"` in the HTTP route denied a SUPER_ADMIN on its own route while
    // the socket surface let it in. Both now read the same exported set.
    const superAdmin = fakeSocket({ user: { userId: "admin-2", role: "SUPER_ADMIN" } });
    const context = new SocketAuthorizationContext(poolWith({ request: 0 }));

    expect(await context.canWatchRequest(REQUEST, superAdmin)).toBe(true);
    expect(context.canWatchAdmin(superAdmin)).toBe(true);
    expect(ADMIN_ROLES.has("SUPER_ADMIN")).toBe(true);
  });

  it("refuses an anonymous socket", async () => {
    const context = new SocketAuthorizationContext(poolWith({ request: 1 }));

    expect(await context.canWatchRequest(REQUEST, anonymous)).toBe(false);
    expect(await context.canWatchProvider(PROVIDER, anonymous)).toBe(false);
    expect(context.canWatchAdmin(anonymous)).toBe(false);
  });

  it("lets a provider watch only their own provider room", async () => {
    const own = fakeSocket({ user: { userId: "provider-user", role: "PROVIDER" } });

    expect(
      await new SocketAuthorizationContext(poolWith({ provider: 0 })).canWatchProvider(
        PROVIDER,
        own,
      ),
    ).toBe(false);
    expect(
      await new SocketAuthorizationContext(poolWith({ provider: 1 })).canWatchProvider(
        PROVIDER,
        own,
      ),
    ).toBe(true);
  });

  it("gives the admin room to an administrator and to nobody else", () => {
    const context = new SocketAuthorizationContext(poolWith({}));

    expect(context.canWatchAdmin(admin)).toBe(true);
    expect(context.canWatchAdmin(customer)).toBe(false);
  });

  it("denies rather than throwing when the database is unreachable", async () => {
    const pool = {
      query: () => Promise.reject(new Error("connection terminated")),
    } as unknown as pg.Pool;
    const context = new SocketAuthorizationContext(pool);

    expect(await context.canWatchRequest(REQUEST, customer)).toBe(false);
  });

  it("reads a principal off a socket's data bag, and nothing else", () => {
    expect(principalOf(fakeSocket({ user: { userId: "u-1", role: "ADMIN" } }))).toEqual({
      userId: "u-1",
      role: "ADMIN",
    });
    // A shape drift fails closed: no principal, so no rooms.
    expect(principalOf(fakeSocket({ user: { id: "u-1", role: "ADMIN" } }))).toBeNull();
    expect(principalOf(fakeSocket({}))).toBeNull();
  });
});

/** The SQL the context asked, for the assertions about what the authorizer queries. */
function capturedSql(pool: pg.Pool & { readonly sql: () => readonly string[] }): string {
  return pool.sql().join(" ");
}
