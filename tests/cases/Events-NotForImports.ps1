. "$PSScriptRoot/../events.ps1"
try {
  Start-App 4838
  $from = Send Post '/v1/projects' @{ name = 'From'; key = 'SRC' }
  Add-Webhook $from.id
  $story = Send Post "/v1/projects/$($from.id)/items" @{ title = 'Story'; type = 'story' }
  Send Post "/v1/projects/$($from.id)/items" @{ title = 'Task'; type = 'task'; storyId = $story.id; labels = @('ui') } | Out-Null
  $before = Get-Events
  $json = (Invoke-WebRequest "$base/api/projects/$($from.id)/export?format=json" -Headers $headers -UseBasicParsing).Content

  $to = Send Post '/v1/projects' @{ name = 'To'; key = 'DST' }
  Add-Webhook $to.id
  $done = Send Post "/projects/$($to.id)/import" @{ format = 'json'; content = $json }
  Assert ($done.items -eq 2) 'the JSON import adds the items'
  $done = Send Post "/projects/$($to.id)/import" @{ format = 'csv'; content = "title`nFrom CSV" }
  Assert ($done.items -eq 1) 'the CSV import adds the item'
  Assert ((Get-Events) -eq $before) 'neither import saved an event'

  Send Post "/v1/projects/$($to.id)/items" @{ title = 'By hand' } | Out-Null
  Assert ((Get-Events) -eq "$before, item.created DST") 'an item made after the imports saves one'
} finally { Stop-App }
