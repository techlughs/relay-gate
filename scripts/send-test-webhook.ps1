param(
    [string]$BaseUrl = "http://localhost:4000",
    [string]$Source = "stripe",
    [string]$TargetUrl = "https://httpbin.org/post",
    [string]$IdempotencyKey = "evt_" + [guid]::NewGuid().ToString("N").Substring(0, 12),
    [string]$Secret = ""
)

if ([string]::IsNullOrWhiteSpace($Secret)) {
    if (Test-Path ".env") {
        $envLine = Get-Content ".env" | Where-Object { $_ -match "^SIGNING_SECRET=" } | Select-Object -First 1
        if ($envLine) {
            $Secret = ($envLine -split "=", 2)[1].Trim()
        }
    }
}

if ([string]::IsNullOrWhiteSpace($Secret)) {
    Write-Error "SIGNING_SECRET not found in .env and -Secret was not passed."
    exit 1
}

$bodyObj = @{
    targetUrl = $TargetUrl
    payload   = @{
        event     = "payment.succeeded"
        amount    = 2500
        currency  = "KES"
        timestamp = (Get-Date).ToUniversalTime().ToString("o")
    }
    headers   = @{
        "X-Custom-Origin" = "relaygate-cli-test"
    }
}

$rawBody = $bodyObj | ConvertTo-Json -Depth 5 -Compress
$unixTimestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$signedPayload = "$unixTimestamp.$rawBody"

$hmac = New-Object System.Security.Cryptography.HMACSHA256
$hmac.Key = [System.Text.Encoding]::UTF8.GetBytes($Secret)
$hashBytes = $hmac.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($signedPayload))
$hexSignature = [System.BitConverter]::ToString($hashBytes).Replace("-", "").ToLowerInvariant()

$headers = @{
    "Content-Type"      = "application/json"
    "X-Idempotency-Key" = $IdempotencyKey
    "X-Relay-Timestamp" = "$unixTimestamp"
    "X-Relay-Signature" = "sha256=$hexSignature"
}

Write-Host "Sending webhook with Idempotency-Key: $IdempotencyKey" -ForegroundColor Cyan

$response = Invoke-RestMethod -Uri "$BaseUrl/api/webhooks/ingest/$Source" -Method Post -Headers $headers -Body $rawBody
$response | ConvertTo-Json -Depth 5
