. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4826 -Accounts
  $json = @{ Method = 'Post'; Headers = $headers; ContentType = 'application/json' }
  Invoke-RestMethod "$base/api/auth/setup" @json -Body (@{ username = 'boss'; displayName = 'Boss'; password = 'correct-horse' } | ConvertTo-Json) -SessionVariable boss | Out-Null
  $mia = Invoke-RestMethod "$base/api/admin/users" @json -Body (@{ username = 'mia'; displayName = 'Mia'; password = 'correct-horse'; role = 'manager' } | ConvertTo-Json) -WebSession $boss
  $project = Invoke-RestMethod "$base/api/v1/projects" @json -Body (@{ name = 'Import sample'; key = 'IMP' } | ConvertTo-Json) -WebSession $boss
  Invoke-RestMethod "$base/api/projects/$($project.id)/members/$($mia.id)" -Method Put -Headers $headers -ContentType 'application/json' -Body '{ "role": "editor" }' -WebSession $boss | Out-Null
  Invoke-RestMethod "$base/api/auth/login" @json -Body (@{ username = 'mia'; password = 'correct-horse' } | ConvertTo-Json) -SessionVariable session | Out-Null

  $file = '{ "format": "backlogmatters", "version": 2, "items": [{ "id": 1, "title": "Plan", "type": "task" }],
    "comments": [{ "itemId": 1, "author": "Boss", "body": "Approved", "createdAt": "2026-03-01T00:00:00.000Z" }],
    "events": [{ "itemId": 1, "user": "Boss", "at": "2026-03-01T00:00:00.000Z", "field": "created", "oldValue": null, "newValue": { "text": "Backlog", "category": "todo" } }] }'
  Invoke-RestMethod "$base/api/projects/$($project.id)/import" @json -Body (@{ format = 'json'; content = $file } | ConvertTo-Json) -WebSession $session | Out-Null

  $items = "$base/api/v1/projects/$($project.id)/items"
  $id = (Invoke-RestMethod $items -WebSession $session).items[0].id
  $comment = @(Invoke-RestMethod "$items/$id/comments" -WebSession $session | ForEach-Object { $_ })[0]
  Assert ($comment.userName -eq 'Mia') 'the comment is saved under the person importing'
  Assert ($comment.body -eq '(originally by Boss) Approved') 'it still says who wrote it'
  $names = @(Invoke-RestMethod "$items/$id/activity" -WebSession $session | ForEach-Object { $_.userName } | Select-Object -Unique)
  Assert (($names -join ', ') -eq 'Mia') 'the history is saved under the person importing'
} finally { Stop-App }
