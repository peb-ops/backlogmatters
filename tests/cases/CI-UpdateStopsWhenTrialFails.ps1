. "$PSScriptRoot/../ci.ps1"
Use-CiProject 'bm-test-ci-fail' 4823
try {
  & "$ci/Start-DockerApp.ps1"
  Add-SampleProject
  $state = '{{.Id}} {{.State.StartedAt}} {{.Image}}'
  $before = docker inspect -f $state "$project-app-1"
  Set-Build "    build: { dockerfile_inline: 'FROM node:24-bookworm-slim' }"
  $message = ''
  try { & "$ci/Update-DockerApp.ps1" } catch { $message = "$_" }
  Assert ($message -match 'did not start on a copy') "the update stops and says why (was: $message)"
  Assert ((docker inspect -f $state "$project-app-1") -eq $before) 'the running app was not replaced or restarted'
  Assert (Test-SampleProject) 'the project is still there'
  Assert ($before.EndsWith((docker image inspect -f '{{.Id}}' "$project-app:latest"))) 'the next start uses the version that works'
  Assert (-not (docker ps -aq --filter "name=$project-trial")) 'the trial container is gone'
} finally { Remove-CiProject }
