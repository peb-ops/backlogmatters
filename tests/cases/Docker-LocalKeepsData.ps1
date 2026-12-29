. "$PSScriptRoot/../docker.ps1"
$project = 'bm-test-local'; $composeFile = 'compose.yaml'
Use-Port 4791
try {
  Compose up -d --build
  Wait-App | Out-Null
  Assert ((Compose port app 4780) -eq '127.0.0.1:4791') 'the port is published to this PC only'
  Assert ((Compose exec -T app id -u) -ne '0') 'the container does not run as root'
  New-SampleProject
  Compose down
  Compose up -d
  Wait-App | Out-Null
  Assert (Test-SampleProject) 'the project is still there after recreating the container'
} finally { Compose down -v --rmi local }
