# Runs every check: types, unit tests, build, browser steps and all cases in tests/cases. Exits 1 if anything failed.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$logs = Join-Path $root 'test-results/checks'
if (Test-Path $logs) { Remove-Item -Recurse -Force $logs }
New-Item -ItemType Directory $logs | Out-Null
$clock = [Diagnostics.Stopwatch]::StartNew()
$results = New-Object Collections.ArrayList

function New-Check([string]$name, [string]$command) { [pscustomobject]@{ Name = $name; Command = $command; Log = Join-Path $logs "$name.log"; Started = $null; Process = $null } }

# Each queue runs its checks in order. Only the first queue uses more than one place.
function Invoke-Checks([object[]]$queue, [int]$atOnce, [object[]]$oneByOne = @()) {
  $queues = @(@{ Waiting = [Collections.Queue]$queue; Places = $atOnce; Running = @() }, @{ Waiting = [Collections.Queue]$oneByOne; Places = 1; Running = @() })
  while ($queues | Where-Object { $_.Waiting.Count -or $_.Running }) {
    foreach ($q in $queues) {
      while ($q.Waiting.Count -and $q.Running.Count -lt $q.Places) {
        $check = $q.Waiting.Dequeue()
        $check.Started = $clock.Elapsed
        $check.Process = Start-Process cmd -ArgumentList "/c `"$($check.Command) > `"$($check.Log)`" 2>&1`"" -WorkingDirectory $root -WindowStyle Hidden -PassThru
        # Without this, Windows PowerShell does not remember the exit code.
        $check.Process.Handle | Out-Null
        $q.Running += $check
      }
      foreach ($check in @($q.Running | Where-Object { $_.Process.HasExited })) {
        $passed = $check.Process.ExitCode -eq 0
        $seconds = [math]::Round(($clock.Elapsed - $check.Started).TotalSeconds)
        Write-Host "$(if ($passed) { 'ok  ' } else { 'FAIL' }) $($check.Name) (${seconds}s)"
        $results.Add([pscustomobject]@{ Name = $check.Name; Passed = $passed; Log = $check.Log }) | Out-Null
        $q.Running = @($q.Running | Where-Object { $_ -ne $check })
      }
    }
    Start-Sleep -Milliseconds 100
  }
}

Invoke-Checks @((New-Check 'typecheck' 'npm run typecheck'), (New-Check 'unit-tests' 'npm test')) 2
Invoke-Checks @(New-Check 'build' 'npm run build') 1
$built = $results[-1].Passed
if ($built) {
  # The browser steps take longest, so they start first.
  $docker = @(); $other = @(New-Check 'browser-steps' 'node test/ui/run.mjs')
  foreach ($file in Get-ChildItem (Join-Path $root 'tests/cases') -Filter *.ps1) {
    $check = New-Check $file.BaseName "powershell -NoProfile -ExecutionPolicy Bypass -File `"$($file.FullName)`""
    # One at a time, because each of these builds an image.
    if (Select-String -Path $file.FullName -Pattern '/\.\./(docker|ci)\.ps1' -Quiet) { $docker += $check } else { $other += $check }
  }
  # Not more at once: most of these start a browser, and its steps fail when the PC is too busy.
  Invoke-Checks $other 4 $docker
}

$failed = @($results | Where-Object { -not $_.Passed })
Write-Host "`n$($results.Count - $failed.Count) of $($results.Count) checks passed in $([math]::Round($clock.Elapsed.TotalSeconds))s."
foreach ($f in $failed) { Write-Host "FAILED $($f.Name): $($f.Log)" }
if (-not $built) { Write-Host 'The browser steps and cases did not run, because the build failed.' }
exit [int]($failed.Count -gt 0)
