. "$PSScriptRoot/../server.ps1"
try {
  Start-App 4817
  $project = Send Post '/v1/projects' @{ name = 'Status sample'; key = 'STA' }
  $board = Invoke-RestMethod "$base/api/projects/$($project.id)/board"
  $expected = 'Backlog, Ready to start, In progress, Done'
  Assert (($board.statuses.name -join ', ') -eq $expected) 'a new project has the clearer statuses'
  Assert (($board.boards[0].columns.name -join ', ') -eq $expected) 'the board columns have the same names'
} finally { Stop-App }
