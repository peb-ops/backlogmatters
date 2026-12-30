. "$PSScriptRoot/../events.ps1"
try {
  $silent = Start-Receiver 4843 silent
  $receiver = Start-Receiver 4844 ok
  Start-App 4842
  $slow = Send Post '/v1/projects' @{ name = 'Slow'; key = 'SLO' }
  $fast = Send Post '/v1/projects' @{ name = 'Fast'; key = 'FAS' }
  Add-Webhook $slow.id 'http://127.0.0.1:4843/'
  Add-Webhook $fast.id 'http://127.0.0.1:4844/'
  Send Post "/v1/projects/$($slow.id)/items" @{ title = 'Waits' } | Out-Null
  Wait-Until { @((Invoke-RestMethod 'http://127.0.0.1:4843/').got).Count -eq 1 } 'the silent receiver has the request and does not answer'
  $clock = [Diagnostics.Stopwatch]::StartNew()
  Send Post "/v1/projects/$($slow.id)/items" @{ title = 'Second' } | Out-Null
  Send Post "/v1/projects/$($fast.id)/items" @{ title = 'Other' } | Out-Null
  Assert ($clock.Elapsed.TotalSeconds -lt 2) 'the app answers meanwhile'
  Wait-Until { @((Invoke-RestMethod 'http://127.0.0.1:4844/').got).Count -eq 1 } 'the other project is not held up'
  Assert ((Invoke-Db "console.log(d.prepare('SELECT SUM(attempts) FROM events WHERE project_id = ?').pluck().get(a[0]))" @("$($slow.id)")) -eq '0') 'the first request was still waiting all that time'
} finally { Stop-App; Stop-Receiver $silent; Stop-Receiver $receiver }
