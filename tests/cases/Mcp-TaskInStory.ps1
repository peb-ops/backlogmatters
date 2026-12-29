. "$PSScriptRoot/../mcp.ps1"
try {
  Start-App 4803
  Start-Mcp $base
  Use-Tool create_project @{ name = 'MCP stories'; key = 'MCP' } | Out-Null
  Use-Tool create_item @{ project = 'MCP'; title = 'Shop'; type = 'story' } | Out-Null
  $task = (Use-Tool create_item @{ project = 'MCP'; title = 'Pay'; story = 'MCP-1' }).content[0].text | ConvertFrom-Json
  Assert ($task.story -eq 'MCP-1' -and $task.type -eq 'task') 'the new task is in the story'
  Use-Tool update_item @{ item = 'MCP-2'; status = 'Done' } | Out-Null
  $story = (Use-Tool get_item @{ item = 'MCP-1' }).content[0].text | ConvertFrom-Json
  Assert ($story.progress.done -eq 1 -and $story.progress.total -eq 1) 'the story shows its progress'
  Assert ($story.status -eq 'Done') 'the story follows its task'
} finally { try { Stop-Mcp } finally { Stop-App } }
