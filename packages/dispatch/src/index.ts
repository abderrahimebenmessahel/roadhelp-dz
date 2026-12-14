/**
 * @roadhelp/dispatch — the dispatch engine, framework-free.
 *
 * The API and the worker both run this code. They must: the API accepts an offer, the worker expires
 * one and starts the next round, and a second copy of either rule is a second place for the rule to
 * be wrong (AGENTS.md §2: evidence over claims — one implementation, one set of tests).
 */

export * from "./routing.js";
export * from "./request-state-machine.js";
export * from "./dispatch.service.js";
export * from "./acceptance.service.js";
export * from "./proposal.service.js";
export * from "./idempotency.service.js";
export * from "./queues.js";
