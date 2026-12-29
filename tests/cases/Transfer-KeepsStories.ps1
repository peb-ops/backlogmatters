. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4802
  $from = Send Post '/v1/projects' @{ name = 'From'; key = 'FROM' }
  $story = Send Post "/v1/projects/$($from.id)/items" @{ title = 'Shop'; type = 'story' }
  Send Post "/v1/projects/$($from.id)/items" @{ title = 'Pay'; storyId = $story.id } | Out-Null
  foreach ($format in 'csv', 'json') {
    $file = Join-Path $dataDir "export.$format"
    Invoke-WebRequest "$base/api/projects/$($from.id)/export?format=$format" -OutFile $file -UseBasicParsing
    $to = Send Post '/v1/projects' @{ name = "To $format"; key = "T$($format.ToUpper())" }
    Send Post "/projects/$($to.id)/import" @{ format = $format; content = [IO.File]::ReadAllText($file) } | Out-Null
    $items = (Invoke-RestMethod "$base/api/v1/projects/$($to.id)/items").items
    $shop = $items | Where-Object title -eq 'Shop'
    $pay = $items | Where-Object title -eq 'Pay'
    Assert ($null -ne $shop -and $pay.storyId -eq $shop.id) "the task is still in its story after $format"
  }
} finally { Stop-App }
