. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4798
  foreach ($key in 'ONE', 'TWO') {
    $id = (Send Post '/v1/projects' @{ name = "Project $key"; key = $key }).id
    Send Post "/v1/projects/$id/items" @{ title = 'Checkout button' } | Out-Null
  }
  Send Post "/v1/projects/$id/items" @{ title = 'Follow-up to ONE-1' } | Out-Null
  $url = "$base/api/v1/search"
  Assert ((Invoke-RestMethod "${url}?q=button+CHECKOUT").total -eq 2) 'a word search finds items in both projects'
  $found = Invoke-RestMethod "${url}?q=one-1"
  Assert ($found.total -eq 2 -and $found.items[0].key -eq 'ONE-1') 'the item with the exact key comes first'
  Assert ((Invoke-RestMethod "${url}?q=checkout&status=backlog").total -eq 2) 'the status filter keeps matching items'
  Assert ((Invoke-RestMethod "${url}?q=checkout&status=done").total -eq 0) 'the status filter removes the others'
} finally { Stop-App }
