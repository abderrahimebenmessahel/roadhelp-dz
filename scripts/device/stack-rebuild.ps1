# pnpm stack:rebuild
#
# One command that makes the local dev stack serve the code in this checkout:
#
#   0. ensures the stack exists — postgres, redis, the monitoring services and, when the map
#      artefacts are on disk, the maps services (each web container's nginx resolves `tileserver`
#      when it starts, so the tile server must run first);
#   1. builds shared, dispatch, api, worker and both web apps on the host;
#   2. applies pending migrations with the root .env (so no exported DATABASE_URL is needed);
#   3. recreates api, worker, web-customer and web-admin with the compose command that passes
#      --project-directory and an ABSOLUTE --env-file (the fix for Docker looking for compose/.env
#      when `--env-file .env` is relative). The dev stack bind-mounts every host dist/ tree, so the
#      containers serve the host builds without needing a Docker image build (Docker's build network
#      cannot reach the npm registry on this machine, and a stale cached image was how the 4-week-old
#      customer UI survived).
#   4. waits for the four containers to be healthy and /v1/health/ready to answer ready;
#   5. prints the effective timer values from the running api and worker and refuses if they are
#      not the 60-second defaults;
#   6. prints every container with its creation time and flags any app container that is older
#      than the last commit touching what it serves.
#
# It never edits .env silently and never resets the database.

param()

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot
Write-Host "== RoadHelp stack rebuild =="

Assert-Docker

function Invoke-Step {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][string[]]$PnpmArguments
    )
    Write-Host ""
    Write-Host "==> $Label"
    & pnpm @PnpmArguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Label failed with exit code $LASTEXITCODE."
    }
}

function Wait-ContainerHealthy {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [int]$TimeoutSeconds = 240
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $status = "unknown"
    while ((Get-Date) -lt $deadline) {
        $status = ((& docker inspect --format "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}" $Name 2>$null) -join "").Trim()
        if ($status -eq "healthy") { return }
        if ($status -eq "unhealthy" -or $status -eq "exited" -or $status -eq "dead") {
            $tail = (& docker logs --tail 30 $Name 2>&1) -join "`n"
            throw "$Name is $status. Last log lines:`n$tail"
        }
        Start-Sleep -Milliseconds 1500
    }
    throw "$Name did not become healthy within $TimeoutSeconds seconds (last status: $status)."
}

# 0. Dependencies the migration and the app containers need, plus the monitoring services the compose
#    smoke waits for. `up -d` is idempotent, so this only creates what is missing: a rebuild on a
#    machine where the stack was never fully created cannot leave prometheus/grafana absent.
Write-Host ""
Write-Host "==> Ensuring postgres, redis and the monitoring services are up"
Invoke-Compose -Arguments @("up", "-d", "postgres", "redis", "prometheus", "grafana", "postgres-exporter", "redis-exporter")
Wait-ContainerHealthy -Name "roadhelp-postgres" -TimeoutSeconds 90
Wait-ContainerHealthy -Name "roadhelp-redis" -TimeoutSeconds 60

# The maps services belong to this stack whenever the map artefacts exist. They must be RUNNING
# before the web containers are created: each web app's nginx has `proxy_pass http://tileserver:80`,
# a static hostname it resolves when it starts, so a web container created without the tile server
# crash-loops and never becomes healthy. Same rule as scripts/dev/quickstart.mjs.
$mapsPresent =
    (Test-Path (Join-Path $script:RepoRoot "data\maps\region.osrm")) -and
    (Test-Path (Join-Path $script:RepoRoot "data\maps\tiles\region.pmtiles"))
$profileArguments = @()
if ($mapsPresent) {
    $profileArguments = @("--profile", "maps")
    Write-Host ""
    Write-Host "==> Ensuring the map services are up (osrm, tileserver, tiles-xyz)"
    foreach ($attempt in 1..5) {
        try {
            Invoke-Compose -Arguments (@("--profile", "maps") + @("up", "-d", "osrm", "tileserver", "tiles-xyz"))
            break
        } catch {
            # Docker Desktop can briefly refuse to rebind a just-released published port (seen on 8081).
            if ($attempt -eq 5) { throw }
            Write-Host "  map services not ready to bind yet; retrying..."
            Start-Sleep -Seconds 3
        }
    }
}

# 1. Host builds. Order matters: shared and dispatch publish dist/ that the API, worker and web
#    builds import. The web apps are built on the host because the dev stack bind-mounts their dist.
Invoke-Step "Building @roadhelp/shared" @("--filter", "@roadhelp/shared", "run", "build")
Invoke-Step "Building @roadhelp/dispatch" @("--filter", "@roadhelp/dispatch", "run", "build")
Invoke-Step "Building @roadhelp/api" @("--filter", "@roadhelp/api", "run", "build")
Invoke-Step "Building @roadhelp/worker" @("--filter", "@roadhelp/worker", "run", "build")
Invoke-Step "Building @roadhelp/web-customer" @("--filter", "@roadhelp/web-customer", "run", "build")
Invoke-Step "Building @roadhelp/web-admin" @("--filter", "@roadhelp/web-admin", "run", "build")

