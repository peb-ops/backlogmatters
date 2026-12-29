. "$PSScriptRoot/../ci.ps1"
Use-CiProject 'bm-test-ci-start' 4821
try {
  & "$ci/Start-DockerApp.ps1"
  Add-SampleProject
  & "$ci/Stop-DockerApp.ps1"
  Assert (-not (docker ps -q --filter "label=com.docker.compose.project=$project")) 'the app has stopped'
  & "$ci/Start-DockerApp.ps1"
  Assert (Test-SampleProject) 'the project is still there after stopping and starting'
} finally { Remove-CiProject }
