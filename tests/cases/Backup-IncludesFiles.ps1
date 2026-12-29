. "$PSScriptRoot/../server.ps1"
$ProgressPreference = 'SilentlyContinue'
$folder = Join-Path ([IO.Path]::GetTempPath()) "bm-backup-case-$PID"
$appTemp = Join-Path $folder 'temp'
New-Item -ItemType Directory $appTemp | Out-Null
$oldTemp = $env:TEMP, $env:TMP
function Wait-Empty {
  foreach ($i in 1..50) { if (-not (Get-ChildItem $appTemp -Filter 'bm-backup-*')) { return $true }; Start-Sleep -Milliseconds 100 }
  $false
}
try {
  # The app gets a temporary folder of its own, so the case can see what is left in it.
  $env:TEMP = $env:TMP = $appTemp
  Start-App 4832
  $env:TEMP, $env:TMP = $oldTemp
  $project = Send Post '/v1/projects' @{ name = 'Backup sample'; key = 'BAK' }
  $item = Send Post "/v1/projects/$($project.id)/items" @{ title = 'With files' }
  $files = "$base/api/v1/projects/$($project.id)/items/$($item.id)/attachments"
  $large = Join-Path $folder 'large.bin'
  $bytes = New-Object byte[] 8MB
  (New-Object Random 1).NextBytes($bytes)
  [IO.File]::WriteAllBytes($large, $bytes)
  foreach ($n in 1..4) { Invoke-RestMethod "${files}?name=$n.bin" -Method Post -Headers $headers -ContentType 'application/octet-stream' -InFile $large | Out-Null }

  $backup = Join-Path $folder 'backup.db'
  Invoke-WebRequest "$base/api/backup" -OutFile $backup -UseBasicParsing
  Assert (Wait-Empty) 'the temporary file is removed after a download'
  $check = "const d = new (require('better-sqlite3'))(process.argv[1]); console.log(d.pragma('integrity_check', { simple: true }), d.prepare('SELECT count(*) FROM attachments WHERE length(data) = 8388608').pluck().get())"
  Push-Location $root
  try { $result = node -e $check $backup } finally { Pop-Location }
  Assert ($result -eq 'ok 4') 'the backup is intact and has all four files'

  $request = [Net.HttpWebRequest]::Create("$base/api/backup")
  $request.GetResponse().GetResponseStream().ReadByte() | Out-Null
  Assert (@(Get-ChildItem $appTemp -Filter 'bm-backup-*').Count -eq 1) 'a second download is under way'
  $request.Abort()
  Assert (Wait-Empty) 'the temporary file is removed after a cancelled download'
} finally {
  $env:TEMP, $env:TMP = $oldTemp
  Stop-App
  Remove-Item -Recurse -Force $folder
}
