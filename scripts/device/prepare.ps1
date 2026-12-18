# pnpm device:prepare [-Emulator] [-NoStart]
#
# LAN mode (default): verify Docker and the stack, expose the API on the LAN through an OVERRIDE
# file, detect the PC's IPv4, write the app's URL, print the exact firewall rule, and start Metro
# with the QR code for the development build.
#
# Emulator mode (-Emulator): no LAN exposure and no firewall rule. The Android emulator reaches the
# host's loopback at 10.0.2.2, so the app is pointed at http://10.0.2.2:4000/v1 (API) and
# http://10.0.2.2:8083/region ({z}/{x}/{y} vector tiles). Metro runs on 127.0.0.1:8082 and the
# script asks `adb reverse` to make that address reachable from inside the emulator.
#
# It does NOT edit the firewall and does NOT edit compose/docker-compose.yml.

param(
    [switch]$NoStart,
    [switch]$Emulator
)

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot

Write-Host "== RoadHelp device test: prepare =="

# Metro's FallbackWatcher (no watchman on Windows) calls lstat on every node_modules entry. One EACCES
# there aborts the dev server with a stack trace that names a single shim. Check the tree first and say
# what is wrong before Metro starts; `.bin`/`.cache` are ignored by metro.config.js, so unreadable
# entries only there are warnings.
function Start-MetroOrExplain([string[]]$StartArgs) {
    Write-Host "Starting Metro..."
    & pnpm @StartArgs
    $code = $LASTEXITCODE
    if ($code -eq 0) { return }
    Write-Host ""
    Write-Host "Metro exited with code $code." -ForegroundColor Red
    Write-Host "If the output above names EACCES / permission denied in node_modules:"
    Write-Host "  1. pnpm device:doctor    (prints every unreadable path)"
    Write-Host "  2. close the program or antivirus scan holding it, or run pnpm install --force."
    Write-Host "If it names port 8082, stop the other Metro process and retry."
    exit $code
}

function Assert-NodeModulesReadable {
    Write-Host "Checking node_modules readability (Metro crawls it without watchman)..."
    $scan = Test-NodeModulesReadable
    $ignoredBins = @()
    $blocking = @()
    foreach ($path in $scan.Unreadable) {
        if (Test-MetroIgnoredBinPath $path) {
            $ignoredBins += $path
        } else {
            $blocking += $path
        }
    }
    foreach ($path in $ignoredBins) {
        Write-Host "  ignored by Metro (.bin/.cache): $path" -ForegroundColor Yellow
    }
    if ($blocking.Count -gt 0) {
        Write-Host ""
        Write-Host "Metro cannot start: Windows refused to read these node_modules entries:" -ForegroundColor Red
        foreach ($path in $blocking) {
            Write-Host "  $path" -ForegroundColor Red
        }
        Write-Host ""
        Write-Host "These are outside the .bin/.cache trees Metro ignores, so the crawler will fail."
        Write-Host "Close the program or antivirus scan holding them, or run 'pnpm install --force',"
        Write-Host "then retry. 'pnpm device:doctor' prints the same list."
        exit 1
    }
    if ($scan.Truncated) {
        Write-Host "  scan stopped at $($scan.Entries) entries; the rest was not checked." -ForegroundColor Yellow
    } else {
        Write-Host "  $($scan.Entries) entries scanned; none blocking." -ForegroundColor Green
    }
}

Assert-Docker
Assert-NodeModulesReadable

$apiStatus = (& docker ps --filter "name=roadhelp-api" --format "{{.Status}}") -join ""
if ($apiStatus -notmatch "healthy") {
    Write-Host "The API container is not running/healthy; starting the stack (first start can take minutes)..."
    Invoke-Compose -Arguments @("up", "-d")
}
Wait-Api
Stop-IfApiStale

$workerStatus = (& docker ps --filter "name=roadhelp-worker" --format "{{.Status}}") -join ""
if ($workerStatus -notmatch "Up") {
    Write-Host "The worker is not running; starting it so dispatch can create offers..."
    Invoke-Compose -Arguments @("up", "-d", "worker")
}

