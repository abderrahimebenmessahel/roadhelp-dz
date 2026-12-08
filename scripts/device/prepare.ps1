# pnpm device:prepare
#
# One command: verify Docker and the stack, expose the API on the LAN through an OVERRIDE file,
# detect the PC's IPv4, write the app's API URL, print the exact firewall rule, and start Metro with
# the QR code for the development build.
#
# It does NOT edit the firewall and does NOT edit compose/docker-compose.yml.

param(
    [switch]$NoStart
)

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot

Write-Host "== RoadHelp device test: prepare =="
Assert-Docker

$apiStatus = (& docker ps --filter "name=roadhelp-api" --format "{{.Status}}") -join ""
if ($apiStatus -notmatch "healthy") {
    Write-Host "The API container is not running/healthy; starting the stack (first start can take minutes)..."
    Invoke-Compose -Arguments @("up", "-d")
}
Wait-Api

$workerStatus = (& docker ps --filter "name=roadhelp-worker" --format "{{.Status}}") -join ""
if ($workerStatus -notmatch "Up") {
    Write-Host "The worker is not running; starting it so dispatch can create offers..."
    Invoke-Compose -Arguments @("up", "-d", "worker")
}

$lanIp = Get-LanIpv4
$apiUrl = "http://${lanIp}:4000/v1"
Write-Host "PC LAN address: $lanIp"

# The override exists only while this test runs. `!override` replaces the base 127.0.0.1 binding.
Write-Host "Exposing the API on the LAN (override file, base compose untouched)..."
Invoke-Compose -WithLan -Arguments @("up", "-d", "api")
Wait-Api

try {
    Invoke-WebRequest -UseBasicParsing -Uri "$apiUrl/health/live" -TimeoutSec 4 | Out-Null
    Write-Host "The API answers on $apiUrl from this PC."
} catch {
    Write-Host "The API did not answer on $apiUrl from this PC. The firewall rule below is the usual cause."
}

$envLocal = Join-Path $script:RepoRoot "apps/mobile-provider/.env.local"
@(
    "# written by pnpm device:prepare; removed by pnpm device:cleanup"
    "EXPO_PUBLIC_API_URL=$apiUrl"
) | Set-Content -Encoding ASCII -Path $envLocal
Write-Host "Wrote apps/mobile-provider/.env.local -> $apiUrl"

# Metro resolves @roadhelp/shared through its package "exports", which point at dist/. A clean clone
# that only ran `pnpm install` has no dist, and the QR would open an app that cannot resolve the
# package. Build it here rather than making that a separate mystery.
$sharedDist = Join-Path $script:RepoRoot "packages/shared/dist/index.js"
if (-not (Test-Path $sharedDist)) {
    Write-Host "packages/shared/dist is missing; building it before Metro starts..."
    & pnpm --filter "@roadhelp/shared" run build
    if ($LASTEXITCODE -ne 0) { throw "Building @roadhelp/shared failed." }
}

if (-not (Test-FirewallRule)) {
    Write-FirewallInstructions
} else {
    Write-Host "Firewall rule already present: $script:FirewallRuleName"
}

Write-Host ""
Write-Host "Phone checklist before scanning:"
Write-Host "  1. The development APK is installed (one-time: pnpm device:build, then install from the EAS link)."
Write-Host "  2. The phone is on the same Wi-Fi as this PC, and the network profile is Private."
Write-Host "  3. Sign in with a seeded provider, e.g. +213555000101."
Write-Host "  4. Run 'pnpm device:otp +213555000101' in a second terminal to print a fresh code."
Write-Host ""

$env:EXPO_PUBLIC_API_URL = $apiUrl
# 8082, not Metro's default 8081: the compose stack publishes the tile server on 8081, so the default
# would make Metro fight a container for the port.
$startArgs = @("--filter", "@roadhelp/mobile-provider", "exec", "expo", "start", "--dev-client", "--lan", "--port", "8082")
if ($NoStart) {
    Write-Host "Start Metro with:"
    Write-Host "  pnpm --filter @roadhelp/mobile-provider exec expo start --dev-client --lan --port 8082"
    exit 0
}

Write-Host "Starting Metro. Scan the QR with the installed development build (not Expo Go)."
& pnpm @startArgs
