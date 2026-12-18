# pnpm device:scenario --lat 36.19 --lng 5.41 [--provider +213555000101] [--offset-km 3]
#                      [--auto-select] [--delay-seconds 3] [--slow] [--slow-seconds 600] [--slow-minutes 15]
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
# --auto-select (development only, refused when the API is production): after the provider answers
#   on the phone, wait --delay-seconds (default 3) and select the cheapest proposal through the real
#   customer API, so the provider side can be tested without opening the PWA.
# --slow (development only): extend this request's offer and proposal expiry timers while the script
#   runs (default 600 s each, 15 min total) instead of editing the database by hand. The 60-second
#   defaults in .env and the running containers stay untouched.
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
$autoSelect = $false
$delaySeconds = 3
$slow = $false
$slowSeconds = 600
$slowMinutes = 15
$index = 0
while ($index -lt $args.Count) {
    switch ($args[$index]) {
        "--lat" { $index++; $lat = $args[$index] }
        "--lng" { $index++; $lng = $args[$index] }
        "--provider" { $index++; $providerPhone = $args[$index] }
        "--offset-km" { $index++; $offsetKm = [double]::Parse($args[$index], [System.Globalization.CultureInfo]::InvariantCulture) }
        "--auto-select" { $autoSelect = $true }
        "--delay-seconds" { $index++; $delaySeconds = [int]::Parse($args[$index], [System.Globalization.CultureInfo]::InvariantCulture) }
        "--slow" { $slow = $true }
        "--slow-seconds" { $index++; $slowSeconds = [int]::Parse($args[$index], [System.Globalization.CultureInfo]::InvariantCulture) }
        "--slow-minutes" { $index++; $slowMinutes = [int]::Parse($args[$index], [System.Globalization.CultureInfo]::InvariantCulture) }
        default { throw "Unknown argument '$($args[$index])'. Usage: --lat <lat> --lng <lng> [--provider +213...] [--offset-km 3] [--auto-select] [--delay-seconds 3] [--slow] [--slow-seconds 600] [--slow-minutes 15]" }
    }
    $index++
}
if ($null -eq $lat -or $null -eq $lng) {
    throw "Usage: pnpm device:scenario --lat 36.19 --lng 5.41 [--provider +213555000101] [--offset-km 3] [--auto-select] [--slow]"
}
$latValue = [double]::Parse($lat, [System.Globalization.CultureInfo]::InvariantCulture)
$lngValue = [double]::Parse($lng, [System.Globalization.CultureInfo]::InvariantCulture)
if ($offsetKm -lt 0) { throw "--offset-km cannot be negative." }
if ($delaySeconds -lt 0) { throw "--delay-seconds cannot be negative." }
if ($slowSeconds -lt 60) { throw "--slow-seconds must be at least 60." }
if ($slowMinutes -lt 1) { throw "--slow-minutes must be at least 1." }

# The launch box, the same numbers scripts/maps/build-planetiler.sh uses.
if ($latValue -lt 35.390504 -or $latValue -gt 36.87848 -or
    $lngValue -lt 3.733793 -or $lngValue -gt 6.356484) {
    throw "Those coordinates are outside the launch region (Setif / Bordj Bou Arreridj / A1)."
}

Assert-Docker
if ($autoSelect -or $slow) {
    Assert-Development -Reason ($(if ($autoSelect) { "--auto-select" } else { "--slow" }))
}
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

function Get-RequestStatusText([string]$Id) {
    $rows = Invoke-Psql "SELECT status::text FROM service_requests WHERE id = '$Id'"
    if ($rows.Count -eq 0) { return $null }
    return ([string]$rows[0]).Trim()
}

function Get-OpenProposalRows([string]$Id) {
    $rows = Invoke-Psql "SELECT p.id, p.price_minor FROM offer_proposals p JOIN offers o ON o.id = p.offer_id WHERE p.request_id = '$Id' AND p.status = 'ACTIVE' AND o.status = 'PROPOSED' AND p.expires_at > now() ORDER BY p.price_minor ASC, p.created_at ASC"
    return @($rows)
}

