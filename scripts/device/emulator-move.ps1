# pnpm emulator:move --lat 36.1905 --lng 5.4105 [--serial emulator-5554]
#
# Change the Android emulator's mock GPS location. `adb emu geo fix` takes LONGITUDE then LATITUDE;
# this script fixes that order so it can never be swapped by a caller.

param()

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot

$latText = $null
$lngText = $null
$serial = $null
$index = 0
while ($index -lt $args.Count) {
    $flag = ([string]$args[$index]).ToLowerInvariant()
    switch ($flag) {
        "--lat" { $index++; $latText = [string]$args[$index] }
        "-lat" { $index++; $latText = [string]$args[$index] }
        "--lng" { $index++; $lngText = [string]$args[$index] }
        "-lng" { $index++; $lngText = [string]$args[$index] }
        "--serial" { $index++; $serial = [string]$args[$index] }
        default { throw "Unknown argument '$($args[$index])'. Usage: pnpm emulator:move --lat <lat> --lng <lng> [--serial <serial>]" }
    }
    $index++
}
if ([string]::IsNullOrWhiteSpace($latText) -or [string]::IsNullOrWhiteSpace($lngText)) {
    throw "Usage: pnpm emulator:move --lat <lat> --lng <lng> [--serial <serial>]"
}

$invariant = [System.Globalization.CultureInfo]::InvariantCulture
$lat = [double]::Parse($latText, $invariant)
$lng = [double]::Parse($lngText, $invariant)
Get-AndroidSdkPath | Out-Null
Set-EmulatorGeoFix -Lat $lat -Lng $lng -Serial $serial | Out-Null
