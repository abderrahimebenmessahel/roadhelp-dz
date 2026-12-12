# Shared helpers for the Android device-test scripts.
#
# Windows PowerShell 5.1 compatible. Every command is built as an ARGUMENT ARRAY and invoked with
# `&`, because the repository path contains a space and string-built commands split it in half.

$ErrorActionPreference = "Stop"

$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
$script:ComposeBase = Join-Path $RepoRoot "compose/docker-compose.yml"
$script:ComposeLan = Join-Path $RepoRoot "compose/docker-compose.lan.yml"
$script:EnvFile = Join-Path $RepoRoot ".env"
# The API as THIS PC reaches it. These scripts always run on the PC, so they use loopback even in
# emulator mode; only the APP's URL changes. 10.0.2.2 is the Android emulator's alias for the host's
# loopback interface, and it does not exist on the PC itself.
$script:ApiBase = "http://127.0.0.1:4000/v1"
$script:EmulatorApiUrl = "http://10.0.2.2:4000/v1"
$script:EmulatorTilesUrl = "http://10.0.2.2:8083/region"
$script:FirewallRuleName = "RoadHelp device test (API 4000, Metro 8082)"

function Invoke-Compose {
    param(
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [switch]$WithLan
    )
    $files = @("-f", $script:ComposeBase)
    if ($WithLan) { $files += @("-f", $script:ComposeLan) }
    $argv = @("compose", "--project-directory", $script:RepoRoot) + $files +
        @("--env-file", $script:EnvFile) + $Arguments
    & docker @argv
    if ($LASTEXITCODE -ne 0) {
        throw "docker compose failed with exit code $LASTEXITCODE"
    }
}

function Assert-Docker {
    & docker info *> $null
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Desktop is not running. Start it, wait for 'Engine running', and retry."
    }
    if (-not (Test-Path $script:EnvFile)) {
        throw "No .env at the repository root. Run 'pnpm infra:up' once first."
    }
}

function Get-LanIpv4 {
    $routes = Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue |
        Where-Object { $_.NextHop -ne "0.0.0.0" } |
        Sort-Object RouteMetric, ifIndex
    foreach ($route in $routes) {
        $address = Get-NetIPAddress -InterfaceIndex $route.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
            Select-Object -First 1
        if ($null -ne $address) { return $address.IPAddress }
    }
    $fallback = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -like "192.168.*" -or $_.IPAddress -like "10.*" -or
            $_.IPAddress -match "^172\.(1[6-9]|2[0-9]|3[0-1])\."
        } |
        Select-Object -First 1
    if ($null -ne $fallback) { return $fallback.IPAddress }
    throw "Could not find a private IPv4 address. Connect the PC to Wi-Fi and retry."
}

function Wait-Api([int]$Seconds = 45) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri "$script:ApiBase/health/live" -TimeoutSec 3
            if ($response.StatusCode -eq 200) { return }
        } catch {
            Start-Sleep -Milliseconds 700
        }
    }
    throw "The API did not answer $script:ApiBase/health/live within $Seconds seconds."
}

function Normalize-AlgerianPhone([string]$Phone) {
    $digits = $Phone -replace "[^0-9]", ""
    if ($digits.StartsWith("213") -and $digits.Length -eq 12) { return "+$digits" }
    if ($digits.StartsWith("0") -and $digits.Length -eq 10) { return "+213" + $digits.Substring(1) }
    if ($digits.Length -eq 9) { return "+213$digits" }
    throw "Not an Algerian phone number: $Phone"
}

function Read-LatestOtp([string]$NormalizedPhone) {
    $pattern = "code for " + [regex]::Escape($NormalizedPhone) + " via [^:]+: (?<code>[0-9]{6})"
    $lines = & docker logs --tail 400 roadhelp-api 2>&1
    $match = $lines | Select-String -Pattern $pattern | Select-Object -Last 1
    if ($null -eq $match) { return $null }
    return $match.Matches[0].Groups["code"].Value
}

