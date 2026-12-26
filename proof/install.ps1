# Installs the two finished apps the way a user would, and makes the pictures the test uses.
param(
  [Parameter(Mandatory)] [string] $Samples,
  [string] $ImmichSetup,
  [switch] $Talk
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$setups = @()
$nextcloudSetup = "$env:RUNNER_TEMP\Nextcloud-Server-Setup.exe"
curl.exe --fail --silent --show-error --location --retry 5 --output $nextcloudSetup https://github.com/12thpassengineer/nextcloud-windows/releases/download/test-version/Nextcloud-Server-Setup.exe
$setups += $nextcloudSetup
if ($ImmichSetup) { $setups += $ImmichSetup }
$running = $setups | ForEach-Object { Start-Process $_ '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -PassThru }
foreach ($setup in $running) {
  $setup.WaitForExit()
  if ($setup.ExitCode -ne 0) { throw "$($setup.StartInfo.FileName) ended with $($setup.ExitCode)" }
}
$app = "$env:LOCALAPPDATA\Programs\Nextcloud Server"

if ($Talk) {
  $file = "$env:RUNNER_TEMP\talk.tar.gz"
  curl.exe --fail --silent --show-error --location --retry 5 --output $file https://github.com/nextcloud-releases/spreed/releases/download/v25.0.10/spreed-v25.0.10.tar.gz
  if ((Get-FileHash $file).Hash -ne '9152c84c0e0e15a48f451ced213d399ef276136d886e8e80c94411187726546e') { throw 'Talk is not the expected file' }
  tar -xf $file -C "$app\nextcloud\apps"
}

$archive = "$env:RUNNER_TEMP\maplibre.tgz"
curl.exe --fail --silent --show-error --location --retry 5 --output $archive https://registry.npmjs.org/maplibre-gl/-/maplibre-gl-6.9.0.tgz
$print = [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData([IO.File]::ReadAllBytes($archive)))
if ($print -ne 'vFMwMK0Zs+NM/rOMSdtu8bO30DIexhBEVi5KC6f70/XtI+L/K2wC3LsDCAXFZ4s8ik5gAuDugfCNbpllpdJ9bA==') { throw 'The map software is not the expected file' }
$unpacked = New-Item -ItemType Directory -Force "$env:RUNNER_TEMP\maplibre"
tar -xf $archive -C $unpacked
$maplibre = New-Item -ItemType Directory -Force "$PSScriptRoot\..\app\sandook\maplibre"
Copy-Item "$unpacked\package\dist\maplibre-gl.mjs", "$unpacked\package\dist\maplibre-gl-shared.mjs", "$unpacked\package\dist\maplibre-gl-worker.mjs", "$unpacked\package\dist\maplibre-gl.css", "$unpacked\package\LICENSE.txt" $maplibre

New-Item -ItemType Directory -Force $Samples | Out-Null
node "$PSScriptRoot\..\build\map.mjs" "$PSScriptRoot\..\app\sandook\img\world.json"
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::new(1600, 1200)
$canvas = [System.Drawing.Graphics]::FromImage($image)
$canvas.Clear([System.Drawing.Color]::SkyBlue)
$canvas.FillEllipse([System.Drawing.Brushes]::Gold, 1050, 180, 260, 260)
$canvas.FillRectangle([System.Drawing.Brushes]::Teal, 0, 700, 1600, 500)
$canvas.FillRectangle([System.Drawing.Brushes]::SandyBrown, 0, 980, 1600, 220)
$image.Save("$Samples\plain.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg)
& "$app\ffmpeg\ffmpeg.exe" -loglevel error -y -f lavfi -i 'testsrc=duration=3:size=640x360:rate=25' -pix_fmt yuv420p "$Samples\film.mp4"
curl.exe --fail --silent --show-error --location --retry 5 --output "$Samples\iphone.heic" https://raw.githubusercontent.com/immich-app/test-assets/main/formats/heic/IMG_2682.heic
Get-ChildItem $Samples | ForEach-Object { '{0} {1:n0}' -f $_.Name, $_.Length }