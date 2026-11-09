# Integrations — RoadHelp DZ (نجدة الطريق)

- **Status**: Draft for approval (Phase 0)
- **Date**: 2026-11-09
- **Owner**: Founding engineering team
- **Companion to**: `AGENTS.md` §5 (ports/adapters behind env config), `docs/ARCHITECTURE.md` §1,
  `docs/SECURITY.md` (secret handling), `docs/KNOWN-LIMITS.md` (the dated list of the unverified).

An integration is **not** done when its code compiles. It is done when: the port exists as a
TypeScript interface, at least one real adapter implements it behind env config, a contract test
replays recorded HTTP fixtures, and the VERIFIED column below tells the truth with a date.

---

## 1. The port/adapter pattern

Ports live in `apps/api/src/integrations/ports/`, adapters in
`apps/api/src/integrations/adapters/`, and the DI binding sits in the module that consumes the
capability.

```ts
// apps/api/src/integrations/ports/sms.port.ts
export interface SmsSender {
  send(input: { to: E164; body: string; idempotencyKey: string }): Promise<SmsSendResult>;
}
```

Rules:

1. **One interface per capability, not per provider.** `SmsSender`, `OtpSender`, `EmailSender`,
   `PushSender`, `PaymentGateway`, `ObjectStore`, `Geocoder`, `Router`, `WebhookDispatcher`.
2. **Adapter selection is env-only**: `SMS_DRIVER=twilio|generic-http|log`,
   `GEOCODER_DRIVER=nominatim`, `STORAGE_DRIVER=minio|s3`, `PAYMENT_DRIVER=` (empty = disabled).
   Boot validates env with Zod and **fails loudly** on an unknown name or an illegal combination
   (for example `PAYMENT_DRIVER=cih` while `PAYMENTS_FLAG=off`).
3. **The `log` adapter is development and CI only.** It refuses to start when `NODE_ENV` is
   `staging` or `production`.
4. **Every adapter has a contract test** that replays recorded fixtures
   (`apps/api/test/fixtures/<adapter>/`): request shape, success mapping, provider-error mapping,
   retry behaviour, timeout. No credentials and no network — which is what makes it mandatory and
   cheap, and what makes `verified-contract-only` meaningful.

---

## 2. Catalogue

VERIFIED vocabulary is exactly one of: `verified-live` (called the real service),
`verified-contract-only` (recorded fixtures only), `not-tested`.