# Extend ONLY this request's open offer/proposal expiries in PostgreSQL. The stack defaults in .env
# and the running containers stay at 60 seconds; this is the --slow fixture that replaces manual
# UPDATE statements during a walk.
function Extend-RequestTimers([string]$Id, [int]$Seconds) {
    $offers = Invoke-Psql "WITH u AS (UPDATE offers SET expires_at = now() + ($Seconds * interval '1 second') WHERE request_id = '$Id' AND status = 'OFFERED' RETURNING 1) SELECT count(*) FROM u"
    $proposals = Invoke-Psql "WITH u AS (UPDATE offer_proposals SET expires_at = now() + ($Seconds * interval '1 second') WHERE request_id = '$Id' AND status = 'ACTIVE' RETURNING 1) SELECT count(*) FROM u"
    $offerCount = if ($offers.Count -gt 0) { [int]([string]$offers[0]) } else { 0 }
    $proposalCount = if ($proposals.Count -gt 0) { [int]([string]$proposals[0]) } else { 0 }
    return @{ offers = $offerCount; proposals = $proposalCount }
}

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
    $destLatOut = $null
    $destLngOut = $null
    if ($serviceType -eq "TOW_TO_DESTINATION") {
        $body.destination = @{ lat = $pickupPoint.lat + 0.01; lng = $pickupPoint.lng + 0.01 }
        $destLatOut = [double]$body.destination.lat
        $destLngOut = [double]$body.destination.lng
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

    # Persist everything later commands need (emulator:drive reads pickup/destination; cleanup reads
    # providerId/previousOnline/coverageWkt and ignores the rest).
    @{
        providerId     = $providerId
        previousOnline = @($previousOnline)
        coverageWkt    = $coverageWkt
        requestId      = $requestId
        offerId        = $offer[0]
        serviceType    = $serviceType
        vehicleClass   = $vehicleClass
        problemType    = $problemType
        providerLat    = $latValue
        providerLng    = $lngValue
        pickupLat      = [double]$pickupPoint.lat
        pickupLng      = [double]$pickupPoint.lng
        destinationLat = $destLatOut
        destinationLng = $destLngOut
        autoSelect     = $autoSelect
        slow           = $slow
    } | ConvertTo-Json -Depth 4 | Set-Content -Encoding ASCII -Path $statePath

    $initialExtend = $null
    if ($slow) {
        $initialExtend = Extend-RequestTimers $requestId $slowSeconds
    }

    Write-Host ""
    Write-Host "== Scenario ready =="
    Write-Host "Request:  $requestId  ($serviceType / $vehicleClass / $problemType)"
    Write-Host "Provider: $normalizedProvider"
    Write-Host "Offer:    $($offer[0])  expires at $($offer[1]) UTC"
    if ($slow) {
        Write-Host "Slow mode: offer/proposal expiry extended to $slowSeconds s (watcher runs up to $slowMinutes min; defaults stay 60 s)."
    }
    Write-Host ""
    Write-Host "Customer PWA:  http://localhost:5173"
    Write-Host "Test customer: +213555000001  (login code: pnpm device:otp +213555000001)"
    Write-Host "On the phone: open the offers tab and answer the offer (accept the reference or send a proposal)."
    if (-not $autoSelect) {
        Write-Host "To test expiry, do nothing until the countdown ends. For a long manual test use --slow."
    }

    if ($autoSelect -or $slow) {
        $loopMinutes = if ($slow) { $slowMinutes } else { 3 }
        $deadline = (Get-Date).AddMinutes($loopMinutes)
        $extendEverySeconds = [Math]::Max(2, [Math]::Min(10, [int]($slowSeconds / 10)))
        $nextTimerExtend = (Get-Date).AddSeconds($extendEverySeconds)
        $lastSlowLog = Get-Date
        $proposalSeenAt = $null
        $resolved = $false
        $lastStatusText = "?"
        if ($autoSelect) {
            Write-Host "Auto-select: waiting for the provider to answer on the phone; the cheapest proposal will be selected after $delaySeconds s..."
        } else {
            Write-Host "Slow watcher: keeping this request's timers extended; press Ctrl+C when done (stops after $loopMinutes min)."
        }
        while ((Get-Date) -lt $deadline) {
            $status = Get-RequestStatusText $requestId
            if ($null -eq $status) { throw "Request $requestId disappeared while waiting." }
            $lastStatusText = $status

            if ($slow -and (Get-Date) -ge $nextTimerExtend) {
                $extended = Extend-RequestTimers $requestId $slowSeconds
                $nextTimerExtend = (Get-Date).AddSeconds($extendEverySeconds)
                if (($extended.offers -gt 0 -or $extended.proposals -gt 0) -and
                    ((Get-Date) - $lastSlowLog).TotalSeconds -ge 30) {
                    Write-Host "  slow: timers renewed to $slowSeconds s from now ($($extended.offers) offer(s), $($extended.proposals) active proposal(s))."
                    $lastSlowLog = Get-Date
                }
            }

            if ($autoSelect) {
                $openProposals = Get-OpenProposalRows $requestId
                if ($openProposals.Count -gt 0) {
                    if ($null -eq $proposalSeenAt) {
                        $proposalSeenAt = Get-Date
                        Write-Host "Provider answered ($($openProposals.Count) active proposal(s)); selecting the cheapest in $delaySeconds s..."
                    }
                    if (((Get-Date) - $proposalSeenAt).TotalSeconds -ge $delaySeconds) {
                        $customerToken = Get-DevAccessToken "+213555000001"
                        $list = Invoke-RestMethod -Uri "$script:ApiBase/requests/$requestId/proposals" `
                            -Headers @{ Authorization = "Bearer $customerToken" }
                        $candidates = @($list.proposals)
                        if ($candidates.Count -gt 0) {
                            $cheapest = $candidates |
                                Sort-Object -Property @{ Expression = { [long]$_.priceMinor } },
                                    @{ Expression = { [int]$_.etaSeconds } },
                                    @{ Expression = { [string]$_.createdAt } } |
                                Select-Object -First 1
                            $selectHeaders = @{
                                Authorization     = "Bearer $customerToken"
                                "Idempotency-Key" = [guid]::NewGuid().ToString()
                            }
                            $selected = Invoke-RestMethod -Uri "$script:ApiBase/requests/$requestId/proposals/$($cheapest.proposalId)/select" `
                                -Method Post -Headers $selectHeaders -ContentType "application/json" -Body "{}"
                            $agreedMajor = ([double]$selected.agreedPriceMinor / 100).ToString("N0", $invariant)
                            Write-Host ("Auto-selected the cheapest proposal: {0} at {1} DZD (minor {2}); request status {3}." -f `
                                $selected.proposalId, $agreedMajor, [long]$selected.agreedPriceMinor, $selected.status) -ForegroundColor Green
                            $resolved = $true
                            break
                        }
                    }
                }
            }

            if (@("ACCEPTED", "ASSIGNED", "EN_ROUTE", "ARRIVED", "LOADING", "DONE", "RESOLVED", "CANCELLED", "DISPUTED") -contains $status) {
                Write-Host "Request $requestId is now $status; timer watcher complete."
                $resolved = $true
                break
            }
            Start-Sleep -Milliseconds 1000
        }
        if (-not $resolved) {
            if ($autoSelect) {
                throw "Auto-select timed out after $loopMinutes minute(s) waiting for an answer/selection (request status: $lastStatusText). Use --slow to extend the timers for a slow manual answer."
            }
            Write-Host "Slow watcher stopped after $loopMinutes min; request $requestId is still $lastStatusText." -ForegroundColor Yellow
        }
    } else {
        Write-Host "To test a lost race, run the same command with a second phone signed in as another seeded provider."
    }
} catch {
    # Put the fleet and the coverage polygon back the way they were before failing; leave the state
    # file for cleanup otherwise (the provider stays online so the app immediately has work to show).
    foreach ($id in $previousOnline) {
        Invoke-Psql "UPDATE providers SET is_online = true, updated_at = now() WHERE id = '$id'" | Out-Null
    }
    Invoke-Psql "UPDATE providers SET coverage = ST_SetSRID(ST_GeomFromText('$coverageWkt'), 4326)::geography, updated_at = now() WHERE id = '$providerId'" | Out-Null
    throw
}
