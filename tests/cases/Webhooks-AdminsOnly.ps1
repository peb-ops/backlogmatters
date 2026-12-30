. "$PSScriptRoot/../server.ps1"
function New-Session([string]$name) {
  Invoke-RestMethod "$base/api/auth/login" -Method Post -Headers $headers -ContentType 'application/json' -SessionVariable session `
    -Body (@{ username = $name; password = 'password1' } | ConvertTo-Json) | Out-Null
  $session
}
function Send-As($session, [string]$method, [string]$path, $body, $with = $headers) {
  Invoke-RestMethod "$base/api$path" -Method $method -Headers $with -WebSession $session -ContentType 'application/json' -Body ($body | ConvertTo-Json)
}
# The status of a request that may be refused.
function Try-As($session, [string]$method, [string]$path, $body, $with = $headers) {
  try { Send-As $session $method $path $body $with | Out-Null; 200 } catch { if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { throw } }
}
try {
  Start-App 4847 -Accounts
  Send Post '/auth/setup' @{ username = 'boss'; displayName = 'Boss'; password = 'password1' } | Out-Null
  $boss = New-Session 'boss'
  Send-As $boss Post '/admin/users' @{ username = 'mia'; displayName = 'Mia'; password = 'password1'; role = 'manager' } | Out-Null
  $mia = New-Session 'mia'
  $project = Send-As $mia Post '/v1/projects' @{ name = 'Hooks'; key = 'HOO' }
  $path = "/projects/$($project.id)/webhook"
  $good = @{ url = 'http://127.0.0.1:1/hook' }

  Assert ((Get-Status "$base/api$path") -eq 401) 'nobody gets in without signing in'
  foreach ($method in 'Put', 'Delete') { Assert ((Try-As $mia $method $path $good) -eq 403) "the project owner cannot use $method" }
  Assert ((Get-Status "$base/api/v1$path") -ne 200) 'it is not part of the public API'
  Assert ((Try-As $boss Put $path $good) -eq 200) 'an administrator can set it up'
  $status = try { Invoke-RestMethod "$base/api$path" -WebSession $mia | Out-Null; 200 } catch { [int]$_.Exception.Response.StatusCode }
  Assert ($status -eq 403) 'the project owner cannot read the secret'

  $token = (Send-As $boss Post '/auth/tokens' @{ name = 'Script'; readOnly = $false; expiresInDays = 30 }).token
  $bearer = $headers + @{ Authorization = "Bearer $token" }
  Assert ((Try-As $null Put $path $good $bearer) -eq 403) 'an access token of an administrator cannot change it'

  foreach ($bad in 'file:///etc/passwd', 'javascript:alert(1)', 'example.com/hook', 'http://user:pass@example.com/', '') {
    Assert ((Try-As $boss Put $path @{ url = $bad }) -eq 400) "'$bad' is refused"
  }
  $saved = Invoke-RestMethod "$base/api$path" -WebSession $boss
  Assert ($saved.url -eq $good.url -and $saved.secret -like 'whsec_*') 'the saved address is unchanged and the secret is shown'
} finally { Stop-App }
