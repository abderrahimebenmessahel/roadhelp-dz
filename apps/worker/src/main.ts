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
 *     and Docker restarted it forever — a "healthy looking" restart loop. It now holds a ref'd timer
 *     until a signal arrives.
 *  2. A `process.on(...)` listener does NOT keep Node alive: only a ref'd handle does. Awaiting a
 *     promise resolved by a signal handler is not enough on its own, so the signal handler also
 *     clears the keep-alive timer that is doing the holding.
 *  3. The startup banner used Nest's Logger, which buffers until the app is ready and drops the buffer
 *     when the process ends first. It is written directly, so an operator always sees it.
 */

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { WorkerModule } from "./worker.module.js";

async function check(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
  await app.close();
}

async function serve(): Promise<void> {
  const logger = new Logger("Worker");
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });

  process.stdout.write("roadhelp-worker: started\n");
  logger.log(
    "Queues are declared in src/jobs/job-names.ts; the processors that serve them are fail-loud " +
      "placeholders until their phase lands (AGENTS.md §2.2).",
  );

  // Phase 2 replaces this with real BullMQ workers, whose open connections do this job. Until then a
  // ref'd timer is what keeps the event loop — and therefore the container — alive.
  const keepAlive = setInterval(() => undefined, 60_000);

  await new Promise<void>((resolve) => {
    const shutdown = (signal: string): void => {
      clearInterval(keepAlive);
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
