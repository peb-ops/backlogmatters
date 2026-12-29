Set-Location (Join-Path $PSScriptRoot '../..')
$failed = 0
foreach ($step in 'files are added, downloaded and deleted, and a failure says why', 'files fit a phone') {
  node test/ui/run.mjs ticket $step
  if ($LASTEXITCODE) { $failed = 1 }
}
exit $failed
