. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4794
  $project = Send Post '/v1/projects' @{ name = 'API sample'; key = 'API' }
  foreach ($n in 1..3) { $item = Send Post "/v1/projects/$($project.id)/items" @{ title = "Item $n" } }
  Assert ((Invoke-RestMethod "$base/api/v1/items/$($item.id)").title -eq 'Item 3') 'a created item can be read back by id'
  $page = Invoke-RestMethod "$base/api/v1/projects/$($project.id)/items?limit=2&offset=2"
  Assert ($page.total -eq 3 -and @($page.items).Count -eq 1) 'the second page has the last item and the total'
  Assert ((Get-Status "$base/api/v1/projects/$($project.id)/items?limit=0") -eq 400) 'an invalid page size is rejected'
} finally { Stop-App }
