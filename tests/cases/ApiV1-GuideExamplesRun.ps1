. "$PSScriptRoot/../server.ps1"
$guide = [IO.File]::ReadAllText((Join-Path $root 'docs/api-guide.md'))
$examples = @([regex]::Matches($guide, '(?ms)^```powershell\r?\n(.*?)^```') | ForEach-Object { $_.Groups[1].Value })

# Runs the examples as written, except for the address: that one may be the real app.
function Test-Guide([string]$mode) {
  Assert ($examples.Count -ge 8 -and $examples[0].Contains('http://127.0.0.1:4780/')) "$mode`: the guide has its examples"
  foreach ($example in $examples) {
    $code = $example.Replace('http://127.0.0.1:4780/', "$base/")
    Assert (-not $code.Contains(':4780')) 'the example stays away from the real app'
    . ([scriptblock]::Create($code)) | Out-Host
  }
  Assert ($task.category -eq 'done' -and $comment.body -eq 'Sent to everyone.') "$mode`: the task is done and has a comment"
  Assert ($file.name -eq 'guide-invitation.txt' -and $file.size -gt 0) "$mode`: the file is added"
  Assert ($found.total -eq 1 -and $found.items[0].key -eq 'GUIDE-2') "$mode`: the search finds it"
  Assert ($items.Count -eq 3) "$mode`: all items are read"
  Assert ($result.moved -eq 1) "$mode`: the sprint moved its open item"
  Assert ($reason -match 'title') "$mode`: the error says what is wrong"
  $left = Invoke-RestMethod "$api/projects" -Headers $headers
  Assert (@($left | Where-Object { $_.key -eq 'GUIDE' }).Count -eq 0) "$mode`: the sample project is gone"
}

try {
  $env:BM_TOKEN = ''
  Start-App 4827
  Test-Guide 'sign-in off'
  Stop-App

  Start-App 4828 -Accounts
  $json = @{ Method = 'Post'; Headers = $headers; ContentType = 'application/json' }
  Invoke-RestMethod "$base/api/auth/setup" @json -Body '{ "username": "boss", "displayName": "Boss", "password": "correct-horse" }' -SessionVariable session | Out-Null
  $env:BM_TOKEN = (Invoke-RestMethod "$base/api/auth/tokens" @json -Body '{ "name": "Guide", "readOnly": false, "expiresInDays": 1 }' -WebSession $session).token
  Test-Guide 'with a token'
} finally { Stop-App }
