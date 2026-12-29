. "$PSScriptRoot/../ci.ps1"
Use-CiProject 'bm-test-ci-update' 4822
try {
  & "$ci/Start-DockerApp.ps1"
  Add-SampleProject
  foreach ($version in 2, 3) {
    $old = docker inspect -f '{{.Image}}' "$project-app-1"
    Set-Build "    build: { context: '$root', labels: { test: '$PID-$version' } }"
    & "$ci/Update-DockerApp.ps1"
    Assert ((docker inspect -f '{{index .Config.Labels \"test\"}}' "$project-app-1") -eq "$PID-$version") "version $version is running"
    Assert (Test-SampleProject) 'the project is still there'
    $kept = @(Get-Tags "$project-app" | Where-Object { $_ -like 'before-*' })
    Assert ($kept.Count -eq 1) 'one older image is kept'
    Assert ((docker image inspect -f '{{.Id}}' "$project-app:$($kept[0])") -eq $old) 'it is the one just replaced'
  }
  Assert ((Get-Backups).Count -eq 2) 'every update left a backup'
  Assert (-not (docker ps -aq --filter "name=$project-trial")) 'the trial container is gone'
} finally { Remove-CiProject }
