/**
 * The storage adapter factory (docs/ADR/0008: every integration is selected by an env variable).
 *
 * `DOCUMENT_STORAGE=memory|minio`. The default is `memory` — and that default is only honest because
 * MinIO cannot be pulled on this machine (docs/KNOWN-LIMITS.md KL-21) and no document has ever been
 * stored. A production deployment must set `minio` explicitly: the environment schema refuses to let
 * `NODE_ENV=production` boot with the in-memory adapter, because a deployment that silently loses
 * every uploaded ID document on restart is worse than one that refuses to start (AGENTS.md §2.2).
 */

import { IntegrationNotConfiguredError } from "@roadhelp/shared";
import type { DocumentStorage } from "./document-storage.js";
import { MinioDocumentStorage, parseMinioConfig } from "./minio-document-storage.js";
import { RecordingDocumentStorage } from "./recording-document-storage.js";

export type DocumentStorageKind = "memory" | "minio";

export interface DocumentStorageEnv {
  readonly DOCUMENT_STORAGE?: string | undefined;
  readonly S3_ENDPOINT?: string | undefined;
  readonly S3_REGION?: string | undefined;
  readonly S3_BUCKET?: string | undefined;
  readonly S3_ACCESS_KEY?: string | undefined;
  readonly S3_SECRET_KEY?: string | undefined;
  readonly S3_FORCE_PATH_STYLE?: string | undefined;
  readonly S3_PRESIGN_TTL_SECONDS?: string | undefined;
}

export function parseDocumentStorageKind(raw: string | undefined): DocumentStorageKind {
  const value = (raw ?? "").trim();
  if (value.length === 0) return "memory";
  if (value === "memory" || value === "minio") return value;
  throw new IntegrationNotConfiguredError("document-storage", [
    `DOCUMENT_STORAGE must be "memory" or "minio", received "${raw}"`,
  ]);
}

/**
 * Build the configured adapter.
 *
 * Selecting `minio` with an incomplete S3 configuration fails loudly, listing the missing variables —
 * it does not fall back to memory, because a deployment that thinks it has durable storage and does
 * not is the failure mode this whole file exists to prevent.
 */
export function createDocumentStorage(env: DocumentStorageEnv): DocumentStorage {
  const kind = parseDocumentStorageKind(env.DOCUMENT_STORAGE);
  if (kind === "memory") {
    return new RecordingDocumentStorage();
  }
  return new MinioDocumentStorage(parseMinioConfig(env));
}
