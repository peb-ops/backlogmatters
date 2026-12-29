. "$PSScriptRoot/../mcp.ps1"
try {
  Start-Mcp 'http://127.0.0.1:4802'
  $result = Use-Tool list_projects @{}
  Assert ($result.isError -and $result.content[0].text -match 'not running.*docker compose up -d') 'the tool says how to start the app'
} finally { Stop-Mcp }
