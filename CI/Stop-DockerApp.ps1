# Stops the app in Docker. The data stays in its volume.
. "$PSScriptRoot/common.ps1"
Compose down
Write-Host 'BacklogMatters has stopped. Its data is kept.'
