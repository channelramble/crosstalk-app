; Both architectures upgrade the same per-user app. Keep the MSIX-free
; application separate from the hub and from the user's local data.
[Setup]
AppId={{285FD62F-628A-49B5-916A-60F2679813B2}
AppName=Crosstalk
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersion}.0
AppPublisher=Crosstalk
AppPublisherURL=https://github.com/channelramble/crosstalk-app
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Crosstalk
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
MinVersion=10.0.17763
#if Platform == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif
OutputBaseFilename=Crosstalk-windows-{#Platform}-setup
SetupIconFile=..\hub-tray\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\Crosstalk.exe
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Excludes: "*.pdb"; Flags: recursesubdirs ignoreversion
Source: "..\..\THIRD_PARTY_NOTICES.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Crosstalk"; Filename: "{app}\Crosstalk.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\Crosstalk.exe"; Description: "Open Crosstalk"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\Crosstalk.exe"; Parameters: "--unregister"; Flags: runhidden waituntilterminated skipifdoesntexist; RunOnceId: "Crosstalk-shell"

[Code]
// AppMutex alone rejects a hidden tray app before it can close. Ask the
// installed binary to signal the running instance, then verify its exit.
function CloseRunningApp: Boolean;
var
  ExitCode: Integer;
begin
  Result := True;
  if CheckForMutexes('Local\Crosstalk.Desktop.Running.v1') then
  begin
    Result := Exec(ExpandConstant('{app}\Crosstalk.exe'), '--shutdown-for-setup',
                   '', SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
    if Result then
      Result := not CheckForMutexes('Local\Crosstalk.Desktop.Running.v1');
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not CloseRunningApp then
    Result := 'Quit Crosstalk in the taskbar notification area, then try again.';
end;

function InitializeUninstall: Boolean;
begin
  Result := CloseRunningApp;
  if not Result then
    SuppressibleMsgBox('Quit Crosstalk in the taskbar notification area, then try again.',
                       mbError, MB_OK, IDOK);
end;
