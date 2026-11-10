/**
 * The node-pg-migrate DSL surface these migrations use.
 *
 * `node-pg-migrate` ships TypeScript types, but they are resolved against the ESM program, so the
 * CommonJS migration files (which the tool runs directly) see `pgm` as `any` — and an `any` DSL is
 * exactly how a typo in a column name becomes a runtime migration failure instead of a compile error.
 *
 * This declaration covers the operations all seven migrations use. It is deliberately a subset: a
 * DSL-wide re-export would be a copy of the upstream types to keep in sync, so this file states what
 * the repository actually does and fails at compile time when it does more.
 */

declare interface MigrationBuilder {
  createExtension(name: string, options?: { ifNotExists?: boolean }): void;
  dropExtension(name: string, options?: { ifExists?: boolean }): void;
  createTable(name: string, columns: Record<string, ColumnOptions>): void;
  dropTable(name: string, options?: { ifExists?: boolean }): void;
  addColumns(table: string, columns: Record<string, ColumnOptions>): void;
  dropColumns(table: string, columns: readonly string[]): void;
  createIndex(table: string, columns: readonly string[], options?: IndexOptions): void;
  dropIndex(table: string, columns: readonly string[], options?: IndexOptions): void;
  createType(name: string, values: readonly string[]): void;
  dropType(name: string, options?: { ifExists?: boolean }): void;
  addConstraint(table: string, name: string, constraint: ConstraintOptions): void;
  dropConstraint(table: string, name: string, options?: { ifExists?: boolean }): void;
  renameTable(from: string, to: string): void;
  sql(statement: string): void;
  func(signature: string): string;
}

declare interface ColumnOptions {
  type: string;
  primaryKey?: boolean;
  notNull?: boolean;
  unique?: boolean;
  default?: unknown;
  references?: string;
  onDelete?: string;
  check?: string;
}

declare interface IndexOptions {
  name?: string;
  unique?: boolean;
  where?: string;
  ifNotExists?: boolean;
}

declare interface ConstraintOptions {
  check?: string;
  unique?: readonly string[];
  exclude?: string;
  foreignKey?: {
    columns: readonly string[];
    references: { name: string; columns: readonly string[] };
  };
}

declare interface PgTypeSet {
  setTypeParser(oid: number, parser: (value: unknown) => unknown): void;
}

/**
 * The CommonJS export surface node-pg-migrate calls.
 *
 * Declaring `exports` is what types the `pgm` parameter in every migration's `exports.up = (pgm) =>`.
 * Without it, `pgm` is `any` and an unsafe-call rule fires on every DSL call.
 */
declare interface MigrationExports {
  up(pgm: MigrationBuilder): void;
  down(pgm: MigrationBuilder): void;
}

declare const exports: MigrationExports;
declare const module: { exports: MigrationExports };
