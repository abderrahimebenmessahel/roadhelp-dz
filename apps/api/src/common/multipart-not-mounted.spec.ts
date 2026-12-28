/**
 * Multipart parsing is not on the API's or the worker's execute path, and this test keeps it so.
 *
 * `multer` sits in the production dependency closure of both processes because
 * `@nestjs/platform-express` requires it, and it collects denial-of-service advisories
 * (docs/DEPENDENCY-ALERTS.md). Nest mounts it ONLY through a file-upload interceptor or
 * `MulterModule`, and this repository has neither by design: provider documents go straight from the
 * client to object storage through a pre-signed URL (`providers/document-storage.ts`), so no request
 * body is ever parsed as multipart. The dependency-alert triage relies on that fact.
 *
 * If this test fails, a multipart route was added. Upgrade multer past the patched releases and
 * reopen the question in docs/DEPENDENCY-ALERTS.md BEFORE deleting this guard.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOTS = {
  api: join(HERE, ".."),
  worker: join(HERE, "..", "..", "..", "worker", "src"),
} as const;

/** Everything that makes Nest register multer's multipart middleware on a route. */
const MOUNTS_MULTIPART =
  /\b(?:FileInterceptor|FilesInterceptor|AnyFilesInterceptor|FileFieldsInterceptor|UploadedFiles?|MulterModule)\b|["']multer["']/;

function productionSources(root: string): string[] {
  return readdirSync(root, { withFileTypes: true, recursive: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts"),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

function isComment(line: string): boolean {
  const text = line.trim();
  return text.startsWith("//") || text.startsWith("*") || text.startsWith("/*");
}

describe("multipart parsing is not mounted", () => {
  for (const [process, root] of Object.entries(SOURCE_ROOTS)) {
    it(`the ${process} registers no multer interceptor`, () => {
      const files = productionSources(root);
      expect(files.length, `no TypeScript sources found under ${root}`).toBeGreaterThan(0);

      const offences = files.flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => !isComment(line) && MOUNTS_MULTIPART.test(line))
          .map((line) => `${file}: ${line.trim()}`),
      );

      expect(offences).toEqual([]);
    });
  }
});
