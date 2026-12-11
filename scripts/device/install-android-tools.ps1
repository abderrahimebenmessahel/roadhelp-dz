# scripts/device/install-android-tools.ps1
#
# OPTIONAL, NOT RUN BY THE AGENT. The owner decides when to spend the bandwidth.
#
# Installs the Android SDK pieces the emulator workflow needs, IDEMPOTENTLY: every step checks first
# and skips what exists. Before downloading anything it prints each package and its approximate size
# (about 2 GB in total) and checks CPU virtualisation, so nothing starts by surprise.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/device/install-android-tools.ps1
#       -> prints the plan and the sizes, changes nothing
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/device/install-android-tools.ps1 -Confirm
#       -> performs the install
#
# It never accepts SDK licences for you: `sdkmanager --licenses` runs interactively and asks you.
# It never enables Hyper-V or changes the firewall; those are your decisions, printed as instructions.

param(
    [switch]$Confirm,
    [string]$SdkRoot = "$env:LOCALAPPDATA\Android\Sdk",
    [int]$ApiLevel = 35,
    [string]$BuildTools = "35.0.0",
    [string]$AvdName = "medium_phone"
)

$ErrorActionPreference = "Stop"

# Approximate installed/download sizes, from Google's package listings. Printed BEFORE any download.
$Packages = @(
    @{ Id = "cmdline-tools;latest"; SizeMB = 150; Why = "sdkmanager + avdmanager" },
    @{ Id = "platform-tools"; SizeMB = 15; Why = "adb" },
    @{ Id = "emulator"; SizeMB = 350; Why = "the emulator itself" },
    @{ Id = "platforms;android-$ApiLevel"; SizeMB = 80; Why = "compile SDK" },
    @{ Id = "build-tools;$BuildTools"; SizeMB = 60; Why = "aapt2/d8" },
    @{ Id = "system-images;android-$ApiLevel;default;x86_64"; SizeMB = 1300; Why = "the x86_64 system image" }
)
$TotalMB = 0
foreach ($package in $Packages) { $TotalMB += [int]$package.SizeMB }

Write-Host "== RoadHelp: Android emulator toolchain =="
Write-Host "SDK root: $SdkRoot"
Write-Host ""
Write-Host "Planned packages (approximate download sizes):"
foreach ($package in $Packages) {
    Write-Host ("  {0,-48} {1,6} MB  {2}" -f $package.Id, $package.SizeMB, $package.Why)
}
Write-Host ("  TOTAL about {0} MB (plus the JDK if missing)" -f $TotalMB)
Write-Host ""

# --- virtualisation -------------------------------------------------------------------------------
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$hypervisor = (Get-CimInstance Win32_ComputerSystem).HypervisorPresent
Write-Host "CPU virtualisation in firmware: $($cpu.VirtualizationFirmwareEnabled)"
Write-Host "Windows Hypervisor present:     $hypervisor"
if (-not $cpu.VirtualizationFirmwareEnabled) {
    Write-Host "WARNING: enable Intel VT-x / AMD-V in the BIOS/UEFI before starting the emulator." -ForegroundColor Yellow
}
if (-not $hypervisor) {
    Write-Host "WARNING: enable Windows Hypervisor Platform (Windows Features) or finish Android Studio's" -ForegroundColor Yellow
    Write-Host "         Device Manager driver setup, then run: `"$SdkRoot\emulator\emulator.exe`" -accel-check" -ForegroundColor Yellow
}
Write-Host ""

# --- JDK 17 ---------------------------------------------------------------------------------------
$javaHome = Get-ChildItem "$env:ProgramFiles\Eclipse Adoptium" -Directory -Filter "jdk-17*" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($null -eq $javaHome) {
    Write-Host "JDK 17: not found. The install step will run:"
    Write-Host "  winget install --id EclipseAdoptium.Temurin.17.JDK --exact --source winget --accept-source-agreements --accept-package-agreements"
} else {
    Write-Host "JDK 17: $($javaHome.FullName)"
}

if (-not $Confirm) {
    Write-Host ""
    Write-Host "DRY RUN. Nothing was downloaded or changed."
    Write-Host "Re-run with -Confirm to install the packages above (licences are asked interactively)."
    exit 0
}

# --- install --------------------------------------------------------------------------------------
$env:JAVA_HOME = if ($null -ne $javaHome) { $javaHome.FullName } else { $env:JAVA_HOME }
if ($null -eq $javaHome) {
    winget install --id EclipseAdoptium.Temurin.17.JDK --exact --source winget `
        --accept-source-agreements --accept-package-agreements
    $javaHome = Get-ChildItem "$env:ProgramFiles\Eclipse Adoptium" -Directory -Filter "jdk-17*" |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($null -eq $javaHome) { throw "JDK 17 is still missing after winget." }
    $env:JAVA_HOME = $javaHome.FullName
    $env:Path = "$($env:JAVA_HOME)\bin;$env:Path"
}

$sdkManager = Join-Path $SdkRoot "cmdline-tools/latest/bin/sdkmanager.bat"
if (-not (Test-Path $sdkManager)) {
    Write-Host "Downloading Android command-line tools (about 150 MB)..."
    $zip = Join-Path $env:TEMP "commandlinetools-win.zip"
    $url = "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    $expanded = Join-Path $env:TEMP ("cmdline-tools-" + [guid]::NewGuid().ToString("N"))
    Expand-Archive -Path $zip -DestinationPath $expanded -Force
    New-Item -ItemType Directory -Path (Join-Path $SdkRoot "cmdline-tools") -Force | Out-Null
    $target = Join-Path $SdkRoot "cmdline-tools/latest"
    if (Test-Path $target) { Remove-Item -Recurse -Force $target }
    Move-Item -Path (Join-Path $expanded "cmdline-tools") -Destination $target
    Remove-Item -Recurse -Force $expanded, $zip -ErrorAction SilentlyContinue
}

if (-not (Test-Path $sdkManager)) { throw "sdkmanager is still missing at $sdkManager." }

Write-Host ""
Write-Host "Accepting Google's SDK licences is interactive and is YOUR decision; it opens now."
& $sdkManager --sdk_root="$SdkRoot" --licenses

$ids = $Packages | ForEach-Object { $_.Id }
& $sdkManager --sdk_root="$SdkRoot" --install @ids

$avdManager = Join-Path $SdkRoot "cmdline-tools/latest/bin/avdmanager.bat"
$existing = & $avdManager list avd 2>&1
if ($existing -notmatch ("Name: " + [regex]::Escape($AvdName))) {
    Write-Host "Creating AVD '$AvdName'..."
    & $avdManager create avd --name $AvdName `
        --package "system-images;android-$ApiLevel;default;x86_64" --device medium_phone
} else {
    Write-Host "AVD '$AvdName' already exists; not touching it."
}

Write-Host ""
Write-Host "Acceleration check:"
& (Join-Path $SdkRoot "emulator/emulator.exe") -accel-check
Write-Host ""
Write-Host "Done. Start it with: pnpm device:prepare -Emulator, then open the AVD in Android Studio."
