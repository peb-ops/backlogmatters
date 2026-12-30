. "$PSScriptRoot/../events.ps1"
function Get-Delivery { Invoke-Db "const e = d.prepare('SELECT * FROM events').get(); console.log(JSON.stringify({ attempts: e.attempts, waiting: !!e.next_at, minutes: e.next_at && Math.round((Date.parse(e.next_at) - Date.now()) / 60000), result: e.result }))" | ConvertFrom-Json }
try {
  $receiver = Start-Receiver 4846 fail
  Start-App 4845
  $project = Send Post '/v1/projects' @{ name = 'Hooks'; key = 'HOO' }
  Add-Webhook $project.id 'http://127.0.0.1:4846/'
  Send Post "/v1/projects/$($project.id)/items" @{ title = 'Pay' } | Out-Null
  $attempt = 0
  foreach ($minutes in 1, 5, 30, 120) {
    $attempt++
    Wait-Until { (Get-Delivery).attempts -eq $attempt } "attempt $attempt is made"
    Assert ([math]::Abs((Get-Delivery).minutes - $minutes) -le 1) "the next one is in $minutes minutes"
    # Instead of waiting that long.
    Invoke-Db "d.prepare('UPDATE events SET next_at = at').run()"
  }
  Wait-Until { (Get-Delivery).attempts -eq 5 } 'attempt 5 is made'
  Start-Sleep -Seconds 2
  $last = Get-Delivery
  Assert (-not $last.waiting -and $last.attempts -eq 5 -and $last.result -eq 'HTTP 500') 'it is given up on, with the reason'
  $got = @((Invoke-RestMethod 'http://127.0.0.1:4846/').got)
  Assert ($got.Count -eq 5 -and @($got.id | Select-Object -Unique).Count -eq 1) 'the receiver got the same id five times'
} finally { Stop-App; Stop-Receiver $receiver }
