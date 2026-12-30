. "$PSScriptRoot/../events.ps1"
try {
  Start-App 4837
  $project = Send Post '/v1/projects' @{ name = 'Events'; key = 'EVT' }
  Add-Webhook $project.id
  $path = "/v1/projects/$($project.id)"
  $item = Send Post "$path/items" @{ title = 'Pay'; labels = @('ui') }
  Send Patch "/v1/items/$($item.id)" @{ title = 'Pay now'; labels = @('api') } | Out-Null
  Send Post "$path/items/$($item.id)/comments" @{ body = 'Hello' } | Out-Null
  $sprint = Send Post "$path/releases" @{ name = 'Sprint 1' }
  Send Post "$path/releases/$($sprint.id)/start" @{} | Out-Null
  Send Post "$path/releases/$($sprint.id)/complete" @{ moveTo = $null } | Out-Null
  Invoke-RestMethod "$base/api/v1/items/$($item.id)" -Method Delete -Headers $headers | Out-Null
  # Killed, not closed, straight after the last change.
  $app.Kill(); $app.WaitForExit()
  $expected = 'item.created EVT, item.updated EVT, comment.added EVT, sprint.started EVT, sprint.completed EVT, item.deleted EVT'
  Assert ((Get-Events) -eq $expected) 'each change saved one event, also when the server is killed'

  $app = Start-Process node 'dist/server.cjs' -WorkingDirectory $root -WindowStyle Hidden -PassThru
  Wait-App | Out-Null
  Assert (-not $app.HasExited) 'the server starts again'
  Assert ((Get-Events) -eq $expected) 'the events are still there after the restart'
} finally { Stop-App }
