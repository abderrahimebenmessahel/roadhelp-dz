# Legal Readiness Checklist — RoadHelp DZ (نجدة الطريق)

- **Status**: Pre-launch checklist (Phase 0) — **not legal advice**
- **Date**: 2026-11-09
- **Owner**: Founding engineering team
- **Reader**: engineers first, Algerian counsel second

---

## 0. Status

| Item                         | Value                                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overall readiness**        | **Not ready to launch.** One blocking question is unanswered (§2).                                                                                                                                         |
| **Single blocking question** | Does operating a tow truck / dépanneuse in Algeria require a specific licence or authorisation, and which vehicle class does each service (tow, vulcanisation, mobile mechanic, fuel delivery) fall under? |
| **Owner commitment**         | A lawyer **will** be consulted before launch. This checklist is the brief for that consultation.                                                                                                           |
| **Jurisdiction**             | Algeria — civil law, Arabic and French official languages. Every reference must be re-checked against the _Journal Officiel_ **in Arabic and in French** before it is relied on.                           |
| **Last counsel review**      | None as of 2026-11-09. Every item below is unreviewed.                                                                                                                                                     |

**How to read this document.** A checklist of questions and engineering obligations, not a legal
opinion. Every duty is labelled "appears to require", "to be confirmed by counsel" or "unverified".
Instruments are cited by name and number only — no article numbers, dates of entry into force or
penalties, because none have been verified; `Engineering:` lines and table columns are real work items.

---

## 1. Entity and non-profit status

**Questions for counsel** — all _unverified, confirm with counsel_:

1. Which legal form fits a non-profit taking **no commission**: an association under the Algerian
   text on associations (_association à but non lucratif_), or another form? **Unverified.**
2. What registration steps follow — statutes, declaration to the competent authority, publication in
   the _Journal Officiel_, issuing receipts? And is non-profit status compatible with **partner
   funding or sponsorship** (e.g. Yassir)? **Unverified — to be confirmed.**

`Engineering:` a `legal_entity` record (name, form, identifier, publication reference) is kept
separate from platform configuration; nothing in the code asserts an entity type today.

---

## 2. Provider licensing — **the blocking question**

**None of this is answered. Counsel must answer it before launch; the design below assumes nothing.**

1. **Tow truck / dépanneuse:** licence, authorisation, agrément or registration required, and by
   which authority — national or wilaya? **Unverified.**
2. **Vulcanisateur** (mobile tyre repair): the same regime as a fixed garage, or a separate one for
   mobile intervention? **Unverified.**
3. **Mobile mechanic** travelling to the customer: authorisation required? **Fuel delivery:** anything
   beyond the fuel supply rules? **Unverified.**
4. **Are we a _courtier_ / intermediary, a transport operator carrying out or organising the tow, or
   a mere information service (_mise en relation_, annuaire) that never touches the vehicle?** As a
   courtier or operator we may need our own authorisation and insurance; as an information service we
   may not. **Unverified — the single blocking question.**
5. Given the **reference price** and the bounded driver proposals published before confirmation,
   does that make us a party to the
   transport contract, or only the publisher of a tariff the provider adopts? **To be confirmed.**

`Engineering:` the `providers` module stores per provider the **licence/authorisation document**
(immutable MinIO object key), **authorisation number**, **issuing authority**, **expiry date**
(nullable), claimed **service and vehicle class**, and a **verification record** (reviewer, date,
decision, notes) with an audit-log entry. The workflow **records documents; it never asserts that a
licence is valid** — no code path may derive "legally allowed to tow in Algeria" from a file's
presence. If counsel answers §2.4 as intermediary or operator, that is a launch blocker **and** new
required fields.

---

## 3. Liability

Each question is **unverified — confirm with counsel** and each carries its engineering obligation.

