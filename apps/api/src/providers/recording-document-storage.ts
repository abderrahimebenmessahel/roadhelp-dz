/**
 * The in-memory document storage, for tests and for a deployment with no MinIO.
 *
 * KL-21: the `minio/minio` image cannot be pulled from this machine's network, so no MinIO has ever
 * run here. Without this adapter the whole provider-verification flow would be untestable, and the
 * honest alternative — asserting against a live MinIO — is not available. So it is selected by
 * `DOCUMENT_STORAGE=memory`, it records what it was asked (the tests assert on that), and it is
 * explicit about what it is: bytes in a process, lost on restart, never what a production deployment
 * uses. A production deployment selects `minio`; the environment schema refuses anything else.
 */

import { randomUUID } from "node:crypto";
import type { DocumentStorage, PresignedDownload, PresignedUpload } from "./document-storage.js";

interface StoredObject {
  readonly body: Buffer;
  readonly contentType: string;
}

export class RecordingDocumentStorage implements DocumentStorage {
  private readonly objects = new Map<string, StoredObject>();
  /** Every pre-signed URL minted, in order, so a test can assert what was exposed and when. */
  readonly presigned: { operation: "upload" | "download"; objectKey: string; url: string }[] = [];

  createPresignedUpload(objectKey: string): Promise<PresignedUpload> {
    const url = `memory://upload/${objectKey}?ttl=1`;
    this.presigned.push({ operation: "upload", objectKey, url });
    return Promise.resolve({ objectKey, url, expiresAt: new Date(Date.now() + 60_000) });
  }

  createPresignedDownload(objectKey: string): Promise<PresignedDownload> {
    const url = `memory://download/${objectKey}`;
    this.presigned.push({ operation: "download", objectKey, url });
    return Promise.resolve({ url, expiresAt: new Date(Date.now() + 60_000) });
  }

  putObject(objectKey: string, body: Buffer, contentType: string): Promise<void> {
    this.objects.set(objectKey, { body: Buffer.from(body), contentType });
    return Promise.resolve();
  }

  /** The bytes an object holds, for a test that wants to prove what was stored. */
  read(objectKey: string): StoredObject | undefined {
    return this.objects.get(objectKey);
  }

  /** A synthetic key that was never uploaded: proves the storage layer is asked, not a real object. */
  static unuploadedKey(prefix: string): string {
    return `${prefix}/${randomUUID()}`;
  }
}
