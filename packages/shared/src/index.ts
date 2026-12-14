/**
 * @roadhelp/shared — the pure domain rules of RoadHelp DZ.
 *
 * Nothing in this package performs I/O, imports a framework, or reads the environment. That is a
 * deliberate constraint (ADR-0008, AGENTS.md §5): the rules that decide money and state are the ones
 * that must never depend on a database, a queue or a logger.
 *
 * If you find yourself wanting to add I/O here, the code belongs in an adapter instead.
 */

export * from "./types.js";
export * from "./errors.js";
export * from "./clock.js";
export * from "./phone.js";
export * from "./request-state-machine.js";
export * from "./tariff.js";
export * from "./dispatch.js";
export * from "./proposals.js";
export * from "./geo.js";
export * from "./diagnostic.js";
export * from "./i18n-keys.js";
export * from "./region.js";
