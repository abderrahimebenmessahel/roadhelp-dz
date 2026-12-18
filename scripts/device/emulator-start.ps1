# pnpm emulator:start [--lat 36.19] [--lng 5.41] [--avd roadhelp_google] [--apk <path>] [--serial emulator-5554]
#
# One command for the Windows emulator loop:
#   1. finds the Android SDK (ANDROID_HOME / ANDROID_SDK_ROOT / %LOCALAPPDATA%\Android\Sdk);
#   2. lists the AVDs and starts the first one (or --avd <name>), or reuses a running emulator;
#   3. waits for sys.boot_completed=1;
#   4. checks that the development APK (dz.roadhelp.provider) is installed, installs it when --apk
#      is given, and otherwise prints how to fetch the last EAS build;
#   5. runs `pnpm device:prepare -Emulator -NoStart` (writes .env.local, exposes tiles, adb reverse),
#      then starts Metro on 127.0.0.1:8082 in the background and waits for it;
#   6. sets the mock location with `adb emu geo fix <lng> <lat>`;
#   7. launches the installed development client against http://10.0.2.2:8082.
#
# The default mock location is Setif (36.19, 5.41), inside the launch region.

param()

. (Join-Path $PSScriptRoot "common.ps1")

Set-Location $script:RepoRoot

$latText = "36.19"
$lngText = "5.41"
$avdName = $null
$apkPath = $null
$serial = $null
$noMetro = $false
$noLaunch = $false
$index = 0
while ($index -lt $args.Count) {
    $flag = ([string]$args[$index]).ToLowerInvariant()
    switch ($flag) {
        "--lat" { $index++; $latText = [string]$args[$index] }
        "-lat" { $index++; $latText = [string]$args[$index] }
        "--lng" { $index++; $lngText = [string]$args[$index] }
        "-lng" { $index++; $lngText = [string]$args[$index] }
        "--avd" { $index++; $avdName = [string]$args[$index] }
        "-avd" { $index++; $avdName = [string]$args[$index] }
        "--apk" { $index++; $apkPath = [string]$args[$index] }
        "-apk" { $index++; $apkPath = [string]$args[$index] }
        "--serial" { $index++; $serial = [string]$args[$index] }
        "--no-metro" { $noMetro = $true }
        "--no-launch" { $noLaunch = $true }
        default { throw "Unknown argument '$($args[$index])'. Usage: pnpm emulator:start [--lat 36.19] [--lng 5.41] [--avd <name>] [--apk <path>] [--serial <serial>]" }
    }
    $index++
}

$invariant = [System.Globalization.CultureInfo]::InvariantCulture
$lat = [double]::Parse($latText, $invariant)
$lng = [double]::Parse($lngText, $invariant)
if ($lat -lt -90 -or $lat -gt 90) { throw "--lat $latText is outside [-90, 90]." }
if ($lng -lt -180 -or $lng -gt 180) { throw "--lng $lngText is outside [-180, 180]." }

Write-Host "== RoadHelp emulator: start =="

$sdk = Get-AndroidSdkPath
$adb = Get-AdbPath -Sdk $sdk
$emulator = Get-EmulatorPath -Sdk $sdk
Write-Host "Android SDK: $sdk"

$avds = @(Get-AndroidAvds)
if ($avds.Count -eq 0) {
    throw "No Android Virtual Devices exist. Create one once (Android Studio > Device Manager, or avdmanager create avd -n roadhelp_google -k 'system-images;android-35;google_apis;x86_64'), then retry."
}
Write-Host "AVDs: $($avds -join ', ')"
if ([string]::IsNullOrWhiteSpace($avdName)) {
    $avdName = [string]$avds[0]
} elseif ($avds -notcontains $avdName) {
    throw "AVD '$avdName' not found. Available: $($avds -join ', ')"
}

