# pnpm device:scenario --lat 36.19 --lng 5.41 [--provider +213555000101] [--offset-km 3]
#
# Create a real customer request NEAR the coordinates you pass, confirm it (which starts dispatch),
# and make sure the seeded provider you will sign in as receives an OFFERED offer. The request type
# and vehicle class are chosen from that provider's real capabilities, so the offer is legitimate
# rather than fabricated. Other seeded providers are taken offline for the duration; `pnpm
# device:cleanup` restores whoever was online.
#
# The provider is placed at --lat/--lng (the phone's own position); the PICKUP is placed roughly
# --offset-km of REAL ROAD distance away, measured by the self-hosted OSRM. Coordinates are inside
# the launch region (Setif / Bordj Bou Arreridj + the A1 segment).
#
# The customer session comes from a minted refresh token cached in a gitignored file
# (apps/mobile-provider/.device-session.json), NOT from a fresh OTP: the OTP rate limit is correct
# behaviour and a second run inside the window must not need to weaken it.

param()

. (Join-Path $PSScriptRoot "common.ps1")

$lat = $null
$lng = $null
$providerPhone = "+213555000101"
$offsetKm = 3.0
$index = 0
while ($index -lt $args.Count) {
    switch ($args[$index]) {
        "--lat" { $index++; $lat = $args[$index] }
        "--lng" { $index++; $lng = $args[$index] }
        "--provider" { $index++; $providerPhone = $args[$index] }
        "--offset-km" { $index++; $offsetKm = [double]::Parse($args[$index], [System.Globalization.CultureInfo]::InvariantCulture) }
        default { throw "Unknown argument '$($args[$index])'. Usage: --lat <lat> --lng <lng> [--provider +213...] [--offset-km 3]" }
    }
    $index++
}
if ($null -eq $lat -or $null -eq $lng) {
    throw "Usage: pnpm device:scenario --lat 36.19 --lng 5.41 [--provider +213555000101] [--offset-km 3]"
}
$latValue = [double]::Parse($lat, [System.Globalization.CultureInfo]::InvariantCulture)
$lngValue = [double]::Parse($lng, [System.Globalization.CultureInfo]::InvariantCulture)
if ($offsetKm -lt 0) { throw "--offset-km cannot be negative." }

# The launch box, the same numbers scripts/maps/build-planetiler.sh uses.
if ($latValue -lt 35.390504 -or $latValue -gt 36.87848 -or
    $lngValue -lt 3.733793 -or $lngValue -gt 6.356484) {
    throw "Those coordinates are outside the launch region (Setif / Bordj Bou Arreridj / A1)."
}

Assert-Docker
Wait-Api
Stop-IfApiStale
$normalizedProvider = Normalize-AlgerianPhone $providerPhone

$providerRow = Invoke-Psql "SELECT p.id, p.status::text FROM providers p JOIN users u ON u.id = p.user_id WHERE u.phone_e164 = '$normalizedProvider' LIMIT 1"
if ($providerRow.Count -eq 0) {
    throw "No seeded provider with phone $normalizedProvider. Run 'pnpm seed' (or use another seeded provider)."
}
$providerParts = $providerRow[0] -split "\|"
$providerId = $providerParts[0]
$providerStatus = $providerParts[1]
if ($providerStatus -ne "VERIFIED") {
    throw "Provider $normalizedProvider is $providerStatus, not VERIFIED; a request cannot be offered to it."
}

$capabilityRow = Invoke-Psql "SELECT service_type, vehicle_class FROM provider_capabilities WHERE provider_id = '$providerId' ORDER BY service_type LIMIT 1"
if ($capabilityRow.Count -eq 0) {
    throw "Provider $normalizedProvider has no capability row; run 'pnpm seed'."
}
$capability = $capabilityRow[0] -split "\|"
$serviceType = $capability[0]
$vehicleClass = $capability[1]
$problemByService = @{
    "TOW_TO_DESTINATION"      = "ACCIDENT"
    "JUMP_START"              = "BATTERY_DEAD"
    "TYRE_CHANGE"             = "FLAT_TYRE"
    "FUEL_DELIVERY"           = "OUT_OF_FUEL"
    "MOBILE_MECHANIC_ON_SITE" = "ENGINE"
}
if (-not $problemByService.ContainsKey($serviceType)) {
    throw "Unknown service type '$serviceType' on the seeded provider."
}
$problemType = $problemByService[$serviceType]

# The seeded coverage polygons are ~2 km squares around the seed coordinate. The owner's phone is
# wherever they are, so the scenario re-centres THIS provider's coverage on the requested point for
# the duration of the test; cleanup restores the original polygon. That is a fixture, not a product
# rule, and it is why the restored WKT is recorded.
$currentCoverage = Invoke-Psql "SELECT ST_AsText(coverage::geometry) FROM providers WHERE id = '$providerId'"

$statePath = Join-Path $script:RepoRoot "apps/mobile-provider/.device-scenario.json"
$currentOnline = Invoke-Psql "SELECT id FROM providers WHERE is_online AND id <> '$providerId'"

