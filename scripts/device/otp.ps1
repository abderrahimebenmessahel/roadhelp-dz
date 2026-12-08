# pnpm device:otp +213555000101
#
# Request a fresh code for a seeded phone and print the six digits from the API's console channel, so
# nobody has to read `docker logs` by hand. The request goes through the real OTP endpoint; the code is
# development-only (`OTP_DELIVERER=console`, refused in production).

param(
    [Parameter(Position = 0)][string]$Phone
)

. (Join-Path $PSScriptRoot "common.ps1")

if ([string]::IsNullOrWhiteSpace($Phone)) {
    throw "Usage: pnpm device:otp +213555000101"
}

Assert-Docker
$otp = Request-FreshOtp $Phone
Write-Host ""
Write-Host "Phone: $($otp.phone)"
Write-Host "Code:  $($otp.code)"
Write-Host ""
Write-Host "Enter it in the app within 5 minutes. A code is single-use: if the app says it is wrong,"
Write-Host "run this command again for a new one."
