# Shared by the CI-* test cases that use Docker. Every case has its own compose project, so it never touches the real app.
. "$PSScriptRoot/common.ps1"
$ci = Join-Path $root 'CI'

function Use-CiProject([string]$name, [int]$port) {
  $script:project = $name
  $script:base = "http://127.0.0.1:$port"
  $script:compose = Join-Path ([IO.Path]::GetTempPath()) "$name-$PID.yaml"
  $env:COMPOSE_PROJECT_NAME = $name; $env:BM_PUBLISH_PORT = "$port"; $env:COMPOSE_FILE = $compose
  Set-Build "    build: { context: '$root', labels: { test: '$PID-1' } }"
}

# The real compose file with another build, so a case can make a new or a broken version.
function Set-Build([string]$build) {
  $text = [IO.File]::ReadAllText((Join-Path $root 'compose.yaml'))
  Assert ($text -match '(?m)^    build: \.\r?$') 'compose.yaml has the build line this test replaces'
  [IO.File]::WriteAllText($compose, ($text -replace '(?m)^    build: \.(?=\r?$)', $build.Replace('$', '$$')))
}

function Add-SampleProject {
  $body = @{ name = 'CI sample'; key = 'CIS' } | ConvertTo-Json
  Invoke-RestMethod "$base/api/v1/projects" -Method Post -Headers $headers -ContentType 'application/json' -Body $body | Out-Null
}

function Test-SampleProject { @(Invoke-RestMethod "$base/api/v1/projects" | ForEach-Object { $_ } | Where-Object key -eq 'CIS').Count -eq 1 }

function Get-Tags([string]$repository) { @(docker image ls $repository --format '{{.Tag}}') }

function Get-Backups { @(Get-ChildItem (Join-Path $root 'data/backups') -Filter "$project-*.db" -ErrorAction SilentlyContinue) }

function Remove-CiProject {
  if (Test-Path $compose) {
    docker compose --progress quiet -p $project -f $compose down -v
    Remove-Item $compose
  }
  docker image ls "$project-app" --format '{{.Repository}}:{{.Tag}}' | ForEach-Object { docker rmi -f $_ | Out-Null }
  docker image ls -q -f dangling=true -f "label=com.docker.compose.project=$project" | ForEach-Object { docker rmi -f $_ | Out-Null }
  Get-Backups | Remove-Item
}