| Capability                    | Port                     | Adapters                                                                       | Auth                                  | Config env                                                                                                                          | Sandbox mode                                | VERIFIED                                                                                  |
| ----------------------------- | ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| SMS + OTP delivery            | `SmsSender`, `OtpSender` | `TwilioSmsAdapter`, `GenericHttpSmsAdapter`, `LogSmsAdapter` (dev/CI)          | Basic (SID + token) or shared API key | `SMS_DRIVER`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY`                    | Twilio test credentials with magic numbers  | **verified-contract-only** (2026-11-09) — no provider account or contract; fixtures only  |
| Email (OTP fallback, notices) | `EmailSender`            | `SmtpEmailAdapter` (nodemailer)                                                | SMTP user + password                  | `EMAIL_DRIVER`, `SMTP_URL`, `SMTP_FROM`, `EMAIL_OTP_ENABLED`                                                                        | Mailpit container in dev/CI                 | **verified-contract-only** (2026-11-09) — no production mail domain                       |
| Push — Android                | `PushSender`             | `FcmAdapter` (FCM HTTP v1)                                                     | Service-account OAuth2                | `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_JSON` or `FCM_SERVICE_ACCOUNT_PATH`                                                          | none available                              | **not-tested** (2026-11-09) — no Firebase project exists                                  |
| Push — Web                    | `PushSender`             | `WebPushAdapter` (VAPID)                                                       | VAPID key pair                        | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`                                                                            | Self-generated keys + local push endpoint   | **verified-contract-only** (2026-11-09) — no real subscription or browser service         |
| Payments                      | `PaymentGateway`         | `CashPaymentAdapter` (enabled), `CihMobilePaymentAdapter` (designed, flag off) | Bank OAuth/API key when enabled       | `PAYMENTS_FLAG=off`, `PAYMENT_DRIVER`, `PAYMENT_*` credentials                                                                      | none — flag stays off                       | **not-tested** (2026-11-09) — disabled by design; no public BaridiMob API confirmed       |
| Object storage                | `ObjectStore`            | `MinioAdapter` (S3 SDK, S3-compatible), `S3Adapter`                            | Access key + secret                   | `STORAGE_DRIVER`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET_DOCUMENTS`, `S3_BUCKET_PHOTOS` | MinIO in `docker compose` is the real thing | **verified-live** (2026-11-09) — against the local MinIO container; no cloud account used |
| Geocoding                     | `Geocoder`               | `NominatimAdapter`                                                             | None (self-hosted)                    | `GEOCODER_DRIVER`, `GEOCODING_BASE_URL`, `GEOCODING_USER_AGENT`, `GEOCODING_RPS`                                                    | Self-hosted Nominatim in compose            | **verified-live** (2026-11-09) — against the local container; extract quality not audited |
| Road routing (dispatch)       | `Router`                 | `OsrmAdapter`                                                                  | None                                  | `ROUTER_DRIVER`, `OSRM_BASE_URL`                                                                                                    | Local OSRM container (Algeria extract)      | **verified-live** (2026-11-09) — local only; profile tuning in KNOWN-LIMITS               |
| Outbound partner webhooks     | `WebhookDispatcher`      | `HmacWebhookDispatcher` + BullMQ retries                                       | HMAC secret per partner               | `WEBHOOK_SIGNING_SECRET`, `WEBHOOK_MAX_ATTEMPTS`                                                                                    | Partner sandbox keys + local receiver       | **verified-contract-only** (2026-11-09) — replay fixtures only                            |

---

## 3. Details

### 3.1 SMS and OTP

- `OtpSender` issues a 6-digit code, stores it in Redis with a 5-minute TTL (max 3 verification
  attempts) and hands it to `SmsSender`. Phone numbers are validated to Algerian `+213` format by
  Zod before any adapter call.
- **Real adapters**: `TwilioSmsAdapter` (Messages API, Basic auth) for a documented provider, and
  `GenericHttpSmsAdapter` for a typical HTTP SMS gateway (`POST /send` with `to`, `message`,
  `api_key`). The generic shape is an assumption until a vendor contract names the real one — this
  is recorded in `docs/KNOWN-LIMITS.md`, not hidden in code comments.
- **Email OTP fallback**: when SMS is unavailable — `SMS_DRIVER=off`, the provider is down after
  retries, or a deployment has no SMS contract — the code is delivered by `EmailSender` to the
  account's verified email when `EMAIL_OTP_ENABLED=true`. The response says which channel was used.
  If neither channel can deliver, the request **fails loudly** with a retryable `503`; there is no
  silent success. Responses are identical whether or not the account exists, so the fallback cannot
  be used to enumerate accounts.
- Message bodies come from i18n catalogs; no address, plate or other personal data beyond the code
  is put in an SMS body.

### 3.2 Push notifications — FCM and Web Push

- **FCM (provider app, Android)** via FCM HTTP v1: `FCM_PROJECT_ID` plus a service-account JSON from
  `FCM_SERVICE_ACCOUNT_JSON` or a mounted path. Device tokens are stored per install and dropped on
  `UNREGISTERED` / `INVALID_ARGUMENT` responses.
- **Web Push (customer PWA)** with VAPID: the public key is served to the subscription flow; the
  private key never leaves the API process. Subscriptions live per browser; a `404`/`410` from the
  push service deletes the subscription on first failure.
- Push is **not** on a request's critical path: an offer push is a convenience over the Socket.IO
  channel, so provider-down means queue-and-retry (§4), never a failed request.

### 3.3 Payments

- `CASH` is the default and the only **enabled** method. The price is frozen server-side in the
  request's price snapshot; any payment record must reference that snapshot, never recompute.
- `CihMobilePaymentAdapter` (bank / mobile-money) is designed behind `PAYMENTS_FLAG=false` with
  `PAYMENT_DRIVER` unset. Boot rejects any enabled configuration while the flag is off, and the
  adapter is **not tested live**.
- **No public BaridiMob (Algérie Poste) API could be confirmed as of 2026-11-09.** The adapter's
  endpoints, auth and callback shapes are assumptions, not facts. Do not rely on them; verify with
  the bank/provider before the flag is ever turned on. Tracked in `docs/KNOWN-LIMITS.md` and the
  legal checklist.

### 3.4 Object storage — MinIO

- MinIO (S3-compatible) is the only storage used locally and the default everywhere: private buckets
  `documents` (provider papers) and `photos` (request photos).
- Uploads use presigned `PUT` URLs (15-minute expiry) bound to a key prefix and to a content-type
  and size constraint minted by the API. Downloads use presigned `GET` for authorized callers, and
  authorization is checked by the API on every request — never by URL secrecy alone.
- `S3Adapter` exists for cloud S3 and is selected by `STORAGE_DRIVER`, but no cloud account is
  assumed or funded.

### 3.5 Geocoding — Nominatim

- `NominatimAdapter` calls `GEOCODING_BASE_URL` with a `GEOCODING_USER_AGENT` identifying this
  deployment, a 5-result cap and a client-side rate limit (`GEOCODING_RPS`, default 1 req/s).
- **The public OSM/Nominatim demo endpoints are for development only** (AGENTS.md §2.4). Dev and CI
  use the self-hosted Nominatim container in `compose/`; production uses our own instance fed by the
  Geofabrik Algeria extract, refreshed by the documented procedure. Boot rejects a public endpoint
  configuration outside `local`.
- Reverse geocoding is deliberately coarse (wilaya/district level): dispatch uses PostGIS
  coordinates, and stored precision follows the minimisation rule.

---

## 4. Shared behaviour for every adapter

| Concern         | Policy                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Timeout         | Per-adapter ms via env: `SMS_TIMEOUT_MS` 10 000, `PUSH_TIMEOUT_MS` 5 000, `GEOCODING_TIMEOUT_MS` 3 000, `OSRM_TIMEOUT_MS` 3 000. Enforced with `AbortSignal.timeout`; no adapter may hang a request.                                                                                                                                       |
| Retry           | Exponential backoff with full jitter, base 500 ms, factor 2, max 4 attempts (SMS 5). Only idempotent calls are retried (GETs, and writes carrying an idempotency key). 4xx other than 408/429 are never retried.                                                                                                                           |
| Idempotency     | Every outbound provider call carries the internal event id as `Idempotency-Key`, persisted **before** the first attempt, so a retry after a crash cannot double-send or double-charge.                                                                                                                                                     |
| Provider down   | **OTP/SMS → fail loudly** to the caller after retries (503, user-facing retry, alert fired). **Notifications (push, email, webhooks) → queue** in BullMQ, retry with backoff, then dead-letter (`notifications-dlq`, `webhooks-dlq`) with payload and the provider's last error; `/admin/integrations` shows queue depth and DLQ contents. |
| Circuit breaker | After 10 consecutive failures the adapter trips open for 60 s and fails fast (still honouring the down-behaviour above) before half-open probing. State is logged and exposed as `integrations.<name>` on `/health/ready`.                                                                                                                 |
| Secrets         | Env-only: `.env` copied from the committed `.env.example` locally, GitHub Actions secrets in CI, compose env for the stack. Never logged, never in fixtures, never in a client bundle.                                                                                                                                                     |

---

## 5. How to verify an integration (runbook)

```bash
# (1) Contract tests — always runnable, no credentials, no network, no Docker:
pnpm --filter api test:contracts

