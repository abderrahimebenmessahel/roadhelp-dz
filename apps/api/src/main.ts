import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { IoAdapter } from "@nestjs/platform-socket.io";

import { AppModule } from "./app.module.js";
import { ENV_TOKEN } from "./app.tokens.js";
import type { Env } from "./config/env.schema.js";
import { requestIdLogger } from "./common/request-id.middleware.js";
import { allowedSocketOrigins } from "./config/cors.js";

async function bootstrap(): Promise<void> {
  const logger = new Logger("Bootstrap");

  // The environment is validated inside the module graph, so a malformed environment fails before
  // any port is opened (docs/KNOWN-LIMITS.md KL-03, AGENTS.md §2.2).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });

  // Hand the socket gateway the application's OWN HTTP server.
  //
  // Without this the gateway never comes up. Nest's default socket.io adapter has no reference to
  // the HTTP server, so `@WebSocketGateway({ port: 0 })` — the documented "share the app's port"
  // signal — is not enough: the adapter's `httpServer` is only set when an adapter is constructed
  // WITH the application. Left to itself the gateway opens a SECOND server of its own, `/socket.io/`
  // is a 404 from Express, and a driver's tracking screen says "no network" forever while the log
  // shows nothing at all. This is the wiring the realtime API has never had.
  app.useWebSocketAdapter(new IoAdapter(app));

  app.setGlobalPrefix("v1");

  // Path-based versioning, not header-based: partners and the web clients both hit /v1, and a client
  // bug then fails loudly instead of silently hitting an unversioned route (docs/API-DESIGN.md §1).
  //
  // The validation pipe and the problem-details filter are NOT registered here. They are registered
  // as APP_PIPE / APP_FILTER providers in `app.module.ts`, and registering them again here used to
  // give the filter TWO instances: the first one wrote the problem document, the second one tried to
  // write a response to a Request that already had headers, and the client got a truncated 500 on a
  // perfectly good 404. One registration, one place, in the module.
  app.use(requestIdLogger());

  // Read the configuration BEFORE the proxy policy: how many hops may be trusted is a deployment
  // fact, and hard-coding 1 let any direct client choose its own `req.ip` with a forged
  // X-Forwarded-For — which is the key of the public trip route's per-address budget. Defaults to 0;
  // a deployment behind one nginx sets TRUST_PROXY=1.
  const env = readConfig(app);
  app.set("trust proxy", env.TRUST_PROXY);

  // The same allowlist for HTTP and for the socket gateway (docs/SECURITY.md §3, CORS): a second copy
  // of this rule is how one surface ends up reflecting an origin the other refuses.
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      // A request with no Origin header is not a browser: curl, the mobile provider app, and a
      // server-to-server partner call all arrive without one, and the bearer token is what
      // authenticates them.
      if (origin === undefined || allowedSocketOrigins().includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  });

  // The socket gateway authenticates every connection itself, in `handleConnection`, with the same
  // token and identity store the REST guard uses (ADR-0007): a connection without one is dropped
  // before it can join any room at all.

  const port = env.PORT;
  await app.listen(port);

  logger.log(`RoadHelp DZ API listening on ${env.API_PUBLIC_URL}`);
  logger.log(
    "Swagger is a Phase 1 addition (docs/KNOWN-LIMITS.md KL-15); openapi.yaml is the contract today.",
  );
}

/**
 * `--check` for the container healthcheck: start the module graph, confirm the configuration parses,
 * then exit. It does not open a port, so a misconfigured deployment cannot hang a healthcheck.
 */
async function check(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  const env = readConfig(app);
  const environment = env.NODE_ENV;
  // Written directly rather than through Logger, which buffers until the app is ready and drops the
  // buffer when the process exits first (the same trap the worker's banner documents). A healthcheck
  // whose success output is invisible is a healthcheck nobody can trust.
  process.stdout.write(`api check: configuration parsed (NODE_ENV=${String(environment)})
`);
  await app.close();
  // The module graph opens connections that keep the event loop alive by design — the dispatch queue
  // producer holds a Redis connection, exactly as the worker does — so a healthcheck exits explicitly
  // rather than waiting for them to time out. It exits only AFTER the configuration was validated
  // and the context closed, so a failure still reports itself first.
  process.exit(0);
}

/**
 * The slice of a Nest container this file needs: one lookup, and it is enough to bridge from both an
 * application and an application context.
 */
interface ConfigurableContainer {
  get(token: string, options: { strict: boolean }): unknown;
}

/**
 * Read the typed configuration out of a Nest container.
 *
 * `app.get` resolves to a loosely-typed value at the boundary (Nest cannot know what a string token
 * produces), so the single assertion lives here and the rest of the file works with a real `Env`
 * rather than an `any` that propagates.
 */
function readConfig(container: ConfigurableContainer): Env {
  return container.get(ENV_TOKEN, { strict: false }) as Env;
}

const mode = process.argv.includes("--check") ? "check" : "serve";

void (async () => {
  try {
    if (mode === "check") await check();
    else await bootstrap();
  } catch (error) {
    new Logger("Bootstrap").error(
      `the API refused to start: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
})();