function Request-FreshOtp([string]$Phone) {
    $normalized = Normalize-AlgerianPhone $Phone
    $body = @{ phone = $normalized } | ConvertTo-Json
    try {
        Invoke-RestMethod -Uri "$script:ApiBase/auth/otp/request" -Method Post `
            -ContentType "application/json" -Body $body | Out-Null
    } catch {
        Write-Host "The API refused a new code (rate limit or network). Reading the latest logged code instead."
    }
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline) {
        $code = Read-LatestOtp $normalized
        if ($null -ne $code) { return @{ phone = $normalized; code = $code } }
        Start-Sleep -Milliseconds 600
    }
    throw "No OTP code appeared in 'docker logs roadhelp-api'. Tap 'send code' in the app, then retry."
}

function Get-OtpToken([string]$Phone) {
    $otp = Request-FreshOtp $Phone
    $body = @{ phone = $otp.phone; code = $otp.code; deviceName = "device-acceptance" } | ConvertTo-Json
    $session = Invoke-RestMethod -Uri "$script:ApiBase/auth/otp/verify" -Method Post `
        -ContentType "application/json" -Body $body
    if ($null -eq $session.accessToken) { throw "OTP verify returned no access token." }
    return $session.accessToken
}

# ---------------------------------------------------------------------------------------------------
# The scenario's own session: a minted refresh token, cached in a GITIGNORED file and rotated through
# the real /auth/refresh route on every run.
#
# Why not an OTP: the per-number limit is 3 requests / 15 minutes and it is correct behaviour. A second
# scenario run inside the window cannot get a code, and the "latest logged code" is then the previous,
# consumed one — exactly the 400 this fixes. The mint runs INSIDE the api container, is refused when
# NODE_ENV=production, and is not an HTTP route (apps/api/src/dev/mint-session.ts).
# ---------------------------------------------------------------------------------------------------

$script:DevSessionPath = Join-Path $script:RepoRoot "apps/mobile-provider/.device-session.json"
$script:OsrmBase = "http://127.0.0.1:5000"

function Read-DevSession {
    if (-not (Test-Path $script:DevSessionPath)) { return $null }
    try {
        return Get-Content -Raw -Path $script:DevSessionPath | ConvertFrom-Json
    } catch {
        return $null
    }
}

function Write-DevSession([string]$Phone, [string]$RefreshToken) {
    @{ phone = $Phone; refreshToken = $RefreshToken } |
        ConvertTo-Json | Set-Content -Encoding ASCII -Path $script:DevSessionPath
}

function Get-DevAccessToken([string]$Phone) {
    $normalized = Normalize-AlgerianPhone $Phone

    # 1. Try the cached token first: a rotation keeps the session and exercises the same route the app
    #    uses. A token that no longer works is not an error here; it just means mint again.
    $cached = Read-DevSession
    if ($null -ne $cached -and $cached.phone -eq $normalized -and
        -not [string]::IsNullOrWhiteSpace($cached.refreshToken)) {
        try {
            $body = @{ refreshToken = $cached.refreshToken } | ConvertTo-Json
            $rotation = Invoke-RestMethod -Uri "$script:ApiBase/auth/refresh" -Method Post `
                -ContentType "application/json" -Body $body
            Write-DevSession $normalized $rotation.refreshToken
            return $rotation.accessToken
        } catch {
            Write-Host "The cached session expired or was revoked; minting a development session..."
        }
    }

    # 2. Mint inside the api container. The script refuses NODE_ENV=production; there is no HTTP path
    #    to it. `docker exec` is the only way in.
    $json = & docker exec roadhelp-api node apps/api/dist/dev/mint-session.js $normalized 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Could not mint a development session inside roadhelp-api: $json`nBuild the API first: pnpm --filter @roadhelp/api run build"
    }
    $minted = ($json | Select-Object -Last 1) | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace($minted.refreshToken)) {
        throw "The mint script printed no refresh token: $json"
    }

    # 3. Exchange it through the REAL refresh route, so the scenario uses the same session machinery
    #    as the app and the plaintext token is rotated immediately.
    try {
        $body = @{ refreshToken = $minted.refreshToken } | ConvertTo-Json
        $rotation = Invoke-RestMethod -Uri "$script:ApiBase/auth/refresh" -Method Post `
            -ContentType "application/json" -Body $body
    } catch {
        throw "The minted token was refused by /auth/refresh: $($_.Exception.Message)"
    }
    Write-DevSession $normalized $rotation.refreshToken
    return $rotation.accessToken
}

# ---------------------------------------------------------------------------------------------------
# Road distance, from the self-hosted OSRM (never the public demo server, AGENTS.md §4).
# ---------------------------------------------------------------------------------------------------

function Get-OsrmRouteDistance([double]$FromLat, [double]$FromLng, [double]$ToLat, [double]$ToLng) {
    # `-f` with explicit invariant strings, NOT interpolation: PowerShell parsed `$ToLat?overview` as
    # one variable name, so the interpolated URL ended in "...,=false" and OSRM answered 400.
    $invariant = [System.Globalization.CultureInfo]::InvariantCulture
    $uri = "{0}/route/v1/driving/{1},{2};{3},{4}?overview=false" -f $script:OsrmBase,
        $FromLng.ToString("R", $invariant), $FromLat.ToString("R", $invariant),
        $ToLng.ToString("R", $invariant), $ToLat.ToString("R", $invariant)
    try {
        $response = Invoke-RestMethod -Uri $uri -TimeoutSec 10
    } catch {
        throw "OSRM is not reachable at $script:OsrmBase. Start the maps profile: docker compose --profile maps up -d osrm (and build the graph with pnpm maps:osrm if it is missing)."
    }
    if ($response.code -ne "Ok" -or @($response.routes).Count -eq 0) {
        throw "OSRM answered '$($response.code)' for a route from $FromLat,$FromLng to $ToLat,$ToLng."
    }
    return [double]$response.routes[0].distance
}

# Place a point roughly `-Km` ROAD distance from the provider, by walking north-east and correcting the
# straight-line guess with real OSRM answers. Six iterations are enough for ±100 m in a road network;
# the result is a real place on a real road, not a fabricated coordinate pair at the same point.
function Get-PickupAtRoadDistance([double]$Lat, [double]$Lng, [double]$Km) {
    if ($Km -le 0) {
        return @{ lat = $Lat; lng = $Lng; meters = 0.0 }
    }
    $target = $Km * 1000
    $bearing = 45 * [Math]::PI / 180
    $guessKm = $Km
    $best = $null
    for ($iteration = 0; $iteration -lt 7; $iteration++) {
        $degrees = $guessKm / 111.32
        $candidateLat = $Lat + ($degrees * [Math]::Cos($bearing))
        $candidateLng = $Lng + ($degrees * [Math]::Sin($bearing)) /
            [Math]::Cos($Lat * [Math]::PI / 180)
        $meters = Get-OsrmRouteDistance $Lat $Lng $candidateLat $candidateLng
        $best = @{ lat = $candidateLat; lng = $candidateLng; meters = $meters }
        if ([Math]::Abs($meters - $target) -le 100) { break }
        $guessKm = $guessKm * ($target / [Math]::Max($meters, 50))
        $guessKm = [Math]::Min([Math]::Max($guessKm, 0.3), 30)
    }
    return $best
}

function Invoke-Psql([string]$Sql) {
    $lines = & docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -t -A -F "|" -c $Sql 2>&1
    if ($LASTEXITCODE -ne 0) { throw "psql failed: $lines" }
    $result = @($lines | Where-Object { $_.Trim().Length -gt 0 })
    # The comma is load-bearing: PowerShell unrolls a one-element array to a scalar on return, and
    # indexing that scalar yields its first character. Callers always receive an array.
    return ,$result
}

# ---------------------------------------------------------------------------------------------------
# node_modules readability.
#
# Metro's FallbackWatcher (used when watchman is absent, which is the normal case on Windows) walks
# node_modules with `walker` and calls `lstat` on each entry. If Windows refuses that call — a file
# held while pnpm was still linking, antivirus scanning, or an ACL inherited from a sandbox — the
# watch fails with EACCES and the dev server exits. The failure names one path and hides the cause.
#
# This walk reports every entry whose attributes or directory listing cannot be read. It does NOT
# follow junctions: pnpm's links to the .pnpm store would otherwise be visited repeatedly (and could
# cycle). Limiting the walk is explicit; a truncated scan is reported as such, never as "clean".
# ---------------------------------------------------------------------------------------------------

function Test-NodeModulesReadable {
    param(
        [string]$Root = (Join-Path $script:RepoRoot "node_modules"),
        [int]$MaxEntries = 250000
    )
    $unreadable = New-Object System.Collections.Generic.List[string]
    $stack = New-Object System.Collections.Stack
    $stack.Push($Root)
    $count = 0
    $truncated = $false

    while ($stack.Count -gt 0) {
        $directory = [string]$stack.Pop()
        try {
            $entries = [System.IO.Directory]::EnumerateFileSystemEntries($directory)
            foreach ($entry in $entries) {
                $count += 1
                if ($count -gt $MaxEntries) {
                    $truncated = $true
                    break
                }
                try {
                    $attributes = [System.IO.File]::GetAttributes($entry)
                    if (($attributes -band [System.IO.FileAttributes]::Directory) -ne 0 -and
                        ($attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0) {
                        $stack.Push($entry)
                    }
                } catch {
                    # A file that vanished between enumeration and stat is not a readability problem:
                    # Metro's crawler ignores ENOENT too. Access denied and sharing violations are.
                    if (Test-IsAccessDeniedError $_) { $unreadable.Add($entry) }
                }
            }
        } catch {
            if (Test-IsAccessDeniedError $_) { $unreadable.Add($directory) }
        }
        if ($truncated) { break }
    }

    return [pscustomobject]@{
        Root = $Root
        Entries = $count
        Unreadable = $unreadable.ToArray()
        Truncated = $truncated
    }
}

# Access denied, or an I/O error that is not "the entry disappeared". Used by the walk above so a
# package manager finishing a delete does not make the doctor cry wolf. The .NET calls used here wrap
# the real exception in a MethodInvocationException, so the chain is inspected.
function Test-IsAccessDeniedError($ErrorRecord) {
    $exception = $ErrorRecord.Exception
    while ($null -ne $exception) {
        if ($exception -is [System.UnauthorizedAccessException] -or
            $exception -is [System.Security.SecurityException]) {
            return $true
        }
        if ($exception -is [System.IO.FileNotFoundException] -or
            $exception -is [System.IO.DirectoryNotFoundException]) {
            return $false
        }
        $exception = $exception.InnerException
    }
    # Unknown I/O failure (sharing violation, filter driver): fail closed and report the path.
    return $true
}

# `true` when a path lives in a `.bin` directory. Metro's blockList ignores these trees, so an
# unreadable shim there is a warning rather than a reason to stop the dev server.
function Test-MetroIgnoredBinPath([string]$Path) {
    return [bool]($Path -match "[\\/]node_modules[\\/](?:.*[\\/])?\.bin(?:[\\/]|$)")
}

# ---------------------------------------------------------------------------------------------------
# Windows Firewall: which of the ports this app needs are already allowed, and by which rule.
#
# The tile port was the failure nobody saw: the API worked, the map stayed empty, and `prepare` had
# only ever talked about ports 4000 and 8082. Every port is checked now — API, Metro, tiles, glyphs —
# and the exact elevated command lists all the missing ones in one line.
# ---------------------------------------------------------------------------------------------------

function Get-AllowedInboundPorts {
    param([Parameter(Mandatory = $true)][int[]]$Ports)

    $allowed = @{}
    $rules = Get-NetFirewallRule -Direction Inbound -Action Allow -Enabled True -ErrorAction SilentlyContinue |
        Where-Object { $_.Profile -match "Any|Private" }
    foreach ($rule in $rules) {
        $filters = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $rule -ErrorAction SilentlyContinue
        foreach ($filter in $filters) {
            if ($filter.Protocol -ne "TCP" -and $filter.Protocol -ne "6" -and $filter.Protocol -ne "Any") { continue }
            foreach ($entry in @($filter.LocalPort)) {
                foreach ($port in $Ports) {
                    if ($allowed.ContainsKey($port)) { continue }
                    if ($entry -eq "Any") {
                        $allowed[$port] = [string]$rule.DisplayName
                        continue
                    }
                    foreach ($part in ([string]$entry -split ",")) {
                        if ($part -match "^\s*(\d+)\s*-\s*(\d+)\s*$") {
                            if ($port -ge [int]$Matches[1] -and $port -le [int]$Matches[2]) {
                                $allowed[$port] = [string]$rule.DisplayName
                            }
                        } elseif ($part.Trim() -eq [string]$port) {
                            $allowed[$port] = [string]$rule.DisplayName
                        }
                    }
                }
            }
        }
    }
    return $allowed
}

function Write-FirewallReport {
    param([Parameter(Mandatory = $true)][int[]]$Ports)

    $allowed = Get-AllowedInboundPorts -Ports $Ports
    $missing = @()
    Write-Host ""
    Write-Host "Windows Firewall, inbound TCP (Private profile):"
    foreach ($port in $Ports) {
        if ($allowed.ContainsKey($port)) {
            Write-Host "  $port allowed by '$($allowed[$port])'"
        } else {
            Write-Host "  $port MISSING" -ForegroundColor Yellow
            $missing += $port
        }
    }
    if ($missing.Count -gt 0) {
        Write-Host ""
        Write-Host "Run this in an ELEVATED PowerShell (Run as administrator), copy-paste as one line:"
        Write-Host ""
        Write-Host "  New-NetFirewallRule -DisplayName `"$script:FirewallRuleName`" -Direction Inbound -Protocol TCP -LocalPort $($missing -join ',') -Action Allow -Profile Private"
        Write-Host ""
        Write-Host "The scripts never elevate themselves and never change firewall rules silently."
    } else {
        Write-Host "All four ports are already open to the private network."
    }
}

function Test-FirewallRule {
    $rule = Get-NetFirewallRule -DisplayName $script:FirewallRuleName -ErrorAction SilentlyContinue
    return ($null -ne $rule)
}

function Write-FirewallInstructions {
    Write-Host ""
    Write-Host "Windows Firewall: allow the phone to reach this PC on TCP 4000 (API) and 8082 (Metro)."
    Write-Host "Run this in an ELEVATED PowerShell (Run as administrator), copy-paste as one line:"
    Write-Host ""
    Write-Host "  New-NetFirewallRule -DisplayName `"$script:FirewallRuleName`" -Direction Inbound -Protocol TCP -LocalPort 4000,8082 -Action Allow -Profile Private"
    Write-Host ""
    Write-Host "The scripts never elevate themselves and never change firewall rules silently."
}
