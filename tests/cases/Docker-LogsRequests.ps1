. "$PSScriptRoot/../docker.ps1"
$project = 'bm-test-log'; $composeFile = 'compose.yaml'
Use-Port 4831
try {
  Compose up -d --build
  Wait-App | Out-Null
  Assert ((Get-Status "$base/api/v1/search?q=secretword") -eq 200) 'the search works'
  Assert ((Get-Status "$base/api/v1/items/999") -eq 404) 'an unknown item is not found'
  $log = (Compose logs app) -join "`n"
  Assert ($log -match '\d{4}-\d\d-\d\dT[\d:.]+Z GET /api/v1/search 200 \d+ms') 'docker compose logs shows the request'
  Assert ($log -match 'GET /api/v1/items/999 404 \d+ms') 'it shows a refused request with its status'
  Assert (-not $log.Contains('secretword')) 'the search words are left out'
  $limit = docker inspect -f '{{index .HostConfig.LogConfig.Config \"max-size\"}}' "$project-app-1"
  Assert ($limit -eq '10m') 'the size of the log is limited'
} finally { Compose down -v --rmi local }
