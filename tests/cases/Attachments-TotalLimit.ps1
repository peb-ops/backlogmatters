. "$PSScriptRoot/../server.ps1"
$ProgressPreference = 'SilentlyContinue'
$env:BM_FILES_LIMIT_MB = '1'
try {
  Start-App 4849
  $project = Send Post '/v1/projects' @{ name = 'File limit'; key = 'FIL' }
  $item = Send Post "/v1/projects/$($project.id)/items" @{ title = 'With files' }
  $files = "$base/api/v1/projects/$($project.id)/items/$($item.id)/attachments"
  $upload = @{ Method = 'Post'; Headers = $headers; ContentType = 'application/octet-stream'; Body = (New-Object byte[] 700KB) }
  $first = Invoke-RestMethod "${files}?name=one.bin" @upload
  $message = Get-Refusal { Invoke-RestMethod "${files}?name=two.bin" @upload }
  Assert ($message -match 'no room for this file.*1 MB') 'a file over the total limit is refused with a clear message'
  Assert ((Get-Status "$files/$($first.id)") -eq 200) 'the first file is still available'
  Send Post "/v1/projects/$($project.id)/items" @{ title = 'Still works' } | Out-Null
  Invoke-RestMethod "$files/$($first.id)" -Method Delete -Headers $headers | Out-Null
  $second = Invoke-RestMethod "${files}?name=two.bin" @upload
  Assert ($second.size -eq 700KB) 'deleting a file makes room again'
} finally { Stop-App; $env:BM_FILES_LIMIT_MB = $null }
