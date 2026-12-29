. "$PSScriptRoot/../server.ps1"
$folder = Join-Path ([IO.Path]::GetTempPath()) "bm-files-$PID"
New-Item -ItemType Directory $folder | Out-Null
# With its progress bar, Windows PowerShell prepares a large upload for so long that the server has closed the connection.
$ProgressPreference = 'SilentlyContinue'
try {
  Start-App 4829
  $project = Send Post '/v1/projects' @{ name = 'File sample'; key = 'FIL' }
  $item = Send Post "/v1/projects/$($project.id)/items" @{ title = 'With files' }
  $files = "$base/api/v1/projects/$($project.id)/items/$($item.id)/attachments"
  $upload = @{ Method = 'Post'; Headers = $headers; ContentType = 'application/octet-stream' }

  $page = Join-Path $folder 'page.html'
  [IO.File]::WriteAllText($page, '<script>alert(1)</script>')
  $made = Invoke-RestMethod "${files}?name=page.html" @upload -InFile $page
  Assert ($made.name -eq 'page.html' -and $made.size -eq 25) 'a file is added to the item'

  $copy = Join-Path $folder 'copy.html'
  $response = Invoke-WebRequest "$files/$($made.id)" -OutFile $copy -PassThru -UseBasicParsing
  Assert ((Get-FileHash $copy).Hash -eq (Get-FileHash $page).Hash) 'the download is the same file'
  Assert ($response.Headers['Content-Disposition'] -like 'attachment;*' -and $response.Headers['Content-Type'] -eq 'application/octet-stream') 'a web page is only offered as a download'

  $large = Join-Path $folder 'large.bin'
  [IO.File]::WriteAllBytes($large, (New-Object byte[] (10MB + 1)))
  $message = ''
  try { Invoke-RestMethod "${files}?name=large.bin" @upload -InFile $large | Out-Null } catch { $message = $_.ErrorDetails.Message }
  Assert ($message -match 'The limit is 10 MB') 'a larger file is refused with a clear message'

  Invoke-RestMethod "$files/$($made.id)" -Method Delete -Headers $headers | Out-Null
  Assert ((Get-Status "$files/$($made.id)") -eq 404) 'a deleted file is gone'
} finally {
  Stop-App
  Remove-Item -Recurse -Force $folder
}
