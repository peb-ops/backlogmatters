# Shared by the cases about saved webhook events.
. "$PSScriptRoot/server.ps1"

# The saved events, oldest first, as "item.created EVT, ...".
function Get-Events {
  $query = "const d = new (require('better-sqlite3'))(process.argv[1], { readonly: true }); console.log(d.prepare('SELECT type, payload FROM events ORDER BY id').all().map((e) => e.type + ' ' + JSON.parse(e.payload).project).join(', '))"
  Push-Location $root
  try { node -e $query (Join-Path $dataDir 'backlogmatters.db') } finally { Pop-Location }
}
