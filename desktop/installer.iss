; Inno Setup-script voor F-licentie. Wordt gebouwd door de workflow (zie .github/workflows/desktop-exe.yml).
; Lokaal: iscc /DAppVersion=1.1 installer.iss  (eerst ./build.sh windows, zodat dist\F-licentie.exe bestaat)
#ifndef AppVersion
  #define AppVersion "1.0"
#endif

[Setup]
AppId={{6B0A4E52-3C3F-4C5C-9D3B-F1C1E5E6A101}
AppName=F-licentie oefenen
AppVersion={#AppVersion}
AppPublisher=F-licentie trainer
DefaultDirName={autopf}\F-licentie
DefaultGroupName=F-licentie
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=dist
OutputBaseFilename=F-licentie-setup
SetupIconFile=launcher\icon.ico
UninstallDisplayIcon={app}\F-licentie.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "dutch"; MessagesFile: "compiler:Languages\Dutch.isl"

[Tasks]
Name: "desktopicon"; Description: "Een snelkoppeling op het &bureaublad maken"; GroupDescription: "Snelkoppelingen:"
Name: "autostart"; Description: "F-licentie &automatisch starten met Windows (op de achtergrond, icoontje bij de klok)"; GroupDescription: "Opstarten:"; Flags: unchecked

[Files]
Source: "dist\F-licentie.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "launcher\icon.ico"; DestDir: "{app}"; DestName: "F-licentie.ico"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\F-licentie"; Filename: "{app}\F-licentie.exe"; IconFilename: "{app}\F-licentie.ico"
Name: "{autodesktop}\F-licentie"; Filename: "{app}\F-licentie.exe"; IconFilename: "{app}\F-licentie.ico"; Tasks: desktopicon
Name: "{userstartup}\F-licentie"; Filename: "{app}\F-licentie.exe"; Parameters: "--no-browser"; IconFilename: "{app}\F-licentie.ico"; Tasks: autostart

[Run]
Filename: "{app}\F-licentie.exe"; Description: "F-licentie nu starten"; Flags: nowait postinstall skipifsilent

[Code]
// Een draaiende versie (en zijn database) moet eerst stoppen, anders kan het bestand niet worden vervangen.
procedure StopRunning;
var R: Integer;
begin
  Exec('taskkill', '/IM F-licentie.exe /F', '', SW_HIDE, ewWaitUntilTerminated, R);
  Exec('taskkill', '/IM pocketbase.exe /F', '', SW_HIDE, ewWaitUntilTerminated, R);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRunning;
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then StopRunning;
end;
