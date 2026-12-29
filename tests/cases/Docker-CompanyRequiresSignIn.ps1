. "$PSScriptRoot/../docker.ps1"
$project = 'bm-test-company'; $composeFile = 'compose.company.yaml'
Use-Port 4792
try {
  Compose up -d --build
  Wait-App | Out-Null
  Assert ((Get-Status "$base/api/projects") -eq 401) 'projects cannot be read without signing in'
} finally { Compose down -v --rmi local }
