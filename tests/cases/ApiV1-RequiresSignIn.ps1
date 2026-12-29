. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4796 -Accounts
  Assert ((Get-Status "$base/api/v1/projects") -eq 401) 'projects cannot be read without signing in'
  Assert ((Get-Status "$base/api/v1/items/1") -eq 401) 'items cannot be read without signing in'
} finally { Stop-App }
