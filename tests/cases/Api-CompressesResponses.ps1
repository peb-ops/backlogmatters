. "$PSScriptRoot/../server.ps1"
# The size and encoding of a response as it goes over the network.
function Get-Sent([string]$url, [string]$accept) {
  $out = & curl.exe -s -o NUL -D - -w 'size=%{size_download}' -H "Accept-Encoding: $accept" $url
  @{ Size = [int](($out -join "`n") -replace '(?s).*size=', ''); Encoding = "$($out | Where-Object { $_ -match '^content-encoding:' })" -replace '(?i)^content-encoding:\s*', '' }
}
try {
  Start-App 4850
  $project = Send Post '/v1/projects' @{ name = 'Compressed'; key = 'COM' }
  foreach ($i in 1..60) { Send Post "/v1/projects/$($project.id)/items" @{ title = "Item $i"; description = 'As a customer I want to pay by card. ' * 5 } | Out-Null }
  $board = "$base/api/projects/$($project.id)/board"
  $plain = Get-Sent $board 'identity'
  $gzip = Get-Sent $board 'gzip'
  Assert ($plain.Encoding -eq '' -and $gzip.Encoding -eq 'gzip') 'the board is compressed only when the browser supports it'
  Assert ($gzip.Size -lt $plain.Size / 5) "it is much smaller: $($gzip.Size) instead of $($plain.Size) bytes"

  $files = "$base/api/v1/projects/$($project.id)/items/$((Invoke-RestMethod $board).items[0].id)/attachments"
  $made = Invoke-RestMethod "${files}?name=a.txt" -Method Post -Headers $headers -ContentType 'application/octet-stream' -Body ('x' * 5000)
  $file = Get-Sent "$files/$($made.id)" 'gzip'
  Assert ($file.Size -eq 5000 -and $file.Encoding -eq '') 'a file is sent as it is'
  $backup = Get-Sent "$base/api/backup" 'gzip'
  Assert ($backup.Size -gt 50000 -and $backup.Encoding -eq '') 'a backup is sent as it is'
} finally { Stop-App }
