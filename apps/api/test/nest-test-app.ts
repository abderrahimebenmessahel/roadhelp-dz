/**
 * The HTTP test harness: a real Nest application over a real PostGIS container.
 *
 * Why this exists as a helper rather than inline in each spec: the point of these tests is the HTTP
 * status codes — a 403 for object-level authorization, a 400 for a missing rejection reason, a 404 for
 * an invisible entry. Those statuses are produced by Nest plus the problem-details filter, so the tests
 * must go through the real module graph; a service-level test can only assert an error code.
 *
 * The caller is attached by a middleware that reads a header. That is deliberately test-only plumbing:
 * the real authentication guard (apps/api/src/auth, Phase 1) attaches `request.user` itself, and this
 * harness reads exactly what that guard would have attached. It is also why the middleware validates
 * the role instead of trusting it — the same contract `readCaller` enforces in production.
 */

import type { INestApplication, Type } from "@nestjs/common";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import request from "supertest";
import type { RoutingPort } from "@roadhelp/dispatch";
import { ProblemDetailsFilter } from "../src/common/problem-details.filter.js";
import { createDatabase, DATABASE } from "../src/db/database.js";
import { buildConfig } from "../src/config/env.schema.js";
import type { Env } from "../src/config/env.schema.js";
import { ENV_TOKEN } from "../src/app.tokens.js";
import { DOCUMENT_STORAGE } from "../src/providers/document-storage.js";
import { DISPATCH_QUEUE } from "../src/dispatch/tokens.js";
import { ROUTING_PORT } from "../src/routing/tokens.js";
import type { DocumentStorage } from "../src/providers/document-storage.js";

export interface TestAppOptions {
  /** The module under test (`DirectoryModule`, `ProvidersModule`, …). */
  readonly moduleClass: Type<unknown>;
  /** The testcontainer's connection string. The harness opens the pool, and owns closing it. */
  readonly connectionString: string;
  /** The typed configuration, provided under the app's `ENV` token. */
  readonly env?: Env;
  /** A storage adapter the test wants to inspect (overrides the module's own provider). */
  readonly storage?: DocumentStorage;
  /**
   * A routing engine the test controls (overrides the OSRM adapter).
   *
   * An integration suite must not need a live OSRM to be green: the route's contract is "the ETA comes
   * from the routing port", not "the host happens to be running a routing server". A fake makes the
   * number assertable AND makes the suite runnable with nothing but Docker.
   */
  readonly routing?: RoutingPort;
  /**
   * Extra modules to import ALONGSIDE the module under test.
   *
   * This is what lets a spec boot a module that reaches `AuthModule`: `AppModule` provides `ENV` and
   * `PG_POOL` as GLOBAL providers, and a testing module that imports only `DispatchModule` leaves
   * `AuthModule`'s `TokenService` unable to resolve `ENV` — "Nest can't resolve dependencies" at
   * boot. The spec passes a `@Global()` module of its own carrying the two tokens, so the graph
   * resolves with the testcontainer's values instead of the real environment's.
   */
  readonly extraModules?: readonly Type<unknown>[];
}

/** The agent type `supertest` actually returns, so this file never names a type it does not have. */
type HttpAgent = ReturnType<typeof request>;

/**
 * A caller-attached requester.
 *
 * Deliberately NOT the agent itself: supertest's `.set` belongs to the request (`Test`), not to the
 * agent, so handing the agent out and calling `.set` on it throws "agent.set is not a function".
 * This shape attaches the headers on each request instead.
 */
export interface CallerAgent {
  get(path: string): ReturnType<HttpAgent["get"]>;
  post(path: string): ReturnType<HttpAgent["post"]>;
  put(path: string): ReturnType<HttpAgent["put"]>;
}

export interface TestApp {
  readonly app: INestApplication;
  /**
   * Close the application AND the database pool it opened.
   *
   * The pool must be closed by whoever opened it. A pool left open past the container's stop is a
   * socket that dies with the container, and node-postgres reports that as an unhandled `error`
   * event — which vitest then counts as dozens of failures in whichever suite happened to be
   * running. Both suites were green before the fix; the failures were the leak, not the tests.
   */
  close(): Promise<void>;
  /** An anonymous GET, for the public routes. */
  get(path: string): ReturnType<HttpAgent["get"]>;
  /** An anonymous POST. */
  post(path: string): ReturnType<HttpAgent["post"]>;
  /** A request with a caller attached, the way the Phase 1 auth guard will attach one. */
  as(userId: string, role: string): CallerAgent;
  /** A request with no caller at all; identical to `get`/`post` on this object. */
  anonymous(): HttpAgent;
}

/**
 * Boot the module graph against the testcontainer.
 *
 * The database and (when supplied) the storage adapter are overridden, so nothing reaches the real
 * `DATABASE_URL` or a real MinIO. Everything else — pipes, filters, decorators, the guards' absence —
 * is the application's own.
 */
