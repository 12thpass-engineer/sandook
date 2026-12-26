# Makes the pictures and the film the checks use.
param([Parameter(Mandatory)] [string] $App, [Parameter(Mandatory)] [string] $Out)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
New-Item -ItemType Directory -Force $Out | Out-Null
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::new(1600, 1200)
$canvas = [System.Drawing.Graphics]::FromImage($image)
$canvas.Clear([System.Drawing.Color]::SkyBlue)
$canvas.FillEllipse([System.Drawing.Brushes]::Gold, 1050, 180, 260, 260)
$canvas.FillRectangle([System.Drawing.Brushes]::Teal, 0, 700, 1600, 500)
$canvas.FillRectangle([System.Drawing.Brushes]::SandyBrown, 0, 980, 1600, 220)
$image.Save("$Out\plain.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg)
& "$App\ffmpeg\ffmpeg.exe" -loglevel error -y -f lavfi -i 'testsrc=duration=3:size=640x360:rate=25' -pix_fmt yuv420p "$Out\film.mp4"
curl.exe --fail --silent --show-error --location --retry 5 --output "$Out\iphone.heic" https://raw.githubusercontent.com/immich-app/test-assets/main/formats/heic/IMG_2682.heic
Get-ChildItem $Out | ForEach-Object { '{0} {1:n0}' -f $_.Name, $_.Length }