# (2) Live check — only when credentials exist and you mean it:
SMS_DRIVER=twilio \
TWILIO_ACCOUNT_SID="$TWILIO_ACCOUNT_SID" TWILIO_AUTH_TOKEN="$TWILIO_AUTH_TOKEN" \
RUN_LIVE_INTEGRATION_TESTS=true \
pnpm --filter api test:live -- integrations/sms

# (3) Storage and geocoding are verifiable live, locally, for free:
docker compose -f compose/docker-compose.yml up -d minio nominatim
pnpm --filter api test:live -- integrations/object-store
```

- Live tests are opt-in via `RUN_LIVE_INTEGRATION_TESTS=true`. They are never part of
  `verify:quick` or `verify:full`, and they must read credentials from the environment only.
- **Promotion rule.** Moving an integration from `verified-contract-only` to `verified-live`
  requires all three, in the same commit:

  1. the command and its output pasted into `docs/PHASE-REPORTS/phase-N.md`;
  2. the VERIFIED column above updated to `verified-live`, with the new date and a one-line reason;
  3. the matching entry in `docs/KNOWN-LIMITS.md` updated (downgraded or removed) with the date.

  If any of the three is missing, the status stays exactly what it was.

---

## 6. Unverified — everything not tested against a live service (as of 2026-11-09)

| Item                                                                                            | Status                 | Date       | Reason and what would change it                                                                                              |
| ----------------------------------------------------------------------------------------------- | ---------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| SMS/OTP delivery to a real `+213` number (latency, delivery reports, Arabic text concatenation) | verified-contract-only | 2026-11-09 | No provider account or contract. Changes with a signed provider agreement and a real test number.                            |
| Email delivery (production domain, spam reputation)                                             | verified-contract-only | 2026-11-09 | Mailpit fixtures only; needs a domain with SPF/DKIM configured.                                                              |
| FCM push to real Android devices                                                                | not-tested             | 2026-11-09 | No Firebase project or service account exists.                                                                               |
| Web Push on real browsers                                                                       | verified-contract-only | 2026-11-09 | Local keys and fixtures only; browser push services differ in behaviour.                                                     |
| Card / mobile-money payment                                                                     | not-tested             | 2026-11-09 | Feature flag off; **no public BaridiMob API confirmed** — endpoint and auth shapes are guesses until verified with the bank. |
| Generic HTTP SMS gateway request/response shape                                                 | not-tested             | 2026-11-09 | Gateway will be chosen in the field; the shape must be confirmed against the vendor before an adapter is selected.           |
| MinIO against a cloud S3                                                                        | not-tested             | 2026-11-09 | No cloud account; the local container is verified-live and is the default.                                                   |
| Nominatim extract coverage and geocode quality                                                  | verified-contract-only | 2026-11-09 | Local container verified; extract completeness and quality for Algeria not audited.                                          |
| OSRM routing quality on real Algerian roads                                                     | verified-live (local)  | 2026-11-09 | Works against the local extract; accuracy, profile and turn restrictions not audited.                                        |

Any new integration enters this table as `not-tested` with a date **before** its code is merged, and
leaves it only through §5's promotion rule.
