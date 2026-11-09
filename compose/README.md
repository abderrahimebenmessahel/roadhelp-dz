# Local infrastructure — `docker compose`

One command brings up the whole stack:

```bash
pnpm infra:up      # docker compose -f compose/docker-compose.yml --env-file .env up -d
pnpm infra:down    # stop (volumes are kept)
pnpm infra:logs    # follow logs
```

## What each service is for

| Service        | Image                          | Port                       | Notes                                                              |
| -------------- | ------------------------------ | -------------------------- | ------------------------------------------------------------------ |
| `postgres`     | `postgis/postgis:16-3.4`       | 5432                       | primary datastore + spatial index                                  |
| `redis`        | `redis:7-alpine`               | 6379                       | queues, rate limits, presence, Socket.IO pub/sub                   |
| `minio`        | `minio/minio`                  | 9000 (API), 9001 (console) | S3-compatible object storage for documents                         |
| `minio-init`   | `minio/mc`                     | —                          | creates the bucket; private by default                             |
| `osrm`         | `osrm/osrm-backend`            | 5000                       | routing distance/ETA — **needs a graph built by `pnpm maps:osrm`** |
| `nominatim`    | `mediagis/nominatim`           | 8080                       | reverse geocoding — **needs `pnpm maps:download`**                 |
| `tileserver`   | `protomaps/compress`           | 8081                       | serves the PMTiles the PWA caches — **needs `pnpm maps:tiles`**    |
| `api`          | built from `apps/api`          | 4000                       | the NestJS app                                                     |
| `worker`       | built from `apps/worker`       | —                          | BullMQ processors                                                  |
| `web-customer` | built from `apps/web-customer` | 5173                       | customer PWA                                                       |
| `web-admin`    | built from `apps/web-admin`    | 5174                       | admin dashboard                                                    |
| `prometheus`   | `prom/prometheus`              | 9090                       | metrics                                                            |
| `grafana`      | `grafana/grafana`              | 3001                       | dashboards (provisioned from this repo)                            |

## Before the first `up`

```bash
cp .env.example .env      # then edit the passwords
pnpm maps:download        # ~1.5 GB Geofabrik Algeria extract
pnpm maps:tiles           # builds algeria.pmtiles
pnpm maps:osrm            # builds the OSRM graph (~10 min, ~1 GB)
```

The three map services are configured with a `sleep infinity` command and a long `start_period`
**on purpose**: they stay unhealthy until the graph and tiles actually exist, rather than reporting
ready and failing every routing call. When routing is unavailable the application uses the
straight-line fallback and records it — it never silently falls back to the public OSRM demo server
(ADR-0011).

## Healthchecks are real

- `postgres`: `pg_isready`
- `redis`: `redis-cli ping`
- `minio`: `mc ready local`
- `api`: `GET /v1/health/live` returns 200
- `web-*`: `wget --spider` the SPA shell
- `prometheus`/`grafana`: their own health endpoints

A service with `start_period: 3600s` is one that cannot be healthy until a large local artifact is
built by a `pnpm maps:*` command. That is intentional and documented in `docs/KNOWN-LIMITS.md`.

## Disk and memory cost

| Component                     | Approximate size |
| ----------------------------- | ---------------- |
| Geofabrik Algeria `.osm.pbf`  | ~1.5 GB          |
| `algeria.pmtiles`             | ~2-4 GB          |
| OSRM graph (`car`, `.osrm*`)  | ~1 GB            |
| Postgres + Redis + MinIO data | grows with use   |

A small laptop can run this; expect a few GB of disk. Reduce it by running only what you need:

```bash
docker compose -f compose/docker-compose.yml --env-file .env up -d postgres redis minio minio-init
```

## Not exposed to the network

Every port is bound to `127.0.0.1`. This is a development stack. Production deployment is a
Phase 7 deliverable and will have its own compose file behind a reverse proxy with TLS.
