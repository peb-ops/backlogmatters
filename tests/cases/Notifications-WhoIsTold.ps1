. "$PSScriptRoot/../server.ps1"
# Signs in as someone; the requests after it are made as that person.
function Use-Person([string]$name) {
  Invoke-RestMethod "$base/api/auth/login" -Method Post -Headers $headers -ContentType 'application/json' -SessionVariable session `
    -Body (@{ username = $name; password = 'password1' } | ConvertTo-Json) | Out-Null
  $script:session = $session
}
function Send-As([string]$method, [string]$path, $body) {
  Invoke-RestMethod "$base/api$path" -Method $method -Headers $headers -WebSession $script:session -ContentType 'application/json' -Body ($body | ConvertTo-Json)
}
function Get-Told {
  $query = "const d = new (require('better-sqlite3'))(process.argv[1], { readonly: true }); console.log(d.prepare('SELECT u.username, n.comment_id FROM notifications n JOIN users u ON u.id = n.user_id ORDER BY n.id').all().map((n) => n.username + (n.comment_id ? ' comment' : ' assigned')).join(', '))"
  Push-Location $root
  try { node -e $query (Join-Path $dataDir 'backlogmatters.db') } finally { Pop-Location }
}
try {
  Start-App 4833 -Accounts
  Send Post '/auth/setup' @{ username = 'boss'; displayName = 'Boss'; password = 'password1' } | Out-Null
  Use-Person 'boss'
  foreach ($name in 'mia', 'ben') { Send-As Post '/admin/users' @{ username = $name; displayName = $name; password = 'password1'; role = 'manager' } | Out-Null }
  $ids = @{}
  Send-As Get '/admin/users' | ForEach-Object { $_ } | ForEach-Object { $ids[$_.username] = $_.id }
  $project = Send-As Post '/v1/projects' @{ name = 'Notify'; key = 'NOT' }
  Send-As Put "/projects/$($project.id)/members/$($ids.mia)" @{ role = 'editor' } | Out-Null

  $item = Send-As Post "/v1/projects/$($project.id)/items" @{ title = 'For Mia'; assigneeId = $ids.mia }
  Assert ((Get-Told) -eq 'mia assigned') 'the person who is assigned an item is told'
  $comments = "/v1/projects/$($project.id)/items/$($item.id)/comments"
  Send-As Post $comments @{ body = 'From the creator' } | Out-Null
  Assert ((Get-Told) -eq 'mia assigned, mia comment') 'the assignee is told about a comment, its writer is not'
  Use-Person 'mia'
  Send-As Post $comments @{ body = 'From the assignee' } | Out-Null
  Assert ((Get-Told) -eq 'mia assigned, mia comment, boss comment') 'the creator is told about a comment'

  Use-Person 'boss'
  Send-As Delete "/projects/$($project.id)/members/$($ids.mia)" | Out-Null
  Send-As Post $comments @{ body = 'Mia cannot see this any more' } | Out-Null
  Assert ((Get-Told) -eq 'mia assigned, mia comment, boss comment') 'someone who lost access is not told'
} finally { Stop-App }
