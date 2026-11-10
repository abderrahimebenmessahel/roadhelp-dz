/**
 * The community directory module.
 *
 * A self-contained module: import it (the application module wires it) and it needs nothing but the
 * database. It exports `DirectoryService` so a later request-creation flow can point a destination at
 * a directory entry (docs/API-DESIGN.md §3) without reaching into its internals.
 */

import { Module } from "@nestjs/common";
import { createDatabase, DATABASE } from "../db/database.js";
import { AuditLogService } from "../audit/audit-log.service.js";
import { systemClockProvider } from "../audit/clock.js";
import { DirectoryAdminController, DirectoryController } from "./directory.controller.js";
import { DirectoryService } from "./directory.service.js";
import { DIRECTORY_STORE } from "./directory.store.js";
import { PostgresDirectoryStore } from "./directory.store.postgres.js";

@Module({
  controllers: [DirectoryController, DirectoryAdminController],
  providers: [
    // The database is opened here, from the environment, and nowhere else (docs/ADR/0008). Tests
    // override this one provider with a testcontainer's instance.
    { provide: DATABASE, useFactory: (): ReturnType<typeof createDatabase> => createDatabase() },
    // Append-only (docs/DATA-MODEL.md §10): one method, no update, no delete.
    AuditLogService,
    systemClockProvider,
    {
      provide: DIRECTORY_STORE,
      inject: [DATABASE],
      useFactory: (db: ReturnType<typeof createDatabase>): PostgresDirectoryStore =>
        new PostgresDirectoryStore(db),
    },
    DirectoryService,
  ],
  exports: [DirectoryService, DIRECTORY_STORE],
})
export class DirectoryModule {}
