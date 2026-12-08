# pnpm device:cleanup
#
# Undo the device-test exposure: recreate the API from the BASE compose file (127.0.0.1 only), remove
# the app's written API URL, restore the seeded providers that the scenario took offline, and print
# the exact firewall rule to delete. It never edits the firewall itself.

param()

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot
Write-Host "== RoadHelp device test: cleanup =="
Assert-Docker

$statePath = Join-Path $script:RepoRoot "apps/mobile-provider/.device-scenario.json"
if (Test-Path $statePath) {
    $state = Get-Content -Raw -Path $statePath | ConvertFrom-Json
    foreach ($id in @($state.previousOnline)) {
        Invoke-Psql "UPDATE providers SET is_online = true, updated_at = now() WHERE id = '$id'" | Out-Null
    }
    if (-not [string]::IsNullOrWhiteSpace($state.coverageWkt)) {
        Invoke-Psql "UPDATE providers SET coverage = ST_SetSRID(ST_GeomFromText('$($state.coverageWkt)'), 4326)::geography, updated_at = now() WHERE id = '$($state.providerId)'" | Out-Null
    }
    Remove-Item -Force $statePath
    Write-Host "Restored the seeded providers' online flags and the test provider's coverage."
}

Write-Host "Recreating the API without the LAN override (base compose, 127.0.0.1 only)..."
Invoke-Compose -Arguments @("up", "-d", "--force-recreate", "api")
Wait-Api

$envLocal = Join-Path $script:RepoRoot "apps/mobile-provider/.env.local"
if (Test-Path $envLocal) {
    Remove-Item -Force $envLocal
    Write-Host "Removed apps/mobile-provider/.env.local."
}

if (Test-FirewallRule) {
    Write-Host ""
    Write-Host "Delete the firewall rule in an ELEVATED PowerShell (copy-paste as one line):"
    Write-Host ""
    Write-Host "  Remove-NetFirewallRule -DisplayName `"$script:FirewallRuleName`""
    Write-Host ""
} else {
    Write-Host "No firewall rule named '$script:FirewallRuleName' exists; nothing to delete."
}

Write-Host "The LAN override file (compose/docker-compose.lan.yml) is committed and kept; its EFFECT is gone."
Write-Host "Stop Metro with Ctrl+C in its terminal."
