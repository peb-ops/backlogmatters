. "$PSScriptRoot/../mcp.ps1"
try {
  Start-App 4801
  Start-Mcp $base
  Use-Tool create_project @{ name = 'MCP sample'; key = 'MCP' } | Out-Null
  $made = Use-Tool create_item @{ project = 'MCP'; title = 'Try the tools' }
  Assert (($made.content[0].text | ConvertFrom-Json).key -eq 'MCP-1') 'the item gets a key'
  Use-Tool update_item @{ item = 'MCP-1'; status = 'Done' } | Out-Null
  Assert ((Invoke-RestMethod "$base/api/v1/search?q=mcp-1").items[0].statusName -eq 'Done') 'the app shows the item as done'
} finally { try { Stop-Mcp } finally { Stop-App } }
