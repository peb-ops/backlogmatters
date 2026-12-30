# Using the API from PowerShell

These examples are tested in Windows PowerShell 5.1. Run them from top to bottom in one window: later ones use what
earlier ones made. They work in a project of their own and delete it at the end.

`openapi.json`, in this folder, describes every route and field.

## Connect

With sign-in on, first create an access token on your account page (click your name) and put it in this window with
`$env:BM_TOKEN = 'bm_...'`. Choose "Read and write", because the examples change things. With sign-in off, skip this.

```powershell
$api = 'http://127.0.0.1:4780/api/v1'
$headers = @{ 'X-Requested-With' = 'bm' }
if ($env:BM_TOKEN) { $headers.Authorization = "Bearer $env:BM_TOKEN" }

function Send-Api($method, $path, $body) {
  Invoke-RestMethod "$api$path" -Method $method -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ($body | ConvertTo-Json)
}
```

Every request that changes something needs the `X-Requested-With` header. The `charset` keeps letters such as é intact.

## Create a project and items

```powershell
$project = Send-Api Post '/projects' @{ name = 'API guide'; key = 'GUIDE' }
$story = Send-Api Post "/projects/$($project.id)/items" @{ title = 'Plan the launch'; moscow = 'must' }
$task = Send-Api Post "/projects/$($project.id)/items" @{ title = 'Write the invitation'; storyId = $story.id; labels = @('launch') }
$bug = Send-Api Post "/projects/$($project.id)/items" @{ title = 'Wrong date on the poster'; type = 'bug'; dueDate = '2030-01-31' }
```

## Change an item

Only the fields you send change. Statuses are set by id, so look the id up by name first.

```powershell
$statuses = Invoke-RestMethod "$api/projects/$($project.id)/statuses" -Headers $headers
$done = $statuses | Where-Object { $_.name -eq 'Done' }
$task = Send-Api Patch "/items/$($task.id)" @{ statusId = $done.id }
$comment = Send-Api Post "/projects/$($project.id)/items/$($task.id)/comments" @{ body = 'Sent to everyone.' }
```

Save a list in a variable before you filter it, as above. Windows PowerShell passes a list straight from `Invoke-RestMethod` through
the pipeline as one object.

## Add a file to an item

A file can be at most 10 MB, and all files together 2 GB unless the server is set up differently. The request body is the file itself. Turn the progress bar off first: in Windows PowerShell it makes large
uploads slow, and they can fail.

```powershell
$ProgressPreference = 'SilentlyContinue'
$path = Join-Path ([IO.Path]::GetTempPath()) 'guide-invitation.txt'
Set-Content $path 'You are invited!'
$files = "$api/projects/$($project.id)/items/$($task.id)/attachments"
$name = [uri]::EscapeDataString((Split-Path $path -Leaf))
$file = Invoke-RestMethod "${files}?name=$name" -Method Post -Headers $headers -ContentType 'application/octet-stream' -InFile $path
Invoke-WebRequest "$files/$($file.id)" -Headers $headers -OutFile $path -UseBasicParsing
Get-Content $path
Remove-Item $path
```

## Find items

`q` takes words that must all match, or an item key. `status`, `label` and `assignee` take a whole name.

```powershell
$found = Invoke-RestMethod "$api/search?q=invitation&status=Done&label=launch" -Headers $headers
$found.items | Select-Object key, title, statusName
```

## Read every item of a project

Items come in pages of at most 200. `total` says how many there are.

```powershell
$items = @()
do {
  $page = Invoke-RestMethod "$api/projects/$($project.id)/items?limit=200&offset=$($items.Count)" -Headers $headers
  $items += $page.items
} while ($page.items -and $items.Count -lt $page.total)
$items | Select-Object number, type, title, category
```

## Plan and run a sprint

```powershell
$sprint = Send-Api Post "/projects/$($project.id)/releases" @{ name = 'Sprint 1'; startDate = '2030-01-01'; endDate = '2030-01-14' }
$bug = Send-Api Patch "/items/$($bug.id)" @{ releaseId = $sprint.id }
$sprint = Send-Api Post "/projects/$($project.id)/releases/$($sprint.id)/start" @{}
$result = Send-Api Post "/projects/$($project.id)/releases/$($sprint.id)/complete" @{ moveTo = $null }
"$($result.moved) open item went back to the backlog"
```

## Handle errors

A refused request says why in `error`.

```powershell
try {
  Send-Api Post "/projects/$($project.id)/items" @{ title = '' }
} catch {
  $reason = ($_.ErrorDetails.Message | ConvertFrom-Json).error
  "Not created: $reason"
}
```

## Clean up

This deletes the sample project and everything in it. It cannot be undone.

```powershell
Invoke-RestMethod "$api/projects/$($project.id)" -Method Delete -Headers $headers
```
