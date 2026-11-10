/**
 * The MinIO adapter for provider documents (AGENTS.md §5, docs/ADR/0008).
 *
 * The rule it exists to honour: **when the configured storage is unavailable, fail loudly**. There is
 * no filesystem fallback, no "write it to /tmp for now", no silent degradation — a document saved
 * somewhere the rest of the system cannot read is a document the platform will later claim to have
 * reviewed, which is exactly the assertion the platform is not allowed to make
 * (docs/LEGAL-CHECKLIST.md §3).
 *
 * MinIO is NOT running on this machine and cannot be pulled from this network
 * (docs/KNOWN-LIMITS.md KL-21), so this adapter has never talked to a live MinIO. It is exercised
 * against (a) a configuration that is missing its variables, which must refuse to construct, and
 * (b) an endpoint that refuses the connection, which must surface as `integration_unavailable` —
 * both asserted in `minio-document-storage.spec.ts`. The happy path is integration-tested against
 * `RecordingDocumentStorage` instead, because a MinIO container is not available (KL-21).
 */

import { DomainError, IntegrationNotConfiguredError } from "@roadhelp/shared";
import { Client, type ClientOptions } from "minio";
import type { DocumentStorage, PresignedDownload, PresignedUpload } from "./document-storage.js";

/** The configuration this adapter needs, all of it from the environment. */
export interface MinioConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly forcePathStyle: boolean;
  readonly presignTtlSeconds: number;
}

/** The environment variables, in the order a failure should list them. */
export const MINIO_ENV_VARIABLES = [
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
  "S3_FORCE_PATH_STYLE",
  "S3_PRESIGN_TTL_SECONDS",
] as const;

export type MinioEnv = Partial<Record<(typeof MINIO_ENV_VARIABLES)[number], string | undefined>>;

/**
 * Read the MinIO configuration out of an environment record.
 *
 * A missing or blank variable is a configuration error, not a default to invent: `IntegrationNotConfiguredError`
 * names every missing variable at once so a fresh clone is not a one-typo-per-boot guessing game
 * (the same reason `buildConfig` lists all problems at once).
 */
export function parseMinioConfig(env: MinioEnv): MinioConfig {
  const missing = MINIO_ENV_VARIABLES.filter((name) => {
    const value = env[name];
    return typeof value !== "string" || value.trim().length === 0;
  });
  if (missing.length > 0) {
    throw new IntegrationNotConfiguredError("minio", missing);
  }

  const endpoint = (env.S3_ENDPOINT ?? "").trim();
  try {
    // Validated here so a deployment gets the same loud failure whether it constructs the client or
    // not: an unparseable endpoint would otherwise surface as a connection error much later.
    new URL(endpoint);
  } catch {
    throw new IntegrationNotConfiguredError("minio", ["S3_ENDPOINT (not a valid URL)"]);
  }
  const ttl = Number.parseInt((env.S3_PRESIGN_TTL_SECONDS ?? "").trim(), 10);
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new IntegrationNotConfiguredError("minio", [
      "S3_PRESIGN_TTL_SECONDS (not a positive integer)",
    ]);
  }

  return {
    endpoint,
    region: (env.S3_REGION ?? "").trim(),
    bucket: (env.S3_BUCKET ?? "").trim(),
    accessKey: (env.S3_ACCESS_KEY ?? "").trim(),
    secretKey: (env.S3_SECRET_KEY ?? "").trim(),
    // Path-style is what a plain `http://localhost:9000` endpoint needs; vhost-style is the default
    // for real S3. The variable exists so the choice is a deployment's, not the code's.
    forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? "").trim() === "true",
    presignTtlSeconds: ttl,
  };
}

/** Split a configured endpoint into the pieces the minio client wants. */
function clientOptions(config: MinioConfig): ClientOptions {
  const url = new URL(config.endpoint);
  return {
    endPoint: url.hostname,
    port:
      url.port.length > 0 ? Number.parseInt(url.port, 10) : url.protocol === "https:" ? 443 : 80,
    useSSL: url.protocol === "https:",
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    region: config.region,
    pathStyle: config.forcePathStyle,
  };
}

export class MinioDocumentStorage implements DocumentStorage {
  private readonly client: Client;

  /**
   * @param config the parsed environment configuration.
   * @param client an already-built client. Supplied by the tests (an endpoint that refuses the
   *   connection proves the fail-loudly path); omitted in production, where it is built here.
   */
  constructor(
    private readonly config: MinioConfig,
    client?: Client,
  ) {
    this.client = client ?? new Client(clientOptions(config));
  }

  async createPresignedUpload(objectKey: string): Promise<PresignedUpload> {
    const url = await this.call("presignedPutObject", () =>
      this.client.presignedPutObject(this.config.bucket, objectKey, this.config.presignTtlSeconds),
    );
    return { objectKey, url, expiresAt: this.expiry() };
  }

  async createPresignedDownload(objectKey: string): Promise<PresignedDownload> {
    const url = await this.call("presignedGetObject", () =>
      this.client.presignedGetObject(this.config.bucket, objectKey, this.config.presignTtlSeconds),
    );
    return { url, expiresAt: this.expiry() };
  }

  async putObject(objectKey: string, body: Buffer, contentType: string): Promise<void> {
    await this.call("putObject", () =>
      this.client.putObject(this.config.bucket, objectKey, body, body.length, {
        "Content-Type": contentType,
      }),
    );
  }

  private expiry(): Date {
    return new Date(Date.now() + this.config.presignTtlSeconds * 1000);
  }

  /**
   * Every storage call goes through here, so a MinIO that is down produces ONE error and not a
   * different one per method. The code is `integration_unavailable`, which the problem-details filter
   * maps to 503 (docs/API-DESIGN.md §1): a dependency is unavailable, and the caller is told that and
   * not why — no endpoint, no bucket, no stack trace (AGENTS.md §2.8).
   */
  private async call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (cause) {
      throw new DomainError(
        "integration_unavailable",
        `the document storage is unreachable (${operation}); no document was read or written, and no ` +
          "local fallback was used",
        { operation, cause: cause instanceof Error ? cause.message : String(cause) },
      );
    }
  }
}