if ($Emulator) {
    # 10.0.2.2 is the emulator's NAT alias for the HOST's 127.0.0.1, which is where the base compose
    # file already publishes the API (and the XYZ tile server on 8083). So no LAN override and no
    # firewall rule: exposing the API to the Wi-Fi network is unnecessary for an emulator and would
    # only widen the development surface.
    $apiUrl = $script:EmulatorApiUrl
    $tilesUrl = $script:EmulatorTilesUrl
    $glyphsUrl = "http://10.0.2.2:8081/tiles/glyphs"
    Write-Host "Emulator mode: the app will use $apiUrl (host loopback via 10.0.2.2)."
    Write-Host "No LAN override and no firewall rule are needed; the base compose bindings stay 127.0.0.1."

    $tilesStatus = (& docker ps --filter "name=roadhelp-tiles-xyz" --format "{{.Status}}") -join ""
    if ($tilesStatus -notmatch "Up") {
        Write-Host "Starting the XYZ tile server (the map needs {z}/{x}/{y} tiles; PMTiles is not read natively)..."
        Invoke-Compose -Arguments @("--profile", "maps", "up", "-d", "tiles-xyz", "tileserver")
    }

    try {
        Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8083/region/13/4219/3210.mvt" -TimeoutSec 4 | Out-Null
        Write-Host "The tile server answers on 127.0.0.1:8083 (the emulator reads it at 10.0.2.2:8083)."
    } catch {
        Write-Host "The tile server did not answer on 127.0.0.1:8083."
        Write-Host "Build the archive first: pnpm maps:download, pnpm maps:tiles. Then start tiles-xyz."
    }
} else {
    $lanIp = Get-LanIpv4
    $apiUrl = "http://${lanIp}:4000/v1"
    $tilesUrl = "http://${lanIp}:8083/region"
    $glyphsUrl = "http://${lanIp}:8081/tiles/glyphs"
    Write-Host "PC LAN address: $lanIp"

    # The override exists only while this test runs. `!override` replaces the base 127.0.0.1 binding.
    Write-Host "Exposing the API and the XYZ tile server on the LAN (override file, base compose untouched)..."
    Invoke-Compose -WithLan -Arguments @("--profile", "maps", "up", "-d", "api", "tiles-xyz", "tileserver")
    Wait-Api

    try {
        Invoke-WebRequest -UseBasicParsing -Uri "$apiUrl/health/live" -TimeoutSec 4 | Out-Null
        Write-Host "The API answers on $apiUrl from this PC."
    } catch {
        Write-Host "The API did not answer on $apiUrl from this PC. The firewall rule below is the usual cause."
    }
}

$envLocal = Join-Path $script:RepoRoot "apps/mobile-provider/.env.local"
@(
    "# written by pnpm device:prepare; removed by pnpm device:cleanup"
    "EXPO_PUBLIC_API_URL=$apiUrl"
    "EXPO_PUBLIC_TILES_URL=$tilesUrl"
    "EXPO_PUBLIC_GLYPHS_URL=$glyphsUrl"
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

# 8082, not Metro's default 8081: the compose stack publishes a tile server on 8081, so the default
# would make Metro fight a container for the port.
if ($Emulator) {
    # `adb reverse` makes the emulator's own 127.0.0.1:8082 the host's Metro, which is what the
    # development client opens. adb is usually NOT on PATH, so the SDK is discovered from
    # ANDROID_HOME / %LOCALAPPDATA%\Android\Sdk instead of assuming `adb` resolves.
    try {
        $adbPath = Get-AdbPath
        $serial = Get-AdbDeviceSerial -EmulatorOnly
        & $adbPath -s $serial reverse tcp:8082 tcp:8082 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "adb reverse tcp:8082 -> this PC on $serial, so the emulator can open exp://127.0.0.1:8082."
        } else {
            Write-Host "adb found at $adbPath but the reverse tunnel failed on $serial."
        }
    } catch {
        Write-Host "No running emulator answered adb ($($_.Exception.Message)). The emulator can still open http://10.0.2.2:8082."
    }

    Write-Host ""
    Write-Host "Emulator checklist:"
    Write-Host "  1. A development APK is installed in the emulator (one-time: pnpm device:build, then adb install)."
    Write-Host "  2. An x86_64 AVD is running (the EAS development profile builds all ABIs, x86_64 included)."
    Write-Host "  3. Sign in with a seeded provider, e.g. +213555000101."
    Write-Host "  4. Read a code with 'pnpm device:otp +213555000101'."
    Write-Host ""

    $env:EXPO_PUBLIC_API_URL = $apiUrl
    $env:EXPO_PUBLIC_TILES_URL = $tilesUrl
    $env:EXPO_PUBLIC_GLYPHS_URL = $glyphsUrl
    $startArgs = @("--filter", "@roadhelp/mobile-provider", "exec", "expo", "start", "--dev-client", "--localhost", "--port", "8082")
    if ($NoStart) {
        Write-Host "Start Metro with:"
        Write-Host "  pnpm --filter @roadhelp/mobile-provider exec expo start --dev-client --localhost --port 8082"
        exit 0
    }
    Write-Host "Starting Metro for the emulator (127.0.0.1:8082)."
    Start-MetroOrExplain -StartArgs $startArgs
    exit 0
}

# Every port this app needs from the phone: API, Metro, the Z/X/Y tiles and the glyph ranges.
Write-FirewallReport -Ports @(4000, 8082, 8083, 8081)


Write-Host ""
Write-Host "Phone checklist before scanning:"
Write-Host "  1. The development APK is installed (one-time: pnpm device:build, then install from the EAS link)."
Write-Host "  2. The phone is on the same Wi-Fi as this PC, and the network profile is Private."
Write-Host "  3. Sign in with a seeded provider, e.g. +213555000101."
Write-Host "  4. Run 'pnpm device:otp +213555000101' in a second terminal to print a fresh code."
Write-Host ""

$env:EXPO_PUBLIC_API_URL = $apiUrl
$env:EXPO_PUBLIC_TILES_URL = $tilesUrl
$env:EXPO_PUBLIC_GLYPHS_URL = $glyphsUrl
$startArgs = @("--filter", "@roadhelp/mobile-provider", "exec", "expo", "start", "--dev-client", "--lan", "--port", "8082")
if ($NoStart) {
    Write-Host "Start Metro with:"
    Write-Host "  pnpm --filter @roadhelp/mobile-provider exec expo start --dev-client --lan --port 8082"
    exit 0
}

Write-Host "Starting Metro. Scan the QR with the installed development build (not Expo Go)."
Start-MetroOrExplain -StartArgs $startArgs
