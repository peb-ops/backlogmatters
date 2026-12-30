. "$PSScriptRoot/../common.ps1"
Set-Location (Join-Path $PSScriptRoot '../..')
# They set off GitHub secret scanning, which could hide a real leak.
$found = @(git grep -nE 'whsec_[A-Za-z0-9+/=]{16,}')
if ($LASTEXITCODE -gt 1) { throw 'git grep failed' }
Assert ($found.Count -eq 0) "no tracked file has a complete webhook secret $($found -join '; ')"
exit 0
