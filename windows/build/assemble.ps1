# Puts the finished parts together into one folder that runs without installing anything else.
param(
  [Parameter(Mandatory)] [string] $Parts, # base.tar, pages.tar, photos.tar, recognition.tar, server.tar and window.tar
  [Parameter(Mandatory)] [string] $App
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$windows = Split-Path $PSScriptRoot
$repository = Split-Path $windows

New-Item -ItemType Directory $App, "$App\licenses" | Out-Null
foreach ($part in 'base', 'photos', 'window', 'recognition') { tar -xf "$Parts\$part.tar" -C $App }
Copy-Item "$repository\machine-learning\models.json" "$App\recognition"
Copy-Item "$repository\machine-learning\LICENSES.md" "$App\licenses\Faces and word search.md"
Remove-Item "$App\server\dist" -Recurse
tar -xf "$Parts\server.tar" -C "$App\server"

# what Microsoft's compiler needs at run time, so nothing has to be installed
$runtime = Get-ChildItem "$App\postgres\bin\vcruntime140*.dll", "$App\postgres\bin\msvcp140.dll"
Copy-Item $runtime "$App\node"
Copy-Item $runtime "$App\php"

Copy-Item "$windows\ui", "$windows\runtime", "$repository\bridge" $App -Recurse
Copy-Item "$repository\app\*" "$App\nextcloud\apps" -Recurse
tar -xf "$Parts\pages.tar" -C "$App\nextcloud\apps\sandook"
Copy-Item "$PSScriptRoot\icon.svg" "$App\ui\logo.svg"
Copy-Item "$windows\LICENSE" "$App\licenses\Sandook.txt"
Copy-Item "$windows\THIRD-PARTY.md" "$App\licenses"

$files = Get-ChildItem $App -Recurse -File
Get-ChildItem $App -Directory | ForEach-Object { '{0,-10} {1,6:n0} MB' -f $_.Name, ((Get-ChildItem $_ -Recurse -File | Measure-Object Length -Sum).Sum / 1MB) }
$longest = $files | Sort-Object { $_.FullName.Length } | Select-Object -Last 1
"{0:n0} files, {1:n0} MB, longest path {2} characters: {3}" -f $files.Count, (($files | Measure-Object Length -Sum).Sum / 1MB), ($longest.FullName.Length - $App.Length - 1), $longest.FullName.Substring($App.Length + 1)