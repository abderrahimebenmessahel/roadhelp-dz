/**
 * The document storage port (AGENTS.md §5, docs/ADR/0008: integrations sit behind ports).
 *
 * Provider documents — a national ID, a driving licence, a vehicle registration, an insurance
 * contract — are identity-theft material (docs/SECURITY.md §1). Two rules follow, and both live in
 * this interface rather than in each adapter:
 *
 *  1. **Keys, never bytes, are stored in the database** (docs/DATA-MODEL.md §4). Everything the
 *     application keeps is an object key.
 *  2. **Access is by short-lived pre-signed URL, bound to the administrator who asked** (SECURITY §3:
 *     "MinIO objects are private; access is via short-lived pre-signed URLs bound to the admin who
 *     requested them"). There is no public URL in the interface, because there is no public document.
 */

/** A pre-signed upload target. The client PUTs the bytes straight to MinIO. */
export interface PresignedUpload {
  readonly objectKey: string;
  readonly url: string;
  /** When the URL stops working. The storage layer's clock, because it is a property of the URL. */
  readonly expiresAt: Date;
}

/** A pre-signed download, minted for one administrator's one request. */
export interface PresignedDownload {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface DocumentStorage {
  createPresignedUpload(objectKey: string): Promise<PresignedUpload>;
  createPresignedDownload(objectKey: string): Promise<PresignedDownload>;
  /** The server-side put, used by the tests and by an importer that holds the bytes. */
  putObject(objectKey: string, body: Buffer, contentType: string): Promise<void>;
}

/** The Nest injection token for the storage port. Tests substitute `RecordingDocumentStorage`. */
export const DOCUMENT_STORAGE = Symbol("DOCUMENT_STORAGE");

/**
 * The object key a provider's document is stored under.
 *
 * The provider id is part of the key on purpose: it makes an object-level authorization check a
 * string comparison (`submitDocument` verifies the key it is given names THAT provider), so a client
 * cannot pass another provider's key and have the platform record it against itself.
 */
export function documentObjectKey(
  providerId: string,
  requirementId: string,
  documentId: string,
): string {
  return `provider-documents/${providerId}/${requirementId}/${documentId}`;
}
