/**
 * Worker bootstrap.
 *
 * The worker is not a request server: it is a consumer. Its jobs are to fail loudly when it cannot
 * reach the queue, and to serve each queue once the processor for it exists (Phase 2+).
 *
 * `--check` validates the configuration and exits without connecting, so a container healthcheck can
 * use it without opening a connection that a misconfigured deployment would leave hanging.
 *
 * Three things this file had wrong and now gets right, each found by running the real container:
 *
 *  1. `serve()` used to return as soon as the application context was created. Nest's context opens
 *     handles only if something inside it does, so the worker exited 0 within a second of starting
 *     and Docker restarted it forever — a "healthy looking" restart loop. In Phase 2 the BullMQ
 *     workers opened by `QueueRegistry.onModuleInit` hold the connections that do this job, so the
 *     keep-alive timer is gone: a fake handle keeping the process alive is exactly the illusion
 *     AGENTS.md §2.2 bans.
 *  2. A `process.on(...)` listener does NOT keep Node alive: only a ref'd handle does. Awaiting a
 *     promise resolved by a signal handler is not enough on its own, so the signal handler also
 *     resolves the promise that `serve()` is awaiting — which is now the ONLY thing holding the
 *     event loop open once the workers are closed.
 *  3. The startup banner used Nest's Logger, which buffers until the app is ready and drops the buffer
 *     when the process ends first. It is written directly, so an operator always sees it. The same
 *     argument applies to the whole module graph: `bufferLogs: false` is what makes the registry's
 *     "queue: serving" lines actually appear, instead of a worker that is provably consuming nothing
 *     while its log says only "started" — which is exactly how a stale-worker deployment looked
 *     healthy for two days.
 */

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { WorkerModule } from "./worker.module.js";

async function check(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: false });
  await app.close();
}

async function serve(): Promise<void> {
  const logger = new Logger("Worker");
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: false });

  process.stdout.write("roadhelp-worker: started\n");
  logger.log(
    "Serving the dispatch and offer-expiry queues (ROADMAP Phase 2); the retention, webhook and " +
      "heatmap queues stay idle until their phase lands.",
  );

  await new Promise<void>((resolve) => {
    const shutdown = (signal: string): void => {
      process.stdout.write(`roadhelp-worker: received ${signal}, shutting down\n`);
      resolve();
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  });

  await app.close();
}

/** Write to stderr unconditionally: this is the path taken when nothing else works. */
function fatal(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error && error.stack !== undefined ? `\n${error.stack}` : "";
  process.stderr.write(`roadhelp-worker: refusing to start: ${message}${stack}\n`);
}

void (async () => {
  try {
    if (process.argv.includes("--check")) await check();
    else await serve();
  } catch (error) {
    fatal(error);
    process.exitCode = 1;
  }
})();
