# Saves a checked copy of the data of the running app in data/backups/ and returns its path.
. "$PSScriptRoot/common.ps1"
$container = Get-RunningContainer
$folder = Join-Path $root 'data/backups'
New-Item -ItemType Directory -Force $folder | Out-Null
$name = "$app-$(Get-Date -Format 'yyyyMMdd-HHmmss').db"
$file = Join-Path $folder $name
if (Test-Path $file) { throw "$file already exists" }
try {
  Invoke-WebRequest "$base/api/backup" -OutFile $file -UseBasicParsing
  $running = Invoke-Docker inspect -f '{{.Image}}' $container
  $counts = Invoke-Docker run --rm --network none -v "${folder}:/from:ro" $running node -e $countCode "/from/$name"
} catch {
  if (Test-Path $file) { Remove-Item $file }
  throw
}
Write-Host "Backup saved: $file ($counts)"
$file
