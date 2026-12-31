Set-Location (Join-Path $PSScriptRoot '../..')
$readme = Get-Content README.md -Raw -Encoding UTF8
$client = (Get-ChildItem client/src -Recurse -Include *.tsx | ForEach-Object { Get-Content $_.FullName -Raw -Encoding UTF8 }) -join "`n"
$failed = @()
if ($readme -match '(?i)\*\* tab\b|\b(Board|Backlog|Plan|Epics|Health|Settings) tab\b') { $failed += "The README still says '$($Matches[0])'" }
foreach ($name in 'Board options', 'Clear done', 'Workflow', 'Webhook', 'Administration', 'Start sprint', 'Complete sprint') {
  if (-not $readme.Contains($name)) { $failed += "The README does not name '$name'" }
  if (-not $client.Contains($name)) { $failed += "The app has no '$name'" }
}
$failed | ForEach-Object { Write-Host $_ }
exit $failed.Count
