# Adds what the photo pages need and this repository does not hold: the street map software and the simple world map.
param([Parameter(Mandatory)] [string] $Out) # goes into app/sandook
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$work = New-Item -ItemType Directory -Force (Join-Path ([IO.Path]::GetTempPath()) "sandook-pages-$PID")
$archive = Join-Path $work 'maplibre.tgz'
curl --fail --silent --show-error --location --retry 5 --output $archive https://registry.npmjs.org/maplibre-gl/-/maplibre-gl-6.9.0.tgz
$print = [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData([IO.File]::ReadAllBytes($archive)))
if ($print -ne 'vFMwMK0Zs+NM/rOMSdtu8bO30DIexhBEVi5KC6f70/XtI+L/K2wC3LsDCAXFZ4s8ik5gAuDugfCNbpllpdJ9bA==') { throw 'The map software is not the expected file' }
tar -xzf $archive -C $work
$maplibre = New-Item -ItemType Directory -Force "$Out/maplibre"
New-Item -ItemType Directory -Force "$Out/img" | Out-Null
foreach ($name in 'dist/maplibre-gl.mjs', 'dist/maplibre-gl-shared.mjs', 'dist/maplibre-gl-worker.mjs', 'dist/maplibre-gl.css', 'LICENSE.txt') { Copy-Item "$work/package/$name" $maplibre }
node "$PSScriptRoot/map.mjs" "$Out/img/world.json"
Remove-Item $work -Recurse