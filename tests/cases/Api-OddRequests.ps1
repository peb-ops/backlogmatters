. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4851
  $project = Send Post '/v1/projects' @{ name = 'Odd'; key = 'ODD' }
  $path = "$base/api/v1/projects/$($project.id)"
  $message = Get-Refusal { Invoke-RestMethod "$base/api/v1/projects" -Method Post -Headers $headers }
  Assert ($message -match '"name: ') 'a request without a body is told which field is missing'
  $same = Invoke-RestMethod $path -Method Patch -Headers $headers
  Assert ($same.name -eq 'Odd') 'a change without a body changes nothing'
  $message = Get-Refusal { Invoke-RestMethod "$base/api/v1/projects" -Method Post -Headers $headers -ContentType 'application/json' -Body '{bad' }
  Assert ($message -match 'The request could not be read') 'a broken body is refused with a clear message'
  Assert ((Get-Status "$base/api/nope") -eq 404) 'an unknown API address is not found'
  foreach ($page in '/', '/some/deep/link') {
    Assert ((Invoke-WebRequest "$base$page" -UseBasicParsing).Content -match '<div id="root">') "$page shows the app"
  }
} finally { Stop-App }
