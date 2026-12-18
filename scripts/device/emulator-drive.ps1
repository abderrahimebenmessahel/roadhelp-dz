# pnpm emulator:drive [--speed 30] [--request <uuid>] [--dwell 12] [--no-wait-loading] [--serial emulator-5554]
#
# Hands-free destination leg: interpolates the emulator's mock location along the real OSRM route from
# the scenario's pickup to its destination, emitting one `adb emu geo fix <lng> <lat>` per second
# (--interval-ms) at --speed km/h.
#
# The pickup and destination come from the last `pnpm device:scenario` run (saved in
# apps/mobile-provider/.device-scenario.json) or from --request <id> (looked up in the dev database).
#
# Sequence for a tow job:
#   1. moves to the pickup and stays there --dwell seconds (default 12) so the app's 10 s arrival
#      dwell turns EN_ROUTE into ARRIVED automatically;
#   2. waits until the request reaches LOADING (tap the load button in the app) so the app is on the
#      destination leg before moving; pass --no-wait-loading to skip;
#   3. drives the pickup -> destination route at the chosen speed; the finish prompt appears at 100 m.

param()

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot

$speedKmh = 30.0
$intervalMs = 1000
$dwellSeconds = 12.0
$waitLoading = $true
$serial = $null
$requestId = $null
$pickupLat = $null
$pickupLng = $null
$destLat = $null
$destLng = $null
$index = 0
$invariant = [System.Globalization.CultureInfo]::InvariantCulture
while ($index -lt $args.Count) {
    $flag = ([string]$args[$index]).ToLowerInvariant()
    switch ($flag) {
        "--speed" { $index++; $speedKmh = [double]::Parse([string]$args[$index], $invariant) }
        "--interval-ms" { $index++; $intervalMs = [int]::Parse([string]$args[$index], $invariant) }
        "--dwell" { $index++; $dwellSeconds = [double]::Parse([string]$args[$index], $invariant) }
        "--no-wait-loading" { $waitLoading = $false }
        "--serial" { $index++; $serial = [string]$args[$index] }
        "--request" { $index++; $requestId = [string]$args[$index] }
        default { throw "Unknown argument '$($args[$index])'. Usage: pnpm emulator:drive [--speed <km/h>] [--request <uuid>] [--dwell <seconds>] [--no-wait-loading] [--serial <serial>]" }
    }
    $index++
}
if ($speedKmh -le 0 -or $speedKmh -gt 200) { throw "--speed must be between 1 and 200 km/h." }
if ($intervalMs -lt 200) { throw "--interval-ms must be at least 200." }
if ($dwellSeconds -lt 0) { throw "--dwell cannot be negative." }

if (-not [string]::IsNullOrWhiteSpace($requestId)) {
    $parsedGuid = [guid]::Empty
    if (-not [guid]::TryParse($requestId, [ref]$parsedGuid)) {
        throw "--request must be a request UUID, received '$requestId'."
    }
}

Assert-Docker

# Resolve pickup/destination from --request or the scenario state file.
$statePath = Join-Path $script:RepoRoot "apps/mobile-provider/.device-scenario.json"
if (-not [string]::IsNullOrWhiteSpace($requestId)) {
    $row = Invoke-Psql "SELECT id, status::text, ST_Y(pickup::geometry), ST_X(pickup::geometry), COALESCE(ST_Y(destination::geometry)::text, ''), COALESCE(ST_X(destination::geometry)::text, '') FROM service_requests WHERE id = '$requestId'"
    if ($row.Count -eq 0) { throw "No request with id $requestId." }
    $parts = ([string]$row[0]) -split "\|"
    $requestId = $parts[0]
    if ([string]::IsNullOrWhiteSpace($parts[4]) -or [string]::IsNullOrWhiteSpace($parts[5])) {
        throw "Request $requestId has no destination; emulator:drive drives a pickup -> destination route (a tow request created by device:scenario)."
    }
    $pickupLat = [double]::Parse($parts[2], $invariant)
    $pickupLng = [double]::Parse($parts[3], $invariant)
    $destLat = [double]::Parse($parts[4], $invariant)
    $destLng = [double]::Parse($parts[5], $invariant)
} else {
    if (-not (Test-Path -LiteralPath $statePath)) {
        throw "No scenario state at apps/mobile-provider/.device-scenario.json. Run 'pnpm device:scenario --lat <lat> --lng <lng>' first, or pass --request <uuid>."
    }
    $state = Get-Content -Raw -Path $statePath | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace([string]$state.requestId)) {
        throw "The scenario state has no requestId. Run 'pnpm device:scenario --lat <lat> --lng <lng>' again."
    }
    $requestId = [string]$state.requestId
    if ($null -eq $state.destinationLat -or $null -eq $state.destinationLng -or
        [string]::IsNullOrWhiteSpace([string]$state.destinationLat) -or
        [string]::IsNullOrWhiteSpace([string]$state.destinationLng)) {
        throw "Request $requestId has no destination in the scenario state; emulator:drive needs a pickup -> destination tow request."
    }
    $pickupLat = [double]$state.pickupLat
    $pickupLng = [double]$state.pickupLng
    $destLat = [double]$state.destinationLat
    $destLng = [double]$state.destinationLng
}