# 2. Pending migrations. Root db:migrate now loads .env itself (apps/api/src/db/load-env.ts).
Invoke-Step "Applying pending migrations" @("db:migrate")

# 3. Recreate the four app containers. --force-recreate makes each container's creation time current
#    and picks up any compose config change (including the bind mounts). No `docker compose build`:
#    every app container mounts the host dist/ built above, and Docker's build network cannot reach
#    the npm registry on this machine.
Write-Host ""
Write-Host "==> Recreating api, worker, web-customer and web-admin (serving the host builds)"
Invoke-Compose -Arguments ($profileArguments + @("up", "-d", "--force-recreate", "api", "worker", "web-customer", "web-admin"))

# 4. Healthy + readiness.
Write-Host ""
Write-Host "==> Waiting for containers to be healthy"
$appContainers = @("roadhelp-api", "roadhelp-worker", "roadhelp-web-customer", "roadhelp-web-admin")
foreach ($name in $appContainers) {
    Wait-ContainerHealthy -Name $name -TimeoutSeconds 240
    Write-Host "  $name healthy" -ForegroundColor Green
}

$readyBody = $null
$readyStatus = 0
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
    try {
        $readyResponse = Invoke-WebRequest -UseBasicParsing -Uri "$script:ApiBase/health/ready" -TimeoutSec 5
        $readyStatus = [int]$readyResponse.StatusCode
        $readyBody = $readyResponse.Content
        if ($readyStatus -eq 200 -and $readyBody -match '"status"\s*:\s*"ready"') { break }
    } catch {
        $readyStatus = 0
    }
    Start-Sleep -Milliseconds 1000
}
if ($readyStatus -ne 200 -or $readyBody -notmatch '"status"\s*:\s*"ready"') {
    throw "GET /v1/health/ready did not return ready (last HTTP status $readyStatus): $readyBody"
}
Write-Host ""
Write-Host "GET /v1/health/ready -> $readyStatus $readyBody" -ForegroundColor Green

# 5. Effective timers from the running containers. Worker reads PROPOSAL_TTL_SECONDS too now, so
#    the two values printed here are the values both processes actually use for this stack.
Write-Host ""
Write-Host "Effective timer values (read from the running containers):"
$timerNames = @("PROPOSAL_TTL_SECONDS", "OFFER_TIMEOUT_SECONDS", "MAX_DISPATCH_ROUNDS", "OFFER_BATCH_SIZE")
$timerProblems = @()
foreach ($container in @("roadhelp-api", "roadhelp-worker")) {
    $raw = & docker exec $container printenv @timerNames 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Could not read the environment of ${container}: $($raw -join ' ')"
    }
    $values = @($raw)
    $pairs = @()
    for ($i = 0; $i -lt $timerNames.Count; $i++) {
        $value = if ($i -lt $values.Count) { ([string]$values[$i]).Trim() } else { "<unset>" }
        $pairs += "$($timerNames[$i])=$value"
        if (($timerNames[$i] -eq "PROPOSAL_TTL_SECONDS" -or $timerNames[$i] -eq "OFFER_TIMEOUT_SECONDS") -and $value -ne "60") {
            $timerProblems += "$container has $($timerNames[$i])=$value (expected 60)"
        }
    }
    Write-Host ("  {0,-22} {1}" -f $container, ($pairs -join "  "))
}
if ($timerProblems.Count -gt 0) {
    throw ("The stack is not using the 60-second proposal/offer defaults: " + ($timerProblems -join "; ") +
        ". Set PROPOSAL_TTL_SECONDS=60 and OFFER_TIMEOUT_SECONDS=60 in the root .env, then rerun pnpm stack:rebuild. Use 'pnpm device:scenario --slow' for long manual tests instead of changing defaults.")
}

# 6. Creation times and staleness against the last commit touching what each container serves.
Write-Host ""
Write-Host "Container freshness (container creation time vs last commit touching what it serves):"
& node (Join-Path $PSScriptRoot "staleness.mjs") --all
if ($LASTEXITCODE -ne 0) {
    throw "One or more app containers are still stale after the rebuild. Inspect the table above and run the build with --no-cache if the image did not update."
}

Write-Host ""
Write-Host "Stack rebuilt and healthy." -ForegroundColor Green
Write-Host "  API ready:     $script:ApiBase/health/ready"
Write-Host "  Customer PWA:  http://localhost:5173"
Write-Host "  Admin:         http://localhost:5174"
