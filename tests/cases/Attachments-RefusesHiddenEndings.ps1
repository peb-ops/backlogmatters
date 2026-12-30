. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4848
  $project = Send Post '/v1/projects' @{ name = 'File names'; key = 'FIL' }
  $item = Send Post "/v1/projects/$($project.id)/items" @{ title = 'With files' }
  $files = "$base/api/v1/projects/$($project.id)/items/$($item.id)/attachments"
  function Add-File([string]$name) {
    Invoke-RestMethod "${files}?name=$([uri]::EscapeDataString($name))" -Method Post -Headers $headers -ContentType 'application/octet-stream' -Body 'hello'
  }
  foreach ($code in 0x202A, 0x202E, 0x2066, 0x2069) {
    $message = Get-Refusal { Add-File "inv$([char]$code)fdp.exe" }
    Assert ($message -match 'direction of the text') ('a name with U+{0:X4} is refused with a clear message' -f $code)
  }
  # Arabic and Hebrew letters, by number because Windows PowerShell reads this file as ANSI.
  foreach ($letters in @(0x062A, 0x0642, 0x0631), @(0x05D3, 0x05D5, 0x05D7)) {
    $name = (-join [char[]]$letters) + '.pdf'
    Add-File $name | Out-Null
    Assert (@((Invoke-RestMethod $files) | Where-Object { $_.name -ceq $name }).Count -eq 1) ('a name that starts with U+{0:X4} is kept as it is' -f $letters[0])
  }
} finally { Stop-App }