# Reuse a running emulator if one is already attached; otherwise start the chosen AVD detached.
$emulatorDevices = @()
try {
    $emulatorDevices = @(@(Get-AdbDeviceSerials) | Where-Object { $_ -like "emulator-*" })
} catch {
    $emulatorDevices = @()
}
if ($emulatorDevices.Count -gt 0) {
    if (-not [string]::IsNullOrWhiteSpace($serial) -and ($emulatorDevices -contains $serial)) {
        # Keep the serial the operator asked for.
    } else {
        $serial = [string]$emulatorDevices[0]
    }
    Write-Host "An emulator is already running ($serial); reusing it instead of starting '$avdName'."
} else {
    Write-Host "Starting AVD '$avdName'..."
    $emulatorProcess = Start-Process -FilePath $emulator `
        -ArgumentList @("-avd", $avdName, "-no-snapshot-save", "-no-boot-anim", "-gpu", "auto") `
        -PassThru
    Write-Host "  emulator PID $($emulatorProcess.Id)"
    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline -and $emulatorDevices.Count -eq 0) {
        Start-Sleep -Milliseconds 2000
        try {
            $emulatorDevices = @(@(Get-AdbDeviceSerials) | Where-Object { $_ -like "emulator-*" })
        } catch {
            $emulatorDevices = @()
        }
    }
    if ($emulatorDevices.Count -eq 0) {
        throw "The emulator did not appear in 'adb devices' within 90 seconds. Check the emulator window and hardware acceleration (emulator -accel-check)."
    }
    if (-not [string]::IsNullOrWhiteSpace($serial) -and ($emulatorDevices -contains $serial)) {
        # Keep the serial the operator asked for.
    } else {
        $serial = [string]$emulatorDevices[0]
    }
}
Write-Host "Emulator serial: $serial"
Write-Host "Waiting for Android to finish booting (sys.boot_completed)..."
Wait-AndroidBootCompleted -Serial $serial -TimeoutSeconds 300
Write-Host "  Boot complete." -ForegroundColor Green

# Keep the screen awake while the emulator is on AC power; harmless and helps manual tests.
Invoke-Adb -Arguments @("-s", $serial, "shell", "settings", "put", "global", "stay_on_while_plugged_in", "3") -AllowFailure | Out-Null

# Is the development client installed?
$packageName = "dz.roadhelp.provider"
$packageResult = Invoke-Adb -Arguments @("-s", $serial, "shell", "pm", "list", "packages", $packageName) -AllowFailure
$installed = (($packageResult.Output -join "`n") -match "package:$([regex]::Escape($packageName))")
if ($installed) {
    Write-Host "Development APK installed: $packageName" -ForegroundColor Green
} else {
    if (-not [string]::IsNullOrWhiteSpace($apkPath)) {
        if (-not (Test-Path -LiteralPath $apkPath)) {
            throw "APK not found: $apkPath"
        }
        $resolvedApk = (Resolve-Path -LiteralPath $apkPath).Path
        Write-Host "Installing development APK: $resolvedApk"
        $install = Invoke-Adb -Arguments @("-s", $serial, "install", "-r", $resolvedApk)
        Write-Host (($install.Output | Select-Object -Last 3) -join "`n")
        $verify = Invoke-Adb -Arguments @("-s", $serial, "shell", "pm", "list", "packages", $packageName) -AllowFailure
        if (($verify.Output -join "`n") -notmatch "package:$([regex]::Escape($packageName))") {
            throw "The APK installed but $packageName is still not listed. Use the development build (developmentClient: true, package dz.roadhelp.provider)."
        }
        Write-Host "Development APK installed: $packageName" -ForegroundColor Green
    } else {
        Write-Host ""
        Write-Host "The development APK ($packageName) is not installed in $serial." -ForegroundColor Yellow
        Write-Host "Fetch your last EAS development build (run inside apps/mobile-provider):"
        Write-Host ""
        Write-Host "  cd apps/mobile-provider"
        Write-Host "  pnpm dlx --ignore-scripts eas-cli@28.2.0 build:list --platform android --profile development --limit 1 --json"
        Write-Host ""
        Write-Host "In the JSON, take artifacts.buildUrl and download it, for example in PowerShell:"
        Write-Host ""
        Write-Host "  Invoke-WebRequest -Uri '<buildUrl>' -OutFile `"`$env:USERPROFILE\Downloads\roadhelp-provider-dev.apk`""
        Write-Host "  cd ../.."
        Write-Host "  pnpm emulator:start --apk `"`$env:USERPROFILE\Downloads\roadhelp-provider-dev.apk`""
        Write-Host ""
        Write-Host "Or build a fresh development APK with 'pnpm device:build'. A locally built debug APK"
        Write-Host "can also be passed: --apk apps/mobile-provider/android/app/build/outputs/apk/debug/app-debug.apk"
        throw "Development APK not installed in the emulator."
    }
}

Write-Host "Running pnpm device:prepare -Emulator -NoStart (publishes .env.local and checks freshness)..."
& pnpm device:prepare -Emulator -NoStart
if ($LASTEXITCODE -ne 0) {
    throw "pnpm device:prepare -Emulator -NoStart failed with exit code $LASTEXITCODE."
}

