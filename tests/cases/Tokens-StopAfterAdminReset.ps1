. "$PSScriptRoot/../server.ps1"
function New-Token($session) {
  $body = @{ name = 'Script'; readOnly = $false; expiresInDays = $null } | ConvertTo-Json
  (Invoke-RestMethod "$base/api/auth/tokens" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -WebSession $session).token
}
function Get-TokenStatus([string]$token) {
  try { [int](Invoke-WebRequest "$base/api/v1/projects" -Headers @{ Authorization = "Bearer $token" } -UseBasicParsing).StatusCode }
  catch { [int]$_.Exception.Response.StatusCode }
}
try {
  Start-App 4825 -Accounts
  $json = @{ Method = 'Post'; Headers = $headers; ContentType = 'application/json' }
  Invoke-RestMethod "$base/api/auth/setup" @json -Body (@{ username = 'boss'; displayName = 'Boss'; password = 'correct-horse' } | ConvertTo-Json) -SessionVariable boss | Out-Null
  Invoke-RestMethod "$base/api/admin/users" @json -Body (@{ username = 'mia'; displayName = 'Mia'; password = 'correct-horse'; role = 'manager' } | ConvertTo-Json) -WebSession $boss | Out-Null
  Invoke-RestMethod "$base/api/auth/login" @json -Body (@{ username = 'mia'; password = 'correct-horse' } | ConvertTo-Json) -SessionVariable mia | Out-Null
  $bossToken = New-Token $boss
  $miaToken = New-Token $mia
  Assert ((Get-TokenStatus $bossToken) -eq 200) 'the token of the administrator works'

  # Uses the data folder of the running app, which Start-App put in BM_DATA_DIR.
  $output = 'a-new-password' | node (Join-Path $root 'dist/server.cjs') --reset-admin
  Assert ("$output" -match 'Password updated') 'the administrator is reset'
  Assert ((Get-TokenStatus $bossToken) -eq 401) 'the old token of the administrator stops working'
  Assert ((Get-TokenStatus $miaToken) -eq 200) "someone else's token keeps working"
} finally { Stop-App }
