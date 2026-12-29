# Shared by all test cases.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$headers = @{ 'X-Requested-With' = 'bm' }

function Assert($condition, [string]$message) {
  if (-not $condition) { throw "FAILED: $message" }
  Write-Host "ok: $message"
}

function Wait-App {
  foreach ($i in 1..60) {
    try { return Invoke-RestMethod "$base/api/auth/state" -TimeoutSec 2 } catch { Start-Sleep -Milliseconds 500 }
  }
  throw "The app did not answer at $base"
}

function Get-Status([string]$url, $with = @{}) {
  try { return [int](Invoke-WebRequest $url -Headers $with -UseBasicParsing).StatusCode }
  catch { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }; throw }
}

# What the server says when it refuses a request. Without a reply the connection error is thrown, so it ends up in the output of the case.
function Get-Refusal([scriptblock]$request) {
  try { & $request | Out-Null } catch { if ($_.ErrorDetails) { return $_.ErrorDetails.Message }; throw }
  throw 'The request was not refused'
}