if (-not $noMetro) {
    $metroUrl = "http://127.0.0.1:8082/status"
    $metroRunning = $false
    try {
        $status = Invoke-WebRequest -UseBasicParsing -Uri $metroUrl -TimeoutSec 2
        if ($status.StatusCode -eq 200 -and (Get-ResponseText $status.Content) -match "packager-status:running") {
            $metroRunning = $true
        }
    } catch {
        $metroRunning = $false
    }
    if ($metroRunning) {
        Write-Host "Metro is already running on 127.0.0.1:8082; reusing it."
    } else {
        $metroLog = Join-Path $env:TEMP "roadhelp-metro.out.log"
        $metroErr = Join-Path $env:TEMP "roadhelp-metro.err.log"
        Remove-Item -Force -ErrorAction SilentlyContinue $metroLog, $metroErr
        $env:EXPO_PUBLIC_API_URL = $script:EmulatorApiUrl
        $env:EXPO_PUBLIC_TILES_URL = $script:EmulatorTilesUrl
        $env:EXPO_PUBLIC_GLYPHS_URL = "http://10.0.2.2:8081/tiles/glyphs"
        Write-Host "Starting Metro on 127.0.0.1:8082 in the background (logs: $metroLog)..."
        $metroProcess = Start-Process -FilePath "powershell.exe" `
            -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "pnpm --filter @roadhelp/mobile-provider exec expo start --dev-client --localhost --port 8082") `
            -WorkingDirectory $script:RepoRoot `
            -RedirectStandardOutput $metroLog -RedirectStandardError $metroErr `
            -WindowStyle Hidden -PassThru
        $deadline = (Get-Date).AddSeconds(180)
        while ((Get-Date) -lt $deadline) {
            if ($metroProcess.HasExited) {
                $tail = ""
                if (Test-Path $metroLog) { $tail += (Get-Content -Tail 20 $metroLog) -join "`n" }
                if (Test-Path $metroErr) { $tail += "`n" + ((Get-Content -Tail 20 $metroErr) -join "`n") }
                throw "Metro exited with code $($metroProcess.ExitCode) before it was ready.`n$tail"
            }
            try {
                $status = Invoke-WebRequest -UseBasicParsing -Uri $metroUrl -TimeoutSec 2
                if ($status.StatusCode -eq 200 -and (Get-ResponseText $status.Content) -match "packager-status:running") {
                    $metroRunning = $true
                    break
                }
            } catch {
                # Still starting.
            }
            Start-Sleep -Milliseconds 2000
        }
        if (-not $metroRunning) {
            throw "Metro did not answer $metroUrl within 180 seconds. See $metroLog"
        }
        Write-Host "  Metro ready (PID $($metroProcess.Id))." -ForegroundColor Green
    }
    # adb reverse was set by prepare; re-assert it because Metro was started after prepare's check.
    Invoke-Adb -Arguments @("-s", $serial, "reverse", "tcp:8082", "tcp:8082") -AllowFailure | Out-Null
}

Set-EmulatorGeoFix -Lat $lat -Lng $lng -Serial $serial | Out-Null

if (-not $noLaunch) {
    $deepLink = "roadhelp-provider://expo-development-client/?url=http://10.0.2.2:8082"
    Write-Host "Launching the development client: $deepLink"
    $launch = Invoke-Adb -Arguments @("-s", $serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", $deepLink) -AllowFailure
    $launchText = ($launch.Output -join "`n")
    if ($launch.ExitCode -ne 0 -or $launchText -match "(?i)error|unable to resolve|does not exist") {
        Write-Host "Deep link did not start the app: $launchText" -ForegroundColor Yellow
        Write-Host "Trying the launcher icon instead; open the project from the development client menu if needed."
        Invoke-Adb -Arguments @("-s", $serial, "shell", "monkey", "-p", $packageName, "-c", "android.intent.category.LAUNCHER", "1") | Out-Null
    }
}

Write-Host ""
Write-Host "== Emulator ready ==" -ForegroundColor Green
Write-Host "  Emulator:        $serial"
Write-Host "  Mock location:   $latText,$lngText"
Write-Host "  Metro:           http://127.0.0.1:8082 (dev client opens http://10.0.2.2:8082)"
Write-Host "  Provider login:  +213555000101  (code: pnpm device:otp +213555000101)"
Write-Host "  Next scenario:   pnpm device:scenario --lat $latText --lng $lngText --auto-select"
Write-Host "  Move mock GPS:   pnpm emulator:move --lat <lat> --lng <lng>"
Write-Host "  Drive route:     pnpm emulator:drive --speed 30"
