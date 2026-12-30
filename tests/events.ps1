# Shared by the cases about webhooks and their events.
. "$PSScriptRoot/server.ps1"

# Runs JavaScript on the database of the app; `d` is the database and `a` holds the arguments.
function Invoke-Db([string]$script, [string[]]$with) {
  Push-Location $root
  try { node -e "const d = new (require('better-sqlite3'))(process.argv[1]); const a = process.argv.slice(2); $script" (Join-Path $dataDir 'backlogmatters.db') @with }
  finally { Pop-Location }
  if ($LASTEXITCODE) { throw 'The database script failed' }
}

# Put together here, because a complete one looks like a leaked Stripe secret to GitHub.
$secret = 'whsec_' + [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes('test-secret-test-secret-test-sec'))
function Add-Webhook([int]$projectId, [string]$url = 'http://127.0.0.1:1/') {
  Invoke-Db 'd.prepare(''INSERT INTO webhooks (project_id, url, secret) VALUES (?, ?, ?)'').run(...a)' @("$projectId", $url, $secret)
}

# A receiver on the port; see receiver.mjs for the kinds.
function Start-Receiver([int]$port, [string]$kind) {
  $process = Start-Process node "tests/receiver.mjs $port $kind $secret" -WorkingDirectory $root -WindowStyle Hidden -PassThru
  foreach ($i in 1..40) {
    try { Invoke-RestMethod "http://127.0.0.1:$port/" -TimeoutSec 2 | Out-Null; return $process } catch { Start-Sleep -Milliseconds 250 }
  }
  throw "The receiver did not start on port $port"
}
function Stop-Receiver($process) { if ($process -and -not $process.HasExited) { $process.Kill(); $process.WaitForExit() } }

function Wait-Until([scriptblock]$check, [string]$message) {
  foreach ($i in 1..60) { if (& $check) { Write-Host "ok: $message"; return }; Start-Sleep -Milliseconds 250 }
  throw "FAILED: $message"
}

# The saved events, oldest first, as "item.created EVT, ...".
function Get-Events {
  Invoke-Db "console.log(d.prepare('SELECT type, payload FROM events ORDER BY id').all().map((e) => e.type + ' ' + JSON.parse(e.payload).project).join(', '))"
}
