. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4795
  $id = (Send Post '/v1/projects' @{ name = 'API sample'; key = 'API' }).id
  Assert ((Get-Status "$base/api/projects/$id/board") -eq 200) 'the app can load its board payload'
  Assert ((Get-Status "$base/api/v1/projects/$id/board") -eq 404) 'v1 does not have the board payload'
  Assert ((Get-Status "$base/api/v1/projects/$id/export") -eq 404) 'v1 does not have export'
} finally { Stop-App }
