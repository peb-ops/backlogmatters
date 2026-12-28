. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4799 -Accounts
  Assert ((Get-Status "$base/api/v1/search?q=secret") -eq 401) 'search needs sign-in'
  $json = @{ Headers = $headers; ContentType = 'application/json'; Method = 'Post' }
  Invoke-RestMethod "$base/api/auth/setup" @json -SessionVariable admin -Body (@{ username = 'boss'; displayName = 'Boss'; password = 'sample-pass-1' } | ConvertTo-Json) | Out-Null
  $id = (Invoke-RestMethod "$base/api/v1/projects" @json -WebSession $admin -Body (@{ name = 'Private'; key = 'PRI' } | ConvertTo-Json)).id
  Invoke-RestMethod "$base/api/v1/projects/$id/items" @json -WebSession $admin -Body (@{ title = 'Secret plan' } | ConvertTo-Json) | Out-Null
  Invoke-RestMethod "$base/api/admin/users" @json -WebSession $admin -Body (@{ username = 'mia'; displayName = 'Mia'; password = 'sample-pass-2'; role = 'manager' } | ConvertTo-Json) | Out-Null
  Invoke-RestMethod "$base/api/auth/login" @json -SessionVariable mia -Body (@{ username = 'mia'; password = 'sample-pass-2' } | ConvertTo-Json) | Out-Null
  Assert ((Invoke-RestMethod "$base/api/v1/search?q=secret" -WebSession $admin).total -eq 1) 'the owner finds the item'
  Assert ((Invoke-RestMethod "$base/api/v1/search?q=secret" -WebSession $mia).total -eq 0) 'someone without access finds nothing'
} finally { Stop-App }
