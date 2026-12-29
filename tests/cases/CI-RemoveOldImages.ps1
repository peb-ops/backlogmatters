. "$PSScriptRoot/../ci.ps1"
Use-CiProject 'bm-test-ci-clean' 4824
$other = 'bm-test-ci-other:before-1'
function New-Image([string[]]$options) {
  # A new label every time, so every image is a different one.
  $id = "FROM node:24-bookworm-slim`nLABEL test=$([guid]::NewGuid())" | docker build -q @options -
  if ($LASTEXITCODE) { throw 'The sample image could not be built' }
  $id
}
try {
  foreach ($tag in 'before-1', 'before-2', 'before-3', 'latest') { New-Image '-t', "$project-app:$tag" | Out-Null }
  New-Image '-t', $other | Out-Null
  $unnamed = New-Image '--label', "com.docker.compose.project=$project"
  & "$ci/Remove-OldDockerImages.ps1"
  Assert (((Get-Tags "$project-app" | Sort-Object) -join ' ') -eq 'before-3 latest') 'only the current and the newest older image are left'
  Assert ((docker image ls -q --no-trunc) -notcontains $unnamed) 'an unnamed build of this app is removed'
  Assert ((Get-Tags 'bm-test-ci-other') -contains 'before-1') "another project's unused image stays"
} finally {
  docker rmi -f $other | Out-Null
  Remove-CiProject
}
