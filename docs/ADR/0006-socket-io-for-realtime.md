# ADR-0006: Socket.IO for realtime; webhooks for partners

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Live provider tracking needs server→client pushes. Offer pushes need low latency. Partners need
durable, replayable event delivery. Public API consumers also need the ability to receive status events.

## Options

1. **WebSocket (raw `ws`)** — minimal, but we would implement rooms, reconnection and fallback.
2. **Socket.IO** — rooms, automatic reconnection, and a long-polling fallback that matters on Algerian
   3G. Widely used.
3. **SSE** — simpler, HTTP-only, auto-reconnecting, but one-directional (server→client), so provider
   location ingest would still need HTTP POSTs.

## Decision

**Socket.IO** for first-party app clients (customer PWA, provider app, admin), backed by the Redis
adapter so every API/worker instance shares rooms.

Partner delivery is **webhooks signed with HMAC**, with retries, backoff, and a delivery log in the
database. SSE for partners is explicitly a _future_ option and is not built in v1.

## Consequences

- Socket.IO adds a protocol layer, but the reconnection + fallback behaviour is worth it on weak
  networks (a stated product requirement).
- Provider location ingest is a normal `POST` with throttling, which keeps the write path boring.
- Webhooks are at-least-once: consumers must deduplicate by event id. Documented in
  `docs/API-DESIGN.md` §Webhooks.
- If Socket.IO must be replaced, it is contained in one gateway module.
