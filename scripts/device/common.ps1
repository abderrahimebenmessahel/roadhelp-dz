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

function Invoke-Psql([string]$Sql) {
    $lines = & docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -t -A -F "|" -c $Sql 2>&1
    if ($LASTEXITCODE -ne 0) { throw "psql failed: $lines" }
    $result = @($lines | Where-Object { $_.Trim().Length -gt 0 })
    # The comma is load-bearing: PowerShell unrolls a one-element array to a scalar on return, and
    # indexing that scalar yields its first character. Callers always receive an array.
    return ,$result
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
