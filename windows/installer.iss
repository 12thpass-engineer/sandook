; Makes Sandook-Setup.exe. Usage: ISCC /DApp=<assembled app folder> /O<output folder> installer.iss
; It installs for the current user only, so it needs no administrator password.

#ifndef App
  #error Pass the assembled app folder with /DApp=
#endif

[Setup]
AppId={{6D2C1F0B-93B7-4E0C-8C55-5A7E3B1D94F2}
AppName=Sandook
AppVersion=0.2.0
AppVerName=Sandook
VersionInfoVersion=0.2.0.0
AppPublisherURL=https://github.com/12thpassengineer/sandook
DefaultDirName={autopf}\Sandook
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
; the name Sandook.exe holds while it runs
AppMutex=SandookForWindows
OutputBaseFilename=Sandook-Setup
SetupIconFile=build\sandook.ico
UninstallDisplayIcon={app}\Sandook.exe
LicenseFile=LICENSE
WizardStyle=modern
Compression=lzma2/normal
SolidCompression=yes
LZMANumBlockThreads=4

[Tasks]
Name: desktopicon; Description: "Put Sandook on the desktop"; Flags: unchecked

[InstallDelete]
; files an older version had and this one does not
Type: filesandordirs; Name: "{app}\nextcloud"
Type: filesandordirs; Name: "{app}\site"
Type: filesandordirs; Name: "{app}\php"
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\recognition"
Type: filesandordirs; Name: "{app}\bridge"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\ui"

[Files]
Source: "{#App}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Sandook"; Filename: "{app}\Sandook.exe"
Name: "{autodesktop}\Sandook"; Filename: "{app}\Sandook.exe"; Tasks: desktopicon

[Registry]
; the startup entry, which the app itself adds if the user asks for it
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "Sandook"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\Sandook.exe"; Description: "Open Sandook"; Flags: nowait postinstall skipifsilent

[Messages]
ConfirmUninstall=Remove Sandook from this PC?%n%nYour files and Sandook's database stay where they are.
