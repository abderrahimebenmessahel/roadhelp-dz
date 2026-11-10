/**
 * Tests for the document-storage port and its adapters.
 *
 * Two properties matter and both are asserted here:
 *
 *  1. **The configured adapter fails loudly.** Selecting `minio` with an incomplete configuration is
 *     an `IntegrationNotConfiguredError` naming every missing variable; it is NOT a silent fallback to
 *     the in-memory adapter (docs/ADR/0008, AGENTS.md §2.2).
 *  2. **An unreachable MinIO is an error, not a fallback.** The call surfaces as
 *     `integration_unavailable`, which the problem-details filter maps to 503. There is no filesystem
 *     path anywhere in this module to fall back to — that is the point of the port.
 *
 * KL-21: no MinIO image can be pulled on this machine, so the happy path against a live MinIO is not
 * verifiable here and is recorded as such. What IS verified is that the failure modes are loud.
 */

import { describe, expect, it } from "vitest";
import { Client } from "minio";
import { DomainError, IntegrationNotConfiguredError } from "@roadhelp/shared";
import { documentObjectKey } from "./document-storage.js";
import { MinioDocumentStorage, parseMinioConfig } from "./minio-document-storage.js";
import { createDocumentStorage, parseDocumentStorageKind } from "./create-document-storage.js";
import { RecordingDocumentStorage } from "./recording-document-storage.js";

const COMPLETE_ENV = {
  S3_ENDPOINT: "http://localhost:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: "roadhelp-documents",
  S3_ACCESS_KEY: "roadhelp",
  S3_SECRET_KEY: "change-me-local-only",
  S3_FORCE_PATH_STYLE: "true",
  S3_PRESIGN_TTL_SECONDS: "300",
};

describe("parseMinioConfig", () => {
  it("parses a complete configuration, including the endpoint's port and scheme", () => {
    const config = parseMinioConfig(COMPLETE_ENV);
    expect(config).toEqual({
      endpoint: "http://localhost:9000",
      region: "us-east-1",
      bucket: "roadhelp-documents",
      accessKey: "roadhelp",
      secretKey: "change-me-local-only",
      forcePathStyle: true,
      presignTtlSeconds: 300,
    });
  });

  it("names EVERY missing variable at once, rather than one per boot", () => {
    let error: IntegrationNotConfiguredError | undefined;
    try {
      parseMinioConfig({ S3_ENDPOINT: "http://localhost:9000" });
    } catch (cause) {
      error = cause as IntegrationNotConfiguredError;
    }
    expect(error).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(error?.details["missingVariables"]).toEqual([
      "S3_REGION",
      "S3_BUCKET",
      "S3_ACCESS_KEY",
      "S3_SECRET_KEY",
      "S3_FORCE_PATH_STYLE",
      "S3_PRESIGN_TTL_SECONDS",
    ]);
  });

  it("refuses an endpoint that is not a URL", () => {
    expect(() => parseMinioConfig({ ...COMPLETE_ENV, S3_ENDPOINT: "localhost" })).toThrow(
      IntegrationNotConfiguredError,
    );
  });

  it("refuses a pre-sign TTL that is not a positive integer", () => {
    expect(() => parseMinioConfig({ ...COMPLETE_ENV, S3_PRESIGN_TTL_SECONDS: "0" })).toThrow(
      /not a positive integer/,
    );
  });
});

describe("createDocumentStorage", () => {
  it("selects the in-memory recorder for the default configuration", () => {
    expect(createDocumentStorage({})).toBeInstanceOf(RecordingDocumentStorage);
    expect(parseDocumentStorageKind(undefined)).toBe("memory");
    expect(parseDocumentStorageKind("memory")).toBe("memory");
  });

  it("selects MinIO when the configuration says so", () => {
    expect(createDocumentStorage({ ...COMPLETE_ENV, DOCUMENT_STORAGE: "minio" })).toBeInstanceOf(
      MinioDocumentStorage,
    );
  });

  it("refuses to fall back to memory when minio is selected but unconfigured", () => {
    // The failure mode this guards: a deployment that believes it has durable storage and does not.
    expect(() => createDocumentStorage({ DOCUMENT_STORAGE: "minio" })).toThrow(
      IntegrationNotConfiguredError,
    );
  });

  it("refuses an adapter it does not know", () => {
    expect(() => createDocumentStorage({ DOCUMENT_STORAGE: "filesystem" })).toThrow(
      IntegrationNotConfiguredError,
    );
  });
});

describe("documentObjectKey", () => {
  it("names the provider, so a key can be authorized by comparison", () => {
    const key = documentObjectKey("provider-1", "req-1", "doc-1");
    expect(key).toBe("provider-documents/provider-1/req-1/doc-1");
    // Which provider it belongs to is the authorization check, not decoration.
    expect(key.startsWith(documentObjectKey("provider-2", "req-1", ""))).toBe(false);
  });
});

describe("MinioDocumentStorage against an unreachable endpoint", () => {
  // Port 1 on loopback refuses a connection immediately and deterministically: it is the "MinIO is
  // down" case without depending on a network timeout or on a container that cannot be pulled (KL-21).
  const deadClient = new Client({
    endPoint: "127.0.0.1",
    port: 1,
    useSSL: false,
    accessKey: "roadhelp",
    secretKey: "change-me-local-only",
    region: "us-east-1",
  });
  const storage = new MinioDocumentStorage(parseMinioConfig(COMPLETE_ENV), deadClient);

  it("surfaces `integration_unavailable` on a write, with no filesystem fallback", async () => {
    const error = await storage
      .putObject("provider-documents/provider-1/req-1/doc-1", Buffer.from("bytes"), "image/jpeg")
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("integration_unavailable");
    // The message names the operation and nothing internal (no endpoint, no stack).
    expect((error as DomainError).message).toMatch(/no local fallback was used/);
    expect((error as DomainError).message).not.toContain("9000");
  });

  it("mints URLs locally, so signing succeeds while MinIO is down and the failure is at the transfer", async () => {
    // A pre-signed URL is signature arithmetic over a key: it needs no network, so it succeeds even
    // when nothing is listening. That is worth asserting, because it is where a naive test would
    // wrongly expect the failure to appear — the honest answer is that our side fails at the first
    // real transfer, and the CLIENT fails when it uses a URL that points at nothing.
    const upload = await storage.createPresignedUpload("provider-documents/provider-1/req-1/doc-1");
    const download = await storage.createPresignedDownload(
      "provider-documents/provider-1/req-1/doc-1",
    );

    expect(upload.url).toContain("provider-documents/provider-1/req-1/doc-1");
    expect(download.url).toContain("provider-documents/provider-1/req-1/doc-1");
    expect(upload.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("RecordingDocumentStorage", () => {
  it("records what it was asked, and hands the bytes back for a test to inspect", async () => {
    const storage = new RecordingDocumentStorage();

    const upload = await storage.createPresignedUpload("k/1");
    await storage.putObject("k/1", Buffer.from("document bytes"), "image/jpeg");
    const download = await storage.createPresignedDownload("k/1");

    expect(upload.url).toContain("k/1");
    expect(download.url).toContain("k/1");
    expect(storage.read("k/1")?.body.toString()).toBe("document bytes");
    expect(storage.presigned.map((entry) => entry.operation)).toEqual(["upload", "download"]);
  });
});