| Question                                                                                                                                                                           | Engineering obligation                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who is liable for **vehicle damage during towing** (loading, towing, unloading) — provider, platform, or both?                                                                     | Terms-of-use must state the position; `price_snapshot` and job timeline kept per request                                                                    |
| Who is liable for **injury** to the customer, provider or a third party?                                                                                                           | SOS and incident events logged; insurance fields stored per provider                                                                                        |
| What liability may **terms of use** (conditions générales d'utilisation) exclude or limit, and are they required for a free service?                                               | Versioned ToS endpoints; record version, timestamp and locale per user (§13)                                                                                |
| What **insurance** must a provider hold (_responsabilité civile_, damage cover for the towed vehicle, personal accident), and may we **require** proof as a condition of dispatch? | Insurance fields (insurer, policy number, expiry) beside the licence fields; **not yet mandatory** — making them mandatory is a migration, gated on counsel |

**Design intent to be confirmed by counsel:** the fixed-price contract is intended to act **between
the customer and the provider** — we publish the tariff, the provider accepts at that price, the
customer pays the provider in cash. Whether publishing the tariff makes us a party is §2.5, and the
terms of use must be drafted after that is answered.

---

## 4. Law 18-07 on personal data

Loi n° 18-07 relative à la protection des personnes physiques dans le traitement des données à
caractère personnel is the instrument named in the PRD. Other Algerian data-protection texts and any
implementing decrees are **unverified — confirm with counsel**, including the mechanism the law
provides for **declarations / authorisation** to the competent data-protection authority: we do not
state whether that is a prior declaration or an authorisation, nor to which body — **to be confirmed
by counsel**.

| Duty (appears to require)                              | `Engineering:`                                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| **Consent** for non-essential processing               | `consents` table: user, purpose, version, timestamp, locale                                              |
| **Purpose limitation**                                 | Purposes enumerated in code (dispatch, safety, directory, notifications)                                 |
| **Minimisation**                                       | Location at dispatch precision only; coarse when idle; dropped pins discarded                            |
| **Defined retention**                                  | Retention policy per data class + a BullMQ purge job, audited per run                                    |
| **Access / portability / export**                      | `GET /v1/me/export` → machine-readable archive + summary                                                 |
| **Erasure / deletion**                                 | `POST /v1/me/delete-request` + deletion job across users, requests, offers, positions, audit log, MinIO  |
| **Processor obligations** when a partner receives data | DPA clause (§12) plus key scopes, no bulk export, minimised webhook payloads                             |
| **Cross-border transfer of location data**             | Env-driven processor register recording each processor's **region**; deploy fails if a region is missing |

`Engineering:` a `data_processing_register` table exists from Phase 1; every new processor (SMS,
push, error tracking, analytics, backups) adds a row **before** it is enabled; share-trip tokens are
revocable, time-limited and logged.

---

## 5. Consumer protection and pricing

**Unverified — confirm with counsel**, including the number and currency of the Algerian consumer
protection text (commonly cited as loi n° 09-03; verify it in the Arabic and French _Journal Officiel_).

| Question                                                                                                                                 | Engineering obligation                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Must a **reference price** be published before confirmation, or is it good practice only?                                                | Reference computed server-side and frozen in `price_snapshot`; the agreed price is the selected proposal |
| Is a **hard price cap** legally required for towing? We compute one today as a product decision                                          | Tariff `cap` enforced server-side; every cap hit instrumented as a metric                                |
| Are **cancellation fees** permissible, and must the fee be disclosed _before_ cancelling?                                                | Cancellation rules evaluated server-side; the fee is shown before the customer confirms                  |
| Is **distance-based pricing** from the declared start point permissible, and must we disclose that distance is **road distance** (OSRM)? | Routing distance and the declared start pin stored on the request, with their source                     |

---

## 6. Emergency services and the liability of the SOS feature

The emergency-number list in the PRD/AGENTS (Protection Civile 14, Gendarmerie 1055, Police 17,
SAMU 14) is an engineering belief. **Unverified — confirm the current numbers with counsel and with
the services themselves.**

| Question (unverified)                                                                                                                                    | Engineering obligation                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What must SOS say so it does **not** imply that it replaces the state emergency numbers — an SOS tap is not an emergency call and is not monitored 24/7? | Disclaimer, in Arabic then French, above the `sms:` action: SOS does **not** replace 14/1055/17 and is not monitored; wording in i18n catalogs so counsel can revise it without a code change |
| What disclaimer is required that SOS is best-effort, uses the device's `sms:`/`tel:` links, and may fail with no signal, battery or credit?              | SOS path uses only native `tel:` and `sms:` links, no network; failure states surfaced in the UI copy                                                                                         |
| Does an SOS event that notifies an admin create a duty to act, or any expectation of response time?                                                      | Every SOS event writes an `audit_log` entry and opens an admin escalation; response-time wording belongs to counsel                                                                           |

The community directory (user-submitted data about real businesses) needs its own disclaimer —
**unverified**; see L8 in §14.

---

## 7. Intellectual property and licensing

**Status: RESOLVED 2026-12-27 — Apache-2.0.** The repository is licensed under the Apache License
2.0; `LICENSE`, `NOTICE` and `THIRD-PARTY-LICENSES.md` carry the copyright, third-party and data
attributions prescribed by ADR-0019 (which supersedes ADR-0014).

The owner has stated two things, recorded here as intent: a lawyer **will** be consulted, and **a
free/open-source licence would weaken the negotiating position with a corporate partner**. The
consequence is noted without choosing: a **strong-copyleft** licence would tend to constrain what a
partner can do with the code and hence appears to weaken that position; a **permissive** licence would
tend not to. Which is right is a business and legal decision for the owner and counsel, and this
checklist does not answer it.

Also **unverified**: the trademark and registration status of **RoadHelp DZ**, the Arabic name
«نجدة الطريق», the logo, and any third-party brand referenced. "Yassir" appears here only as an
**example partner** in architecture documents, not as a confirmed partner.

`Engineering:` the Apache-2.0 licence, NOTICE and third-party notices are committed; a partner
contract can still record separate commercial terms without changing the public licence. No partner
name appears in product copy. Legal questions other than the source licence remain open.

---

## 8. Payments and cash

| Question (unverified)                                                                                                                                               | Engineering obligation                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does letting the **provider collect cash** directly, where the platform never receives or holds funds, require any licence or authorisation?                        | `CASH` is the only payment method with a code path; settlement recorded as a fact (`payment_method: CASH`, `settled_at`), never as a money transfer |
| Does **recording cash transactions** (amount, provider, request, date) for dispute resolution create any bookkeeping, reporting or tax-filing duty?                 | Cash settlement stored per request and included in the export and deletion scope (§4)                                                               |
| If a card/wallet rail is later enabled behind the disabled flag, does it need a payment-service authorisation? Does off-app-payment reporting create a duty to act? | Payment port/adapter exists and is disabled by flag, with a mock contract test; no PSP integration built                                            |

Any claim that a specific Algerian mobile-payment service exists with an open API (for example
BaridiMob) is **unverified** and must not be implemented, shown in copy, or promised to a partner
until the owner confirms it.

---

## 9. Provider status: employee or independent contractor

The model: independent businesses accepting jobs at a published tariff, **no commission taken**.

| Question (unverified)                                                                                                                                                                                                                                                     | Engineering obligation                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a provider be reclassified as an **employee** (_salarié_) because of control — price setting, scoring, dispatch obligations, offer timeouts, online requirements, ratings — rather than because of money? Does "no commission, informational earnings only" avoid it? | No wage, payroll, shift assignment or employer entity anywhere in the model; earnings labelled **informational only** in the provider UI and the API schema |
| Do our right to **suspend or ban** a provider, or to require verification, create subordination or a duty toward the provider?                                                                                                                                            | Suspension and ban are admin actions with an audit-log entry; no obligation to dispatch is ever created                                                     |
| Does dispatch **exclusivity** or a minimum-acceptance expectation change the analysis?                                                                                                                                                                                    | No exclusivity, no minimum-acceptance requirement, no penalty for declining — only a fairness score (§10)                                                   |

---

## 10. Labour and social obligations if providers become employees

**Brief, and all unverified.** If a future model turns providers into employees, Algerian labour and
social-security rules would apply — written contract, CNAS or CASNOS registration, payroll,
working-time and rest rules, paid leave — plus, irreconcilable with our design, an **obligation to
work a shift rather than to accept a job**, which would change dispatch from acceptance to scheduling.

`Engineering:` the dispatch engine assumes **acceptance, not assignment**. This is a deliberate
architectural line: a partner cannot turn our dispatch into employee scheduling without replacing the
system, which is out of scope by design.

---

## 11. Accessibility and language obligations

| Question (unverified)                                                                                                                              | Engineering obligation                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is **Arabic** required by law in legal documents (terms of use, tariff notices, consent records), or is a bilingual Arabic/French pair acceptable? | Arabic (RTL) is the **primary** language, French secondary; all strings through i18n catalogs, `dir="rtl"` set and tested; legal surfaces store the **locale shown** |
| Are there accessibility obligations applicable to a free mobile web service in Algeria, or to the emergency-number display?                        | RTL-first layouts via CSS logical properties; Lighthouse accessibility ≥ 90 is an engineering target, not a claim of legal compliance                                |

---

## 12. Data processing agreement / partner contract

A partner (e.g. Yassir) contract is a data-processing contract as much as a business one.
**Unverified which clauses Algerian law requires; the list below is engineering's minimum content,
to be confirmed by counsel:**

- **API key scope** — exact scopes (`REQUEST_WRITE`, `READ_ONLY`); no bulk export.
- **Data minimisation** — minimum fields per event; never a raw location stream or profile.
- **Processor terms** — lawful instructions, purpose limitation, confidentiality, deletion on request.
- **Sub-processing** — declared and approved in advance; no silent additions.
- **Breach notification** — partner notifies us within a stated window (§4 duties).
- **Webhook retention** — how long the partner may keep payloads; deletion on termination.
- **Sandbox vs production** — separate credentials and URLs; no production data in the sandbox.
- **Termination and deletion** — partner deletes all data and issues certificates of deletion.
- **Branding and licence** — no partner name in product copy until agreed (§7); licence is a separate clause.

`Engineering:` keys carry scopes enforced per route; webhook payloads are minimised by construction
(typed DTOs, not raw entities); `webhook_deliveries` records key, payload hash, attempts and status;
sandbox mode uses seeded fake providers and cannot reach production data. A partner data-deletion
action joins the retention tooling once this contract is signed.

---

## 13. Records the platform must keep for compliance

Each record is provable from the database, and each writes an audit-log entry.

| Record                                    | Why                        | Where                                                                            |
| ----------------------------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| Consent records                           | §4                         | `consents` (user, purpose, version, timestamp, locale)                           |
| Terms-of-use acceptance                   | §3                         | `terms_acceptance` (user, version, timestamp, locale)                            |
| Audit log                                 | prove what we did and when | `audit_log` (append-only: who, what, before/after)                               |
| Deletion requests **and their execution** | §4                         | `deletion_requests` + deletion-job output (status, executor, timestamp)          |
| Retention purge logs                      | §4                         | one `audit_log` row per purge run, with counts purged per table                  |
| Tariff versions with the price charged    | §5, §3                     | `tariff_versions` (effective-dated) + `price_snapshot` per request               |
| Provider verification records             | §2                         | reviewer, decision, document object keys, timestamps                             |
| Webhook delivery log and SOS events       | §12, §6                    | `webhook_deliveries` (partner, key, payload hash, attempt, status); `sos_events` |

---

## 14. Open legal questions register

| #   | Question                                                                                                                                    | Who answers        | Blocking?     | Engineering work affected                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------- | ----------------------------------------------------------------------------------------------- |
| L1  | Licence classes for tow truck, vulcanisateur, mobile mechanic, fuel delivery                                                                | Counsel            | **Yes**       | Provider verification fields, class mapping, launch gate                                        |
| L2  | Are we courtier, transport operator or information service — and does publishing the reference price and bounded proposals make us a party? | Counsel            | **Yes**       | ToS, liability, insurance, price-snapshot semantics                                             |
| L3  | Liability for damage and injury; insurance required of providers                                                                            | Counsel            | Yes           | ToS, disclaimers, insurance fields, dispatch eligibility                                        |
| L4  | ToS and disclaimer duties; Arabic or French in legal documents                                                                              | Counsel            | Yes           | Legal-doc endpoints, versioning, locale storage                                                 |
| L5  | Declaration/authorisation mechanism under Law 18-07                                                                                         | Counsel            | Yes           | Data register, launch filing                                                                    |
| L6  | Cross-border transfer of location data; processor list, DPAs and required clauses                                                           | Counsel            | Yes           | Processor region register, hosting, enablement gate                                             |
| L7  | Emergency numbers and SOS disclaimer wording                                                                                                | Counsel + services | Yes           | SOS screen, config                                                                              |
| L8  | Consumer duties: price display, hard cap, cancellation fees; directory disclaimer                                                           | Counsel            | No            | Tariff display, cancellation notice, directory copy                                             |
| L9  | Trademark status of name / «نجدة الطريق» / logo / partner names                                                                             | Counsel            | No            | Branding, partner copy                                                                          |
| L10 | Source licence: copyleft, permissive, or none                                                                                               | **Owner**          | No (business) | Resolved: Apache-2.0 (ADR-0019), NOTICE + THIRD-PARTY-LICENSES; partner clause remains separate |
| L11 | Duties created by recording cash; off-app payment reporting                                                                                 | Counsel            | No            | Cash records, report flow copy                                                                  |
| L12 | Reclassification risk of providers as employees                                                                                             | Counsel            | Yes           | Provider model, earnings labelling                                                              |
| L13 | Entity form and registration steps for the association                                                                                      | Counsel            | **Yes**       | `legal_entity` record, contracting                                                              |

Nothing in this register may be closed by an engineer: closure requires counsel's answer, dated, and
a corresponding entry in `docs/KNOWN-LIMITS.md` if the resulting work is deferred. Related reading:
`AGENTS.md`, `docs/PRD.md` §5, `docs/ARCHITECTURE.md` §6, `docs/ASSUMPTIONS.md`. **Next step:** turn
this register into a dated brief for counsel, in Arabic and French, with every _Journal Officiel_
reference verified in both languages.

---

## Annex P — Price-coordination (competition-law) brief for counsel

**This is a factual brief, not a legal conclusion.** The pricing model changed on 2026-12-14
(ADR-0017) and was widened on 2026-12-26 (ADR-0018): the platform still computes a server-side
**reference price**, and drivers may now propose **any positive whole-dinar price** up to a technical
sanity ceiling (default 10,000,000 DZD set by `PROPOSAL_MAX_DZD`, not a pricing policy). The old
administrative percentage band (80%–150%) is **OFF by default** and remains only as an optional,
audited, per service × vehicle class configuration so a later legal answer can be applied without a
code change. The customer selects one proposal. The platform publishes an aggregate statistic called
**"متوسط أسعار السائقين"**.

### What the platform publishes

- Only prices a driver **explicitly proposed** (`price_source = 'PROPOSAL'`). Reference prices and
  `ACCEPT_REFERENCE` answers are excluded by the query.
- Mean and median of the proposal total and of the price per kilometre, grouped by vehicle class ×
  customer trip distance band (0–5, 5–10, 10–20, 20–40, 40+ km) × wilaya, rolling 30 days.
- A cell is **suppressed** unless it contains at least **5 proposals from at least 3 distinct
  providers**. Suppressed cells show "—"; admins see counts but no identity.
- A separate series contains only proposals a customer actually selected.
- **No individual proposal, provider identity, phone, position or rating is ever part of the
  statistic.** A provider's app shows only that aggregate; it never shows another provider's price.
- Every customer-facing proposal card shows the platform reference price and the published average
  beside the driver's price, a visible high-price warning above a configurable multiple (default 2×)
  of the reference or average, and a clear "only one proposal" notice. High prices are warned about,
  never blocked. The customer can decline all proposals and wait or widen the search.

### Why this may attract competition-law attention

1. Competitors (independent providers) can observe a common, recent price signal for the same
   service and area. Even aggregate and delayed data can, in some markets, be treated as a
   price-signalling or information-exchange facility that reduces independent pricing.
2. With the range OFF, each driver independently chooses any positive whole-dinar price; there is no
   platform maximum or minimum on a proposal apart from a technical sanity ceiling. If counsel later
   requires a band, the optional `proposal_ranges` configuration can be enabled per service × vehicle
   class, but a narrow enabled band could then be argued to amount to resale-price maintenance or a
   collectively imposed price.
3. The "selected" series tells drivers what customers accepted, which is closer to a target price
   than a generic market statistic.
4. The platform is a hub connecting independent businesses; a hub-and-spoke information flow is a
   recognised theory of harm in some jurisdictions.

### Mitigations implemented

- Aggregates only; minimum 5 proposals / 3 providers; no identities; no per-provider history.
- Explicit proposals only: a driver's `ACCEPT_REFERENCE` is never fed into the statistic, so the
  published number is not simply the platform's own reference.
- Drivers are free to decline and to propose any positive whole-dinar price (ADR-0018); there is no
  obligation to propose, no ranking penalty for proposing low/high, and no requirement to match the
  average.
- The percentage band is OFF by default; there is no consumer-facing hard ceiling on a driver's
  proposal. The tariff floor and hard cap (ADR-0010) constrain the REFERENCE only. Customer
  protections are informational and non-blocking: reference and average beside every proposal, a
  high-price warning, and the one-proposal notice.
- No channel for drivers to communicate with each other; no identity in the aggregate.
- The customer sees the reference, the guidance and the proposals, and selects; the platform does not
  recommend a particular driver or a particular price. The customer may decline all and wait or widen
  the search.
- The agreed price is frozen and cannot be changed after selection; extra charges need an
  admin-approved audited flow.

### Questions for counsel (Algerian competition and consumer law)

1. Does publishing this aggregate to drivers risk being characterised as an exchange of
   competitively sensitive information or a price-coordination facility under Ordonnance 03-03
   (as amended) and the Conseil de la concurrence's practice?
2. Is the 5-proposal / 3-provider suppression floor sufficient, or should the delay, regional
   granularity or recipient set be restricted further (e.g. publish to customers only, or delay
   provider access by 7/30 days)?
3. Does the "selected proposals" series increase the risk compared with the all-proposals series;
   should it be admin-only or removed from the driver app?
4. With proposals unbounded by default, what consumer-protection and transparency wording is required
   for the reference, the high-price warning and the one-proposal notice? If counsel requires a band,
   what per service × vehicle class limits should be configured in `proposal_ranges`?
5. Should the statistic be framed and labelled as **informational only**, with an explicit statement
   that it is not a recommended, minimum or maximum price?
6. Are there consumer-law duties to explain the reference, the optional band (when enabled) and the
   average before the customer confirms, and in which language(s)?
7. Record-keeping: how long should the underlying proposals and the published snapshots be retained
   for a competition authority, and who may access them?

**Owner action:** send this annex to counsel with ADR-0017, ADR-0018 and `docs/PRD.md` §6.1–6.3; do
not treat the optional range as a legal conclusion. Any legal answer that requires bounds is applied
by enabling/configuring `proposal_ranges`, with an audited admin change.