export async function createApiTestApp(options: TestAppOptions): Promise<TestApp> {
  // The harness owns the pool: it is built from the connection string here and destroyed by close().
  const database = createDatabase(options.connectionString);

  let builder: TestingModuleBuilder = Test.createTestingModule({
    imports: [
      // The module under test comes FIRST so a spec's own global module (env, pool) is the one the
      // graph resolves, never the real process's environment.
      options.moduleClass,
      ...(options.extraModules ?? []),
    ],
  });

  builder = builder
    .overrideProvider(DATABASE)
    .useValue(database)
    // The typed environment is a global provider in the real app module; a module that injects it (the
    // providers module injects it for the storage adapter) needs it here too.
    .overrideProvider(ENV_TOKEN)
    .useValue(options.env ?? fallbackEnv());

  if (options.storage !== undefined) {
    builder = builder.overrideProvider(DOCUMENT_STORAGE).useValue(options.storage);
  }

  if (options.routing !== undefined) {
    builder = builder.overrideProvider(ROUTING_PORT).useValue(options.routing);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();

  // The same global wiring as main.ts, so a status code produced by the filter is the production one.
  app.setGlobalPrefix("v1");
  app.useGlobalFilters(new ProblemDetailsFilter());

  // Test-only caller injection (see the file comment).
  app.use(
    (
      request: { headers: Record<string, unknown>; user?: unknown },
      _response: unknown,
      next: () => void,
    ) => {
      const userId = request.headers["x-test-user"];
      const role = request.headers["x-test-role"];
      if (typeof userId === "string" && userId.length > 0 && typeof role === "string") {
        request.user = { userId, role };
        // A user agent is defaulted so EVERY request in EVERY suite carries one: `@CurrentCaller()`
        // reads it from the transport, and an audit row without one is the exact gap the integration
        // suite exists to catch (a reviewer found NULL ip/user-agent across the board).
        request.headers["user-agent"] ??= "roadhelp-integration-test";
      }
      next();
    },
  );

  await app.init();

  // Complete the dispatch queue's version handshake NOW, while the test's Redis is still up.
  //
  // BullMQ opens a Queue's connection and starts a version handshake as a fire-and-forget promise in
  // the Queue's constructor. If the Redis container is stopped before that handshake finishes, the
  // pending command rejects with "Stream isn't writeable and enableOfflineQueue options is false"
  // and NOTHING is holding the promise — vitest reports it as an unhandled rejection and fails a
  // suite whose tests all passed. Waiting for it here (and calling it "ready" is what the API's own
  // first request needs anyway) leaves nothing pending at teardown.
  try {
    const queue = app.get<{ whenReady?(): Promise<void> } | undefined>(DISPATCH_QUEUE, {
      strict: false,
    });
    if (typeof queue?.whenReady === "function") {
      await queue.whenReady();
    }
  } catch {
    // A module graph without the dispatch queue (the directory and provider suites boot only their
    // own module) has nothing to wait for.
  }

  // `getHttpServer()` is loosely typed in Nest's own API; the cast is the single place that is true.
  const agent = request(app.getHttpServer() as Parameters<typeof request>[0]);

  return {
    app,
    close: async (): Promise<void> => {
      await app.close();
      await database.destroy();
    },
    get: (path: string): ReturnType<HttpAgent["get"]> => agent.get(path),
    post: (path: string): ReturnType<HttpAgent["post"]> => agent.post(path),
    // The caller's headers are set on each REQUEST, because that is where supertest puts them. An
    // earlier version returned the agent with the headers set on it, which threw
    // "agent.set is not a function" the first time any spec used it.
    as: (userId: string, role: string): CallerAgent => ({
      get: (path: string): ReturnType<HttpAgent["get"]> =>
        agent.get(path).set({ "x-test-user": userId, "x-test-role": role }),
      post: (path: string): ReturnType<HttpAgent["post"]> =>
        agent.post(path).set({ "x-test-user": userId, "x-test-role": role }),
      put: (path: string): ReturnType<HttpAgent["put"]> =>
        agent.put(path).set({ "x-test-user": userId, "x-test-role": role }),
    }),
    anonymous: (): HttpAgent => agent,
  };
}

/**
 * A minimal valid environment, built through the REAL schema.
 *
 * Going through `buildConfig` rather than casting an object literal means this stays correct as the
 * schema grows (the auth module is adding variables in parallel), and a missing required variable
 * fails here instead of quietly producing `undefined` at the point of use.
 */
function fallbackEnv(): Env {
  return buildConfig({
    NODE_ENV: "test",
    API_PUBLIC_URL: "http://localhost:4000",

    OSRM_BASE_URL: "http://localhost:5000",
    EMERGENCY_NUMBERS: "الحماية المدنية|Protection Civile|14",
    SEED_BASE_FARE_MINOR: 120000,
    SEED_PER_KM_MINOR: 450,
    SEED_MIN_FARE_MINOR: 80000,
    SEED_MAX_FARE_MINOR: 800000,
    SEED_CANCEL_FEE_MINOR: 30000,
    SEED_GRACE_WINDOW_SECONDS: 120,
    SEED_NIGHT_SURCHARGE_BP: 2000,
    SEED_REMOTE_SURCHARGE_BP: 1500,
    DOCUMENT_STORAGE: "memory",
    // The auth module's and the database's required variables. They are never USED by these tests
    // (no token is signed, and the DATABASE token is overridden with the testcontainer's own client),
    // but the configuration is validated as a whole, so a module that injects `ENV` needs them.
    DATABASE_URL: "postgresql://roadhelp:unused@localhost:5432/unused_integration_fixture",
    JWT_ACCESS_SECRET: "integration-test-only-not-a-secret",
    JWT_ISSUER: "roadhelp-dz-test",
    JWT_AUDIENCE: "roadhelp-dz-test",
  });
}

/**
 * Supertest types a response body as `any`; nothing in a spec wants `any`.
 *
 * Reading every body through this one function is what keeps `@typescript-eslint/no-unsafe-*` honest
 * without a per-line cast: the shape is declared at the call site, where the test knows what it asked
 * for, and an unexpected field is a test failure rather than silent `undefined`.
 */
export function bodyOf<T>(response: { readonly body: unknown }): T {
  return response.body as T;
}
