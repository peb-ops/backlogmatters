. "$PSScriptRoot/../docker.ps1"
$project = 'bm-test-import'; $composeFile = 'compose.yaml'
Use-Port 4793
$from = Join-Path ([IO.Path]::GetTempPath()) "bm-import-$PID"
New-Item -ItemType Directory $from | Out-Null
# The command from the README, with a sample folder in place of ./data.
$copy = 'test ! -e /data/backlogmatters.db && cp /from/backlogmatters.db /data/'
try {
  Compose up -d --build
  Wait-App | Out-Null
  New-SampleProject
  Compose stop
  Compose cp app:/data/backlogmatters.db $from
  Compose down -v

  Compose run --rm -v "${from}:/from:ro" app sh -c $copy
  Compose up -d
  Wait-App | Out-Null
  Assert (Test-SampleProject) 'the copied project is in the new volume'

  $refused = $false
  try { Compose run --rm -v "${from}:/from:ro" app sh -c $copy } catch { $refused = $true }
  Assert $refused 'a second copy is refused, so existing data is not overwritten'
} finally {
  Compose down -v --rmi local
  Remove-Item -Recurse -Force $from
}
