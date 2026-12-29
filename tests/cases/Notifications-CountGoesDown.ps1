. "$PSScriptRoot/../server.ps1"
# Signs in as someone and returns their session.
function New-Session([string]$name) {
  Invoke-RestMethod "$base/api/auth/login" -Method Post -Headers $headers -ContentType 'application/json' -SessionVariable session `
    -Body (@{ username = $name; password = 'password1' } | ConvertTo-Json) | Out-Null
  $session
}
function Send-As($session, [string]$method, [string]$path, $body) {
  Invoke-RestMethod "$base/api$path" -Method $method -Headers $headers -WebSession $session -ContentType 'application/json' -Body ($body | ConvertTo-Json)
}
function Get-Unread { (Invoke-RestMethod "$base/api/notifications" -WebSession $mia).unread }
try {
  Start-App 4834 -Accounts
  Assert ((Get-Status "$base/api/notifications") -eq 401) 'notifications cannot be read without signing in'
  Send Post '/auth/setup' @{ username = 'boss'; displayName = 'Boss'; password = 'password1' } | Out-Null
  $boss = New-Session 'boss'
  $person = Send-As $boss Post '/admin/users' @{ username = 'mia'; displayName = 'Mia'; password = 'password1'; role = 'manager' }
  $mia = New-Session 'mia'
  $project = Send-As $boss Post '/v1/projects' @{ name = 'Notify'; key = 'NOT' }
  $member = "/projects/$($project.id)/members/$($person.id)"
  Send-As $boss Put $member @{ role = 'viewer' } | Out-Null
  $one, $two = 'One', 'Two' | ForEach-Object { Send-As $boss Post "/v1/projects/$($project.id)/items" @{ title = $_; assigneeId = $person.id } }
  Send-As $boss Post "/v1/projects/$($project.id)/items/$($one.id)/comments" @{ body = 'Look' } | Out-Null
  Assert ((Get-Unread) -eq 3) 'two assignments and a comment are unread'
  Send-As $mia Post '/notifications/read' @{ itemId = $one.id } | Out-Null
  Assert ((Get-Unread) -eq 1) 'opening an item reads everything about it'
  Send-As $boss Delete $member | Out-Null
  $list = Invoke-RestMethod "$base/api/notifications" -WebSession $mia
  Assert ($list.unread -eq 0 -and @($list.notifications).Count -eq 0) 'someone who lost access sees nothing about the project'
  Stop-App
  Start-App 4834
  Assert ((Get-Status "$base/api/notifications") -eq 404) 'there are no notifications in single-user mode'
} finally { Stop-App }
