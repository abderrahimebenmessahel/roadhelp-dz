/**
 * The providers module: the configurable document verification.
 *
 * It needs the database, the audit log, a clock, and one document storage adapter — selected by
 * `DOCUMENT_STORAGE` and failing loudly when the selected one is not configured (docs/ADR/0008,
 * docs/KNOWN-LIMITS.md KL-21). The storage provider is built from the typed environment, which the
 * application module makes available globally.
 */

import { Module } from "@nestjs/common";
import { createDatabase, DATABASE } from "../db/database.js";
import { AuditLogService } from "../audit/audit-log.service.js";
import { systemClockProvider } from "../audit/clock.js";
import { DOCUMENT_STORAGE } from "./document-storage.js";
import { createDocumentStorage } from "./create-document-storage.js";
import { ProvidersController } from "./providers.controller.js";
import { ProvidersAdminController } from "./providers-admin.controller.js";
import { ProvidersService } from "./providers.service.js";
import { PROVIDER_STORE } from "./providers.store.js";
import { PostgresProviderStore } from "./providers.store.postgres.js";
import type { Env } from "../config/env.schema.js";

@Module({
  controllers: [ProvidersController, ProvidersAdminController],
  providers: [
    { provide: DATABASE, useFactory: (): ReturnType<typeof createDatabase> => createDatabase() },
    AuditLogService,
    systemClockProvider,
    {
      provide: PROVIDER_STORE,
      inject: [DATABASE],
      useFactory: (db: ReturnType<typeof createDatabase>): PostgresProviderStore =>
        new PostgresProviderStore(db),
    },
    // The adapter is chosen by configuration, not by code: `minio` needs its S3_* variables and
    // refuses to start without them; `memory` is the in-memory recorder used by the tests and by a
    // machine that cannot pull the MinIO image (KL-21).
    {
      provide: DOCUMENT_STORAGE,
      // The string token, not the imported symbol: importing `ENV_TOKEN` from app.module would make
      // this module and the application module import each other, which `import-x/no-cycle` refuses.
      // It is the same token app.module registers (see its `ENV_TOKEN` constant).
      inject: ["ENV"],
      useFactory: (env: Env): ReturnType<typeof createDocumentStorage> =>
        createDocumentStorage({
          DOCUMENT_STORAGE: env.DOCUMENT_STORAGE,
          S3_ENDPOINT: env.S3_ENDPOINT,
          S3_REGION: env.S3_REGION,
          S3_BUCKET: env.S3_BUCKET,
          S3_ACCESS_KEY: env.S3_ACCESS_KEY,
          S3_SECRET_KEY: env.S3_SECRET_KEY,
          S3_FORCE_PATH_STYLE: env.S3_FORCE_PATH_STYLE,
          // The schema coerces this to a number; the adapter parses it back, so hand it over as text.
          S3_PRESIGN_TTL_SECONDS: String(env.S3_PRESIGN_TTL_SECONDS),
        }),
    },
    ProvidersService,
  ],
  // AuditLogService is exported for the admin module: the Phase 5 actions write to the SAME trail,
  // through the SAME instance, rather than opening a second database handle to append one row.
  exports: [ProvidersService, PROVIDER_STORE, AuditLogService],
})
export class ProvidersModule {}
