/**
 * Worker bootstrap.
 *
 * The worker is not a request server: it is a consumer. Its only job is to fail loudly when it cannot
 * reach the queue, and to serve each queue once the processor for it exists (Phase 2+).
 *
 * `--check` validates the configuration and exits without connecting, so a container healthcheck can
 * use it without opening a connection that a misconfigured deployment would leave hanging.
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
  logger.log("RoadHelp DZ worker started");
  logger.log(
    "Queues are declared in src/jobs/job-names.ts; the processors that serve them are fail-loud " +
      "placeholders until their phase lands (AGENTS.md §2.2).",
  );

  // Keep the process alive. Phase 2 replaces this with real BullMQ workers.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void app.close().then(() => process.exit(0));
    });
  }
}

void (async () => {
  try {
    if (process.argv.includes("--check")) await check();
    else await serve();
  } catch (error) {
    new Logger("Worker").error(
      `the worker refused to start: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
})();
