. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4830
  Assert ((Get-Refusal { Invoke-RestMethod "$base/api/v1/items/999" }) -match 'Not found') "a refused request gives the server's message"
  $message = ''
  try { Get-Refusal { Invoke-RestMethod "$base/api/v1/projects" } } catch { $message = "$_" }
  Assert ($message -eq 'The request was not refused') 'an accepted request is not taken for a refused one'

  Stop-App
  foreach ($request in { Get-Refusal { Invoke-RestMethod "$base/api/v1/projects" -TimeoutSec 10 } }, { Get-Status "$base/api/v1/projects" }) {
    $status = ''
    try { & $request } catch { $status = $_.Exception.Status }
    Assert ($status -eq 'ConnectFailure') 'a request without a reply gives the connection error'
  }
} finally { Stop-App }
