# Updates the app in Docker to the code in this folder: build, back up, try on a copy, replace, check, clean up.
. "$PSScriptRoot/common.ps1"
$container = Get-RunningContainer
$old = Invoke-Docker inspect -f '{{.Image}}' $container
$previous = "${image}:before-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
$trial = "$app-trial"
Invoke-Docker tag $old $previous
try {
  Write-Host 'Building the new version. The app keeps running.'
  Compose build
  # After the build, so the backup is as recent as possible.
  $backup = & "$PSScriptRoot/Backup-DockerData.ps1"

  Write-Host 'Trying the new version on a copy of the data.'
  $folder = Split-Path $backup
  $command = "cp /from/$(Split-Path $backup -Leaf) /data/backlogmatters.db && exec node dist/server.cjs"
  Invoke-Docker run -d --name $trial --network none -e BM_LOCAL_CONTAINER=1 -v "${folder}:/from:ro" "${image}:latest" sh -c $command | Out-Null
  try {
    $ready = $false
    foreach ($i in 1..60) {
      if ((Invoke-Docker inspect -f '{{.State.Running}}' $trial) -ne 'true') { break }
      & docker exec $trial node -e "fetch('http://127.0.0.1:4780/api/auth/state').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
      if ($LASTEXITCODE -eq 0) { $ready = $true; break }
      Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
      & docker logs --tail 20 $trial
      throw 'The new version did not start on a copy of the data'
    }
    $before = Get-Counts $container
    $tried = Get-Counts $trial
    if ($tried -ne $before) { throw "The new version changed the data on the copy: $before became $tried" }
  } finally { Invoke-Docker rm -f -v $trial | Out-Null }
} catch {
  # Otherwise the next start would use the version that failed.
  Invoke-Docker tag $old "${image}:latest"
  Invoke-Docker rmi $previous | Out-Null
  Write-Host 'Not updated. The running app and its data were not touched.'
  throw
}

try {
  Compose up -d
  Wait-App
  $after = Get-Counts (Get-RunningContainer)
  if ($after -ne $before) { throw "The data changed during the update: $before became $after" }
} catch {
  Write-Host "The update went wrong. To go back, restore both the image $previous and the backup $backup."
  throw
}
Write-Host "Updated. BacklogMatters is running at http://localhost:$port ($after)"
& "$PSScriptRoot/Remove-OldDockerImages.ps1"
