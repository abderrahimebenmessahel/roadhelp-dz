/**
 * The tokens the dispatch module injects.
 *
 * Explicit string tokens everywhere, for the reason documented in the tariff module: the dev server
 * runs through esbuild, which emits no `design:paramtypes`, so a class-typed parameter resolves to
 * `undefined` and the service dies with a confusing error at the first query.
 */

export const DISPATCH_SERVICE = "DISPATCH_SERVICE";
export const ACCEPTANCE_SERVICE = "ACCEPTANCE_SERVICE";
export const IDEMPOTENCY_SERVICE = "IDEMPOTENCY_SERVICE";
export const PROPOSAL_SERVICE = "PROPOSAL_SERVICE";
export const REQUEST_STATE_MACHINE = "REQUEST_STATE_MACHINE";
/** The port the API uses to hand work to the worker (ADR: slow work never happens in a request). */
export const DISPATCH_QUEUE = "DISPATCH_QUEUE";
