. "$PSScriptRoot/../events.ps1"
try {
  $receiver = Start-Receiver 4841 ok
  Start-App 4840
  $project = Send Post '/v1/projects' @{ name = 'Hooks'; key = 'HOO' }
  Add-Webhook $project.id 'http://127.0.0.1:4841/hook'
  $item = Send Post "/v1/projects/$($project.id)/items" @{ title = 'Pay' }
  Send Post "/v1/projects/$($project.id)/items/$($item.id)/comments" @{ body = 'Hello' } | Out-Null
  Wait-Until { @((Invoke-RestMethod 'http://127.0.0.1:4841/').got).Count -eq 2 } 'the receiver gets both events'
  Start-Sleep -Seconds 2
  $got = @((Invoke-RestMethod 'http://127.0.0.1:4841/').got)
  Assert (($got.type -join ', ') -eq 'item.created, comment.added') 'they come in order, and only once'
  Assert (@($got | Where-Object { -not $_.signed }).Count -eq 0) 'the receiver can verify each signature'
} finally { Stop-App; Stop-Receiver $receiver }
