# Shared by the Docker-* test cases. Every case uses its own compose project, so it never touches real data.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$headers = @{ 'X-Requested-With' = 'bm' }

function Compose {
  & docker compose --progress quiet -p $project -f (Join-Path $root $composeFile) @args
  if ($LASTEXITCODE -ne 0) { throw "docker compose $args failed with exit code $LASTEXITCODE" }
}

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

function New-SampleProject {
  $body = @{ name = 'Docker sample'; key = 'DOCK' } | ConvertTo-Json
  Invoke-RestMethod "$base/api/projects" -Method Post -Headers $headers -ContentType 'application/json' -Body $body | Out-Null
}

function Test-SampleProject {
  $projects = Invoke-RestMethod "$base/api/projects"
  return @($projects | Where-Object { $_.key -eq 'DOCK' }).Count -eq 1
}

function Use-Port([int]$port) {
  $env:BM_PUBLISH_PORT = "$port"
  # Not localhost: Windows PowerShell tries IPv6 first, which adds 2 seconds to every request.
  $script:base = "http://127.0.0.1:$port"
}
