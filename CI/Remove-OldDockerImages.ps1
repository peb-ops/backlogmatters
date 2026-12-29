# Removes this app's unused images. Keeps the current one and the newest before-* one, to go back to.
. "$PSScriptRoot/common.ps1"
$containers = @(Invoke-Docker ps -aq)
$used = @(if ($containers) { Invoke-Docker inspect -f '{{.Image}}' @containers })
$all = @(Invoke-Docker image ls $image --format '{{.Repository}}:{{.Tag}}' | Where-Object { $_ -notlike '*:<none>' } | ForEach-Object {
    # Not the time of creation: builds that come from the cache share it. An update tags the image it replaces.
    $id, $tagged = (Invoke-Docker image inspect -f '{{.Id}} {{json .Metadata.LastTagTime}}' $_) -split ' '
    [pscustomobject]@{ Tag = $_; Id = $id; Tagged = [datetime]$tagged.Trim('"') }
  })
$current = @($all | Where-Object { $_.Tag -eq "${image}:latest" } | ForEach-Object Id) + $used
$previous = $all | Where-Object { $_.Tag -like '*:before-*' -and $_.Id -notin $current } | Sort-Object Tagged -Descending | Select-Object -First 1
foreach ($old in $all | Where-Object { $_.Id -notin $current -and $_.Tag -ne $previous.Tag }) {
  Invoke-Docker rmi $old.Tag | Out-Null
  Write-Host "Removed $($old.Tag)"
}
# Builds that lost their name. Compose labels them with the project, so other projects' images are left alone.
foreach ($id in @(Invoke-Docker image ls -q --no-trunc -f dangling=true -f "label=com.docker.compose.project=$app") | Where-Object { $_ -and $_ -notin $used -and $_ -ne $previous.Id } | Select-Object -Unique) {
  Invoke-Docker rmi $id | Out-Null
  Write-Host "Removed an unnamed build ($($id.Substring(7, 12)))"
}
if ($previous) { Write-Host "Kept $($previous.Tag), to go back to" }
