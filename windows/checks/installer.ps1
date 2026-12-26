# Installs Sandook-Setup.exe like a user would, starts the installed app, then uninstalls it and checks nothing is lost.
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Data # from an earlier run, already set up
)
$ErrorActionPreference = 'Stop'
$app = "$env:LOCALAPPDATA\Programs\Sandook"
$shortcut = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Sandook.lnk"

function Assert-That([bool] $Condition, [string] $Message) { if (-not $Condition) { throw $Message } }
function Wait-Until([string] $What, [int] $Seconds, [scriptblock] $Check) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while (-not (& $Check)) {
    if ((Get-Date) -gt $deadline) { throw "timed out waiting for $What" }
    Start-Sleep -Milliseconds 500
  }
}
function Test-Sandook { try { (Invoke-RestMethod 'http://127.0.0.1:8282/status.php' -TimeoutSec 5).installed -eq $true } catch { $false } }

# what an older version had, which the installer has to take away
New-Item -ItemType Directory -Force "$app\nextcloud" | Out-Null
Set-Content "$app\nextcloud\old.php" 'old'

$watch = [Diagnostics.Stopwatch]::StartNew()
$install = Start-Process $Setup '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
Assert-That ($install.ExitCode -eq 0) "the installer ended with $($install.ExitCode)"
Assert-That (Test-Path "$app\Sandook.exe") 'Sandook.exe is missing after installing'
Assert-That (Test-Path $shortcut) 'the Start menu entry is missing'
"ok   installs in {0:n0} seconds, without administrator rights" -f $watch.Elapsed.TotalSeconds

Assert-That (-not (Test-Path "$app\nextcloud")) 'the program folder of the old version is still there'
Assert-That (-not (Test-Path "$app\site\core\skeleton")) 'sample files for new accounts are in the package'
$named = @(Get-ChildItem $app -Recurse -Filter '*nextcloud*' | Where-Object { $_.FullName -notlike "$app\site\*" -and $_.FullName -notlike "$app\licenses\*" })
Assert-That ($named.Count -eq 0) "installed under the old name: $($named.FullName -join ', ')"
'ok   nothing is installed under another product''s name'

$folder = (Get-Content "$Data\location.json" -Raw | ConvertFrom-Json).folder
$before = (Get-ChildItem $folder -Recurse -File -Exclude *.log).Count
$env:SANDOOK_APP_DATA = $Data
Start-Process "$app\Sandook.exe"
Wait-Until 'the installed app to start Sandook' 240 { Test-Sandook }
'ok   the installed app starts Sandook'
Stop-Process -Name Sandook -Force
Wait-Until 'everything to close' 60 { -not (Get-Process | Where-Object { $_.Path -like "$app\*" }) }

$remove = Start-Process "$app\unins000.exe" '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
Assert-That ($remove.ExitCode -eq 0) "the uninstaller ended with $($remove.ExitCode)"
Wait-Until 'the app folder to go' 60 { -not (Test-Path "$app\Sandook.exe") }
Assert-That (-not (Test-Path $shortcut)) 'the Start menu entry is still there'
Assert-That (Test-Path "$folder\system\database\PG_VERSION") 'the database is gone after uninstalling'
Assert-That (Test-Path "$Data\location.json") 'the pointer to the folder is gone after uninstalling'
Assert-That ((Get-ChildItem $folder -Recurse -File -Exclude *.log).Count -ge $before * 0.9) 'files are missing after uninstalling'
$left = if (Test-Path $app) { Get-ChildItem $app -Recurse -File } else { @() }
Assert-That ($left.Count -eq 0) "uninstalling left $($left.Count) files, such as $($left | Select-Object -First 1 -ExpandProperty FullName)"
'ok   uninstalling removes the app and keeps the files and database'
