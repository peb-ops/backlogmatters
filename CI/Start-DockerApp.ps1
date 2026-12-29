# Starts the app in Docker and waits until it answers.
. "$PSScriptRoot/common.ps1"
Compose up -d
Wait-App
Write-Host "BacklogMatters is running at http://localhost:$port"