Write-Host "== RoadHelp emulator: drive =="
Write-Host "Request:     $requestId"
Write-Host "Pickup:      $($pickupLat.ToString('F6', $invariant)),$($pickupLng.ToString('F6', $invariant))"
Write-Host "Destination: $($destLat.ToString('F6', $invariant)),$($destLng.ToString('F6', $invariant))"

$serial = Get-AdbDeviceSerial -Preferred $serial -EmulatorOnly

Write-Host "Fetching the OSRM route and building the ${speedKmh} km/h schedule..."
$routeScript = Join-Path $PSScriptRoot "route.mjs"
$routeJson = & node $routeScript `
    --from-lat ($pickupLat.ToString("R", $invariant)) --from-lng ($pickupLng.ToString("R", $invariant)) `
    --to-lat ($destLat.ToString("R", $invariant)) --to-lng ($destLng.ToString("R", $invariant)) `
    --speed ($speedKmh.ToString("R", $invariant)) --interval-ms $intervalMs.ToString($invariant)
if ($LASTEXITCODE -ne 0) {
    throw "Could not build the route schedule (node route.mjs failed with exit code $LASTEXITCODE)."
}
$schedule = ($routeJson -join "`n") | ConvertFrom-Json
$totalMeters = [double]$schedule.totalMeters
$durationSeconds = [double]$schedule.durationSeconds
Write-Host ([string]::Format($invariant, "Route: {0:N0} m, about {1:N0} s at {2} km/h ({3} samples)", $totalMeters, $durationSeconds, $speedKmh, @($schedule.samples).Count))

# 1. Move to the pickup and dwell, so auto-arrival triggers without a tap.
Set-EmulatorGeoFix -Lat $pickupLat -Lng $pickupLng -Serial $serial | Out-Null
if ($dwellSeconds -gt 0) {
    Write-Host "Waiting $dwellSeconds s at the pickup for auto-arrival (EN_ROUTE -> ARRIVED)..."
    Start-Sleep -Milliseconds ([int]($dwellSeconds * 1000))
}

# 2. Wait for LOADING so the app fetches and draws the destination leg before we move.
if ($waitLoading) {
    Write-Host "Waiting for the request to reach LOADING (tap the load button in the app; --no-wait-loading skips this)..."
    $deadline = (Get-Date).AddSeconds(180)
    $status = "?"
    while ((Get-Date) -lt $deadline) {
        $row = Invoke-Psql "SELECT status::text FROM service_requests WHERE id = '$requestId'"
        $status = if ($row.Count -gt 0) { ([string]$row[0]).Trim() } else { "?" }
        if ($status -eq "LOADING" -or $status -eq "DONE" -or $status -eq "RESOLVED") { break }
        Start-Sleep -Milliseconds 1000
    }
    if ($status -eq "DONE" -or $status -eq "RESOLVED") {
        throw "Request $requestId is already $status; start a fresh scenario to drive the route."
    }
    if ($status -ne "LOADING") {
        throw "Request $requestId did not reach LOADING within 180 s (status: $status). Tap the load button in the app or pass --no-wait-loading."
    }
    Write-Host "  Request status: $status" -ForegroundColor Green
}

# 3. Drive the route at the requested speed, emitting a mock fix per sample.
Write-Host "Driving pickup -> destination at $speedKmh km/h..."
$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$samples = @($schedule.samples)
$lastLogged = -10
for ($i = 0; $i -lt $samples.Count; $i++) {
    $sample = $samples[$i]
    $targetMs = [int]([double]$sample.atSeconds * 1000)
    while ($stopwatch.ElapsedMilliseconds -lt $targetMs) {
        $remaining = $targetMs - $stopwatch.ElapsedMilliseconds
        if ($remaining -gt 25) { Start-Sleep -Milliseconds ([Math]::Min(250, $remaining)) } else { Start-Sleep -Milliseconds 5 }
    }
    $latText = ([double]$sample.lat).ToString("F6", $invariant)
    $lngText = ([double]$sample.lng).ToString("F6", $invariant)
    Invoke-Adb -Arguments @("-s", $serial, "emu", "geo", "fix", $lngText, $latText) | Out-Null
    $elapsed = [double]$sample.atSeconds
    if (($elapsed - $lastLogged) -ge 5 -or $i -eq $samples.Count - 1) {
        $done = [double]$sample.distanceMeters
        $percent = if ($totalMeters -gt 0) { [Math]::Round(($done / $totalMeters) * 100) } else { 100 }
        Write-Host ([string]::Format($invariant, "  {0:N0} s  {1:N0}/{2:N0} m  {3}%  ({4},{5})", $elapsed, $done, $totalMeters, $percent, $latText, $lngText))
        $lastLogged = $elapsed
    }
}
$stopwatch.Stop()
Write-Host ""
Write-Host "Arrived at the destination ($($destLat.ToString('F6', $invariant)),$($destLng.ToString('F6', $invariant)))." -ForegroundColor Green
Write-Host "The app should show the finish prompt; tap the finish button to complete the job."
