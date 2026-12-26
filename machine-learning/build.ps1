# Makes a folder with Python and Immich's machine learning that runs from anywhere on 64-bit Windows.
param(
  [Parameter(Mandatory)] [string] $Immich, # a copy of Immich's source, which this changes
  [Parameter(Mandatory)] [string] $Output
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$python = @{
  url = 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.13.18%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz'
  sha256 = '8eeb270d51cc9cd544cb6c314719f170b251859b61016ec7915494d016ef5932'
}
$uv = @{
  url = 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip'
  sha256 = '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'
}
# Only what is asked of the packages that are built here, which the lock file does not cover.
$env:UV_EXCLUDE_NEWER = '2026-12-20T00:00:00Z'

$work = Join-Path ([IO.Path]::GetTempPath()) "sandook-ml-$PID"
New-Item -ItemType Directory $work, $Output -Force | Out-Null
$Output = (Resolve-Path $Output).Path
$Immich = (Resolve-Path $Immich).Path

function Get-Checked($part, $name) {
  $file = Join-Path $work $name
  curl.exe --fail --silent --show-error --location --retry 5 --output $file $part.url
  if ((Get-FileHash $file).Hash -ne $part.sha256) { throw "$name is not the expected file" }
  $file
}

tar -xf (Get-Checked $python 'python.tar.gz') -C $Output
Expand-Archive (Get-Checked $uv 'uv.zip') "$work\uv"
$runtime = "$Output\python"
$packages = "$runtime\Lib\site-packages"

git -C $Immich apply --whitespace=nowarn "$PSScriptRoot\windows.patch"

# The lock file has a hash for every package. rapidocr only serves older models for reading text, and brings many others.
$env:UV_PROJECT_ENVIRONMENT = "$work\venv"
$unused = 'rapidocr', 'antlr4-python3-runtime', 'omegaconf', 'shapely', 'pyclipper', 'gunicorn'
$skip = $unused | ForEach-Object { '--no-install-package'; $_ }
& "$work\uv\uv.exe" sync --project "$Immich\machine-learning" --python "$runtime\python.exe" --frozen --extra cpu --no-dev --no-install-project --no-compile-bytecode --link-mode copy @skip

Remove-Item $packages -Recurse -Force
Copy-Item "$work\venv\Lib\site-packages" $packages -Recurse
Get-ChildItem $packages -Filter '_virtualenv*' | Remove-Item -Force
Copy-Item "$Immich\machine-learning\immich_ml" "$packages\immich_ml" -Recurse
Copy-Item "$PSScriptRoot\sandook_ml.py" $packages
Copy-Item "$PSScriptRoot\models.json" "$packages\sandook_models.json"
Copy-Item "$PSScriptRoot\LICENSES.md" $Output
Copy-Item "$Immich\LICENSE" "$Output\LICENSE-Immich.txt"

foreach ($unneeded in 'include', 'libs', 'tcl', 'Scripts', 'share', 'Lib\idlelib', 'Lib\tkinter', 'Lib\turtledemo', 'Lib\ensurepip', 'Lib\test', 'Lib\lib2to3') {
  if (Test-Path "$runtime\$unneeded") { Remove-Item "$runtime\$unneeded" -Recurse -Force }
}
Get-ChildItem "$runtime\DLLs" -Include '_tkinter.pyd', 'tcl*.dll', 'tk*.dll' -Recurse | Remove-Item

# Windows does not have these unless another program brought them.
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$visualStudio = & $vswhere -latest -products * -property installationPath
$redist = Get-ChildItem "$visualStudio\VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT" -Directory | Sort-Object FullName | Select-Object -Last 1
Copy-Item "$redist\msvcp140*.dll", "$redist\vcruntime140*.dll" $runtime -Force

# With this file Python ignores the settings and packages of any other Python on the computer.
Set-Content "$runtime\python313._pth" "DLLs`nLib`nLib\site-packages`nimport site"

# Ready-made, so that the folder may be read-only. The names in it are relative, for errors.
& "$runtime\python.exe" -m compileall -q --invalidation-mode unchecked-hash -s $Output "$runtime\Lib"
if (Get-ChildItem $Output -Recurse -Filter direct_url.json) { Get-ChildItem $Output -Recurse -Filter direct_url.json | Remove-Item }

$size = (Get-ChildItem $Output -Recurse -File | Measure-Object Length -Sum)
'{0:n0} files, {1:n0} MB' -f $size.Count, ($size.Sum / 1MB)
Get-ChildItem $packages -Directory | ForEach-Object { [pscustomobject]@{ MB = [math]::Round((Get-ChildItem $_ -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1); Name = $_.Name } } | Sort-Object MB -Descending | Select-Object -First 15 | Format-Table | Out-String
Remove-Item $work -Recurse -Force
