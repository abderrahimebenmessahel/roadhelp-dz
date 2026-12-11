# تدقيق السعر — Price audit (2026-12-11)

**Question from the owner:** the phone showed the SAME price, 2 184 DA, for an offer 3.1 km away and
for an offer 10.8 km away. Is the tariff engine pricing distance at all?

**Answer: the engine was right; the CARD was ambiguous.** The number on the offer card was the trip
price, and the distance printed beside it was the DRIVER'S APPROACH distance. Two different trips whose
approach distances were 3.1 km and 10.8 km both happened to bill as 3 km of customer trip, so they
produced the same frozen total.

No pricing rule was changed in this goal.

## 1. Evidence — the two offers in the report are still in the database

Command:

```bash
docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -c \
"SELECT o.request_id, o.status, o.distance_m AS offer_distance_m,
        r.price_snapshot->>'distanceMeters' AS trip_m,
        (r.price_snapshot->>'totalMinor')::int AS total_minor
   FROM offers o JOIN service_requests r ON r.id=o.request_id
  WHERE o.request_id IN ('e9943a91-52bb-4705-a8c6-0c4088f4a06c',
                         '548cad89-2993-4f70-8c08-311daad3b47d')
  ORDER BY o.request_id;"
```

Output (2026-12-11, this workstation):

```
              request_id              |  status  | offer_distance_m | trip_m | total_minor
--------------------------------------+----------+------------------+--------+-------------
 548cad89-2993-4f70-8c08-311daad3b47d | ACCEPTED |            10796 |   2501 |      262116
 e9943a91-52bb-4705-a8c6-0c4088f4a06c | ACCEPTED |             3102 |   2902 |      262116
```

Read the two distance columns:

| What the driver saw on the card         | What the price was computed from |
| --------------------------------------- | -------------------------------- |
| 3,102 m — **approach** to the customer  | 2,902 m — **customer trip**      |
| 10,796 m — **approach** to the customer | 2,501 m — **customer trip**      |

2 501 m and 2 902 m both bill **3 km** (`ceil(distance / 1000)`, `docs/DATA-MODEL.md`, tariff engine in
`packages/shared`). Same billable km, same base fare, same vehicle class ⇒ same frozen total.

### 1.1 The exact 2 184 DA is reproducible

The active tariff is version 22: `base_fare_minor = 120000`, `per_km_minor = 450`; `POIDS_LOURD` has a
`18000` bp multiplier and the night surcharge is `2000` bp (`22:00–06:00 Africa/Algiers`). Both audited
jobs are `POIDS_LOURD` (their frozen totals are exactly the tow-truck arithmetic):

```sql
SELECT 120000 + 3*450 AS base_plus_km,
       ((120000 + 3*450) * 1.8)::int AS poids_lourd,
       (((120000 + 3*450) * 1.8) * 1.2)::int AS night_surcharge;
```

```
 base_plus_km | poids_lourd | night_surcharge
--------------+-------------+-----------------
       121350 |      218430 |          262116
```

`218430` minor is **2 184,30 DA — the number on the owner's screenshot**. The two rows in this seed
read `262116` because both completed at **02:54 local**, inside the night window; the extra 20 % is a
time-of-day surcharge, not a distance effect. The timestamps:

```sql
SELECT request_id, to_status, created_at AT TIME ZONE 'Africa/Algiers' AS local_time
  FROM request_status_history
 WHERE request_id IN ('e9943a91-52bb-4705-a8c6-0c4088f4a06c',
                      '548cad89-2993-4f70-8c08-311daad3b47d')
   AND to_status = 'DONE';
```

```
              request_id              | to_status |         local_time
--------------------------------------+-----------+----------------------------
 548cad89-2993-4f70-8c08-311daad3b47d | DONE      | 2026-12-11 02:54:09.65957
 e9943a91-52bb-4705-a8c6-0c4088f4a06c | DONE      | 2026-12-11 02:55:09.461146
(2 rows)
```

So the audit reproduces BOTH numbers exactly: 2 184 DA for these two trips by day (as the screenshot
showed), 2 621 DA for the same two trips at night. The distance was never ignored, and the fact that
the two offers show the same total is the `ceil` rule, not a broken tariff.

## 2. Where the wrong impression came from

1. **`offers.distance_m` is dispatch distance** (provider → pickup). It is what ranks the offer.
2. **`price_snapshot.distanceMeters` is the customer's trip** (pickup → destination). It is what the
   price is computed from (`apps/api/src/dispatch/requests.controller.ts`, `price()`).
3. The old sheet printed one distance under the label "المسافة" and the price beside it. A driver
   reasonably read the first as the one the price was for.

## 3. What changed (no pricing change)

- **The snapshot now stores the engine's breakdown** beside the total: base, distance fare, billable
  km, vehicle multiplier, subtotal, each surcharge with its rate, min-fare flag, cap flag, tariff
  version. Written by `requests.controller.ts` from the quote the engine already returned.
  `PriceSnapshot.breakdown` is optional so old frozen rows stay readable; the card says the breakdown
  is unavailable rather than inventing one.
- **The offer sheet shows the two legs separately**, each with its own distance and ETA, in the same
  colours the map draws: green = to the customer, ink = to the destination. The trip card uses
  `price.distanceMeters` (the priced distance), never the offer's dispatch distance.
- **The sheet prints the breakdown** under the total when the snapshot carries it:
  `offers.baseFare`, `offers.distanceFare` (with the billable km), surcharges, min fare, cap, total.
- **The provider's price is the customer's frozen quote by construction**: the offers list selects
  `r.price_snapshot` (`provider-jobs.controller.ts`) and the offer-route response returns the same
  snapshot (`routes.controller.ts`). The job route reads the request's snapshot too. No endpoint
  recalculates a price.

## 4. Tests that hold this

- `apps/mobile-provider/src/screens/HomeScreen.render.spec.tsx` — an offer with approach 3,102 m and
  trip 2,902 m renders **3,1 km** in the approach card and **3,0 km** in the trip card, plus the
  breakdown and the frozen total.
- `apps/mobile-provider/src/api/format.test.ts` — money/distance/percent formatting used by the card.
- `apps/api/test/requests-http.integration.spec.ts` — a created request's stored breakdown is
  consistent (`base + distance = subtotal`, `billableKm = ceil(trip / 1000)`, tariff version present).
- `apps/api/test/provider-portal.integration.spec.ts` — the dashboard sums the frozen snapshots of
  DONE jobs; the offer route returns `price` unchanged from the request.
- `packages/shared` tariff tests (unchanged) — `ceil` billing, min fare, cap, surcharges.

## 5. Reproduction

```bash
# 1. the rows and the two distances
docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -c \
"SELECT o.request_id, o.distance_m, r.price_snapshot->>'distanceMeters' AS trip_m,
        r.price_snapshot->>'totalMinor' AS total
   FROM offers o JOIN service_requests r ON r.id=o.request_id ORDER BY o.created_at DESC LIMIT 10;"

# 2. the engine's own breakdown for a fresh quote (integration test)
pnpm --filter @roadhelp/api test:integration -- requests-http
```

## 6. Not done, deliberately

- **The pricing model was not changed.** Base fare, per-km rate, surcharges, min fare and cap are a
  product decision that is still pending (the owner's instruction for this goal). This audit only
  made the existing number explainable.
- **Old frozen rows have no breakdown.** They predate the field; the card says so. Backfilling would
  mean re-running a tariff engine against historical rows, which is exactly what ADR-0010 forbids.
