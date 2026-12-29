. "$PSScriptRoot/../docker.ps1"
$project = 'bm-test-refuse'; $composeFile = 'compose.yaml'
try {
  Compose build
  $id = Compose run -d -e BM_LOCAL_CONTAINER= app
  Start-Sleep -Seconds 5
  $state = docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' $id
  # cmd merges the streams; Windows PowerShell would turn stderr lines into errors.
  $log = (cmd /c "docker logs $id 2>&1") -join "`n"
  Assert ($state -eq 'exited 1') "the server stops with exit code 1 (was: $state)"
  Assert ($log -match 'Refusing to start') 'the log says why'
} finally {
  if ($id) { docker rm -f $id | Out-Null }
  Compose down -v --rmi local
}
