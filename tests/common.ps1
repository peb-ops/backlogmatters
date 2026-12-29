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

function Get-Status([string]$url) {
  try { return [int](Invoke-WebRequest $url -UseBasicParsing).StatusCode }
  catch { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }; throw }
}
