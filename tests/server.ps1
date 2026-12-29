# Shared by the cases that run the built server (npm run build first) with an empty temporary database.
. "$PSScriptRoot/common.ps1"

function Start-App([int]$port, [switch]$Accounts) {
  $script:base = "http://127.0.0.1:$port"
  $script:dataDir = Join-Path ([IO.Path]::GetTempPath()) "bm-case-$port-$PID"
  $env:BM_PORT = "$port"; $env:BM_DATA_DIR = $dataDir; $env:BM_HOST = '127.0.0.1'
  $env:BM_ACCOUNTS = if ($Accounts) { '1' } else { '' }
  $script:app = Start-Process node 'dist/server.cjs' -WorkingDirectory $root -WindowStyle Hidden -PassThru
  Wait-App | Out-Null
  # A server already on this port would answer in place of ours.
  if ($app.HasExited) { throw "The server stopped; is port $port in use?" }
}

function Stop-App {
  if ($app -and -not $app.HasExited) { $app.Kill(); $app.WaitForExit() }
  if ($dataDir -and (Test-Path $dataDir)) { Remove-Item -Recurse -Force $dataDir }
}

function Send([string]$method, [string]$path, $body) {
  Invoke-RestMethod "$base/api$path" -Method $method -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json)
}
