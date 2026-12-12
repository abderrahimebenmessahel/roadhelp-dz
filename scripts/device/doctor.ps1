# pnpm device:doctor
#
# Cheap local preflight for the Android development build. It catches the failure that wasted an EAS
# build: React Native autolinking run from `android/` could not load Expo's react-native.config.js
# through pnpm's symlinked node_modules, fell back to the `namespace "expo.core"` in Expo's
# build.gradle, and generated an import for a class that does not exist.
#
# The check is the real thing, not a regex on source: it makes a temporary copy of the app, runs
# `expo prebuild` there, runs the exact autolinking command Gradle runs (from the generated
# `android/` directory), and asserts the resolved import names an existing ExpoModulesPackage class.

param()

. (Join-Path $PSScriptRoot "common.ps1")

$app = Join-Path $script:RepoRoot "apps/mobile-provider"
$temporary = Join-Path $env:TEMP ("roadhelp-device-doctor-" + [guid]::NewGuid().ToString("N"))

function Fail([string]$Message) {
    Write-Host ""
    Write-Host "DEVICE DOCTOR: FAIL - $Message" -ForegroundColor Red
    throw $Message
}

Write-Host "== RoadHelp device doctor =="

Write-Host "1/5 node_modules readability (Metro's fallback watcher calls lstat on every entry)..."
$scan = Test-NodeModulesReadable
Write-Host "  scanned $($scan.Entries) entries under $($scan.Root)"
if ($scan.Truncated) {
    Fail "the readability scan stopped at $($scan.Entries) entries; it is incomplete. Run 'pnpm install' and retry."
}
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
    Write-Host "  IGNORED by Metro (blockList): $path" -ForegroundColor Yellow
}
if ($blocking.Count -gt 0) {
    foreach ($path in $blocking) {
        Write-Host "  UNREADABLE: $path" -ForegroundColor Red
    }
    Fail "Windows refused to read $($blocking.Count) node_modules entr(y/ies) outside the .bin/.cache trees Metro now ignores. Metro would fail on these, and a stale package could be bundled. Close the program or antivirus scan holding the path, or run 'pnpm install --force', then retry."
}
if ($ignoredBins.Count -eq 0) {
    Write-Host "  no unreadable entries" -ForegroundColor Green
}

Push-Location $app
try {
    Write-Host "2/5 expo-doctor..."
    & pnpm dlx --ignore-scripts expo-doctor@1.21.9
    if ($LASTEXITCODE -ne 0) { Fail "expo-doctor reported a problem." }

    Write-Host "3/5 SDK version alignment (expo install --check)..."
    & pnpm exec expo install --check
    if ($LASTEXITCODE -ne 0) { Fail "expo install --check found a mismatched package." }
} finally {
    Pop-Location
}

Write-Host "4/5 temporary expo prebuild..."
$null = New-Item -ItemType Directory -Path $temporary
try {
    $copy = @(
        "app.json", "app.config.js", "eas.json", "index.js", "babel.config.js",
        "metro.config.js", "tsconfig.json", "package.json", "react-native.config.js", "src"
    )
    foreach ($item in $copy) {
        Copy-Item -Path (Join-Path $app $item) -Destination $temporary -Recurse -Force
    }

    # A junction, not a copy: the temporary project uses the real installed packages, so the check
    # exercises the same pnpm layout the build does. Removed with `rmdir` at the end so a recursive
    # delete can never follow it into the real node_modules.
    & cmd /c mklink /J "$temporary\node_modules" "$app\node_modules" | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "could not create the temporary node_modules junction." }

    Push-Location $temporary
    try {
        & (Join-Path $app "node_modules/.bin/expo.cmd") prebuild --platform android --no-install --clean
        if ($LASTEXITCODE -ne 0) { Fail "expo prebuild failed in the temporary project." }
    } finally {
        Pop-Location
    }

    $settings = Join-Path $temporary "android/settings.gradle"
    if (-not (Test-Path $settings)) { Fail "prebuild generated no android/settings.gradle." }
    $settingsText = Get-Content -Raw -Path $settings
    if ($settingsText -notmatch "useExpoModules") {
        Fail "generated settings.gradle does not call useExpoModules()."
    }

    Write-Host "5/5 autolinking resolution from the generated android/ directory..."
    $jsonText = & node (Join-Path $script:RepoRoot "scripts/device/autolinking-config.cjs") $temporary 2>&1
    if ($LASTEXITCODE -ne 0) {
        Fail "the Gradle autolinking command failed: $jsonText"
    }
    $config = ($jsonText -join "`n") | ConvertFrom-Json
    $android = $config.dependencies.expo.platforms.android
    $import = [string]$android.packageImportPath
    $instance = [string]$android.packageInstance
    $sourceDir = [string]$android.sourceDir

    if ($import -notmatch "expo\.modules\.ExpoModulesPackage") {
        Fail "autolinking resolves '$import' instead of 'import expo.modules.ExpoModulesPackage;'. This is the cloud-build failure: Expo's react-native.config.js did not load, so the generator fell back to the expo.core namespace in build.gradle."
    }
    if ($instance -notmatch "ExpoModulesPackage") {
        Fail "autolinking packageInstance is '$instance', not new ExpoModulesPackage()."
    }
    $classFile = Join-Path $sourceDir "src/main/java/expo/modules/ExpoModulesPackage.kt"
    if (-not (Test-Path $classFile)) {
        Fail "the resolved Expo source has no ExpoModulesPackage class at $classFile."
    }
    Write-Host "Resolved import: $import"
    Write-Host "Class source:   $classFile"

    Write-Host ""
    Write-Host "DEVICE DOCTOR: PASS - autolinking resolves a class that exists." -ForegroundColor Green
} finally {
    if (Test-Path (Join-Path $temporary "node_modules")) {
        & cmd /c rmdir "$temporary\node_modules" | Out-Null
    }
    if (Test-Path $temporary) {
        Remove-Item -Recurse -Force $temporary -ErrorAction SilentlyContinue
    }
}
