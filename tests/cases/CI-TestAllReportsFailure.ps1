. "$PSScriptRoot/../common.ps1"
# A small copy of the repo's layout with sample checks, so the real ones do not run inside themselves.
$sample = Join-Path ([IO.Path]::GetTempPath()) "bm test-all $PID"
function Write-Sample([string]$path, [string]$text) {
  $file = Join-Path $sample $path
  New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
  [IO.File]::WriteAllText($file, $text)
}
function Invoke-Sample {
  $script:output = (powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $sample 'CI/Test-All.ps1')) -join "`n"
  $LASTEXITCODE
}
try {
  Write-Sample 'CI/Test-All.ps1' ([IO.File]::ReadAllText((Join-Path $root 'CI/Test-All.ps1')))
  Write-Sample 'package.json' '{ "scripts": { "typecheck": "node -v", "test": "node -v", "build": "node build.js" } }'
  Write-Sample 'build.js' ''
  Write-Sample 'test/ui/run.mjs' ''
  Write-Sample 'tests/cases/Sample-Passes.ps1' 'exit 0'
  Assert ((Invoke-Sample) -eq 0 -and $output -match '5 of 5 checks passed') 'it exits 0 when everything passes'

  Write-Sample 'tests/cases/Sample-Fails.ps1' "throw 'the reason'"
  Assert ((Invoke-Sample) -eq 1 -and $output -match '5 of 6 checks passed') 'it exits 1 when a case fails'
  Assert ($output -match 'FAILED Sample-Fails: (.+\.log)') 'the summary names the failed case and its log'
  Assert ([IO.File]::ReadAllText($Matches[1].Trim()) -match 'the reason') 'the log says why'

  Write-Sample 'build.js' 'process.exit(1)'
  Assert ((Invoke-Sample) -eq 1 -and $output -match 'FAILED build' -and $output -match 'did not run') 'a failed build stops the rest and says so'
} finally { if (Test-Path $sample) { Remove-Item -Recurse -Force $sample } }