# A PREVIOUS UN-CLEANED RUN IS THE AUTHORITY on what "before" means. Without this, running the
# scenario twice before a cleanup recorded the second run's already-modified state (only the test
# provider online, and the already-re-centred coverage), so `device:cleanup` restored nothing — which
# left the seeded CITADINE tyre provider offline and failed the customer e2e suite.
$earlier = $null
if (Test-Path $statePath) {
    try { $earlier = Get-Content -Raw -Path $statePath | ConvertFrom-Json } catch { $earlier = $null }
}
$previousOnline = @($currentOnline)
$coverageWkt = $currentCoverage[0]
if ($null -ne $earlier -and $earlier.providerId -eq $providerId) {
    $previousOnline = @(@($earlier.previousOnline) + $currentOnline |
        Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique)
    if (-not [string]::IsNullOrWhiteSpace($earlier.coverageWkt)) { $coverageWkt = $earlier.coverageWkt }
}
@{
    providerId     = $providerId
    previousOnline = @($previousOnline)
    coverageWkt    = $coverageWkt
} | ConvertTo-Json -Depth 4 | Set-Content -Encoding ASCII -Path $statePath

Write-Host "Taking other seeded providers offline and centring the test provider on your coordinates..."
Invoke-Psql "UPDATE providers SET is_online = false, updated_at = now() WHERE id <> '$providerId' AND is_online" | Out-Null
Invoke-Psql "UPDATE providers SET is_online = true, coverage = ST_Buffer(ST_SetSRID(ST_MakePoint($lngValue, $latValue), 4326)::geography, 30000), last_position = ST_SetSRID(ST_MakePoint($lngValue, $latValue), 4326)::geography, last_position_at = now(), updated_at = now() WHERE id = '$providerId'" | Out-Null

try {
    Write-Host "Placing the pickup about $offsetKm km of road distance from the provider (OSRM)..."
    $pickupPoint = Get-PickupAtRoadDistance $latValue $lngValue $offsetKm
    # Invariant formatting: this machine's culture is fr-FR, and "36,20435" reads like two numbers.
    $invariant = [System.Globalization.CultureInfo]::InvariantCulture
    Write-Host ("Pickup: {0},{1}  ({2} m by road from the provider)" -f `
        $pickupPoint.lat.ToString("N5", $invariant), $pickupPoint.lng.ToString("N5", $invariant),
        ([Math]::Round($pickupPoint.meters).ToString("N0", $invariant)))

    Write-Host "Opening the seeded customer session (minted dev token, rotated through /auth/refresh)..."
    $customerToken = Get-DevAccessToken "+213555000001"
    $headers = @{
        Authorization     = "Bearer $customerToken"
        "Idempotency-Key" = [guid]::NewGuid().ToString()
    }

    $body = @{
        problemType  = $problemType
        vehicleClass = $vehicleClass
        pickup       = @{ lat = $pickupPoint.lat; lng = $pickupPoint.lng }
        pickupManual = $true
    }
    if ($serviceType -eq "TOW_TO_DESTINATION") {
        $body.destination = @{ lat = $pickupPoint.lat + 0.01; lng = $pickupPoint.lng + 0.01 }
    }

    $created = Invoke-RestMethod -Uri "$script:ApiBase/requests" -Method Post -Headers $headers `
        -ContentType "application/json" -Body ($body | ConvertTo-Json -Depth 5)
    $requestId = $created.id
    if ([string]::IsNullOrWhiteSpace($requestId)) { throw "The API created no request id." }

    Invoke-RestMethod -Uri "$script:ApiBase/requests/$requestId/confirm" -Method Post -Headers $headers `
        -ContentType "application/json" -Body "{}" | Out-Null

    Write-Host "Request $requestId is confirmed; waiting for dispatch to offer it to the provider..."
    $offer = $null
    $lastStatus = "?"
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $statusRow = Invoke-Psql "SELECT status::text FROM service_requests WHERE id = '$requestId'"
        $lastStatus = if ($statusRow.Count -gt 0) { $statusRow[0] } else { "?" }
        $offerRow = Invoke-Psql "SELECT o.id, to_char(o.expires_at AT TIME ZONE 'UTC', 'HH24:MI:SS') FROM offers o WHERE o.request_id = '$requestId' AND o.provider_id = '$providerId' AND o.status = 'OFFERED' LIMIT 1"
        if ($offerRow.Count -gt 0) { $offer = $offerRow[0] -split "\|"; break }
        Start-Sleep -Seconds 1
    }
    if ($null -eq $offer) {
        throw "No offer for the provider after 30s (request status: $lastStatus). Is the worker healthy? Try coordinates nearer the provider."
    }

    Write-Host ""
    Write-Host "== Scenario ready =="
    Write-Host "Request:  $requestId  ($serviceType / $vehicleClass / $problemType)"
    Write-Host "Provider: $normalizedProvider"
    Write-Host "Offer:    $($offer[0])  expires at $($offer[1]) UTC"
    Write-Host ""
    Write-Host "On the phone: open the offers tab and accept. To test expiry, do nothing until the countdown ends."
    Write-Host "To test a lost race, run the same command with a second phone signed in as another seeded provider."
} catch {
    # Put the fleet and the coverage polygon back the way they were before failing; leave the state
    # file for cleanup otherwise (the provider stays online so the app immediately has work to show).
    foreach ($id in $previousOnline) {
        Invoke-Psql "UPDATE providers SET is_online = true, updated_at = now() WHERE id = '$id'" | Out-Null
    }
    Invoke-Psql "UPDATE providers SET coverage = ST_SetSRID(ST_GeomFromText('$coverageWkt'), 4326)::geography, updated_at = now() WHERE id = '$providerId'" | Out-Null
    throw
}
