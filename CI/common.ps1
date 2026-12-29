# Shared by the scripts in this folder. COMPOSE_PROJECT_NAME, COMPOSE_FILE and BM_PUBLISH_PORT work as they do for docker compose.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$app = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME } else { 'backlogmatters' }
$composeFile = if ($env:COMPOSE_FILE) { $env:COMPOSE_FILE } else { Join-Path $root 'compose.yaml' }
$image = "$app-app"
$port = if ($env:BM_PUBLISH_PORT) { $env:BM_PUBLISH_PORT } else { '4780' }
# Not localhost: Windows PowerShell tries IPv6 first, which adds 2 seconds to every request.
$base = "http://127.0.0.1:$port"

function Invoke-Docker {
  & docker @args
  if ($LASTEXITCODE -ne 0) { throw "docker $($args[0]) failed with exit code $LASTEXITCODE" }
}

function Compose { Invoke-Docker compose --progress quiet -p $app -f $composeFile @args }

function Get-RunningContainer {
  $id = Compose ps -q app
  if (-not $id) { throw 'The app is not running in Docker. Start it first with CI/Start-DockerApp.ps1.' }
  $id
}

function Wait-App {
  foreach ($i in 1..60) {
    try { Invoke-RestMethod "$base/api/auth/state" -TimeoutSec 2 | Out-Null; return } catch { Start-Sleep -Milliseconds 500 }
  }
  throw "The app did not answer at $base. See: docker compose logs"
}

# Runs inside a container. No double quotes: Windows PowerShell drops them when it calls a program.
# A backup is copied first, because SQLite cannot open it from a read-only folder.
$countCode = @'
let f = process.argv[1];
if (f.startsWith('/from/')) { require('fs').copyFileSync(f, '/tmp/check.db'); f = '/tmp/check.db'; }
const db = new (require('better-sqlite3'))(f);
if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('The database is damaged');
console.log(['projects', 'epics', 'items', 'comments'].map((t) => db.prepare('SELECT count(*) FROM ' + t).pluck().get() + ' ' + t).join(', '));
'@ -replace '\r?\n', ' '

# Checks the database in a running container and says how much is in it.
function Get-Counts([string]$container) { Invoke-Docker exec $container node -e $countCode /data/backlogmatters.db }
