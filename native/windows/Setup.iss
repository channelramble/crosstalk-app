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
const
  RunningApp = 'Local\Crosstalk.Desktop.Running.v1';
  Listed = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{285FD62F-628A-49B5-916A-60F2679813B2}_is1';

var
  // How the app's window stood, if the app itself runs this to update (SelfUpdate.cs). Empty when a person runs it.
  Update: String;
  Closed, Kept: Boolean;
  OldName, OldVersion: String;

function InitializeSetup: Boolean;
begin
  Result := True;
  Update := ExpandConstant('{param:UPDATE|}');
  if (Update <> 'front') and (Update <> 'behind') and (Update <> 'small') and (Update <> 'hidden') and (Update <> 'none') then
    Update := '';
end;

// AppMutex alone rejects a hidden tray app before it can close. Ask the
// installed binary to signal the running instance, then verify its exit.
function CloseRunningApp: Boolean;
var
  ExitCode: Integer;
begin
  Result := True;
  if CheckForMutexes(RunningApp) then
  begin
    Result := Exec(ExpandConstant('{app}\Crosstalk.exe'), '--shutdown-for-setup',
                   '', SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
    if Result then
      Result := not CheckForMutexes(RunningApp);
  end;
end;

function Before: String;
begin
  Result := ExpandConstant('{app}') + '-before';
end;

// A virus scanner or a WebView that is still closing can hold a file for a moment.
function Move(Source, Target: String): Boolean;
var
  Attempt: Integer;
begin
  for Attempt := 1 to 20 do
  begin
    Result := RenameFile(Source, Target);
    if Result then Exit;
    Sleep(500);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not CloseRunningApp then
    Result := 'Quit Crosstalk in the taskbar notification area, then try again.'
  else if Update <> '' then
  begin
    // The version before stays beside the new one until that one has started.
    Closed := True;
    RegQueryStringValue(HKCU, Listed, 'DisplayName', OldName);
    RegQueryStringValue(HKCU, Listed, 'DisplayVersion', OldVersion);
    DelTree(Before, True, True, True);
    Kept := Move(ExpandConstant('{app}'), Before);
    if Kept then
      Log('Update: version ' + OldVersion + ' stays beside the new one until that one has started.')
    else
      Result := 'Another program holds Crosstalk''s files. Restart this PC, then try again.';
  end;
end;

procedure OpenApp;
var
  ExitCode: Integer;
begin
  Exec(ExpandConstant('{app}\Crosstalk.exe'), '--updated ' + Update, ExpandConstant('{app}'), SW_SHOWNORMAL, ewNoWait, ExitCode);
end;

// The new version writes down its number once it is up.
function ComesUp: Boolean;
var
  Started: String;
  Version: AnsiString;
  Attempt: Integer;
begin
  Started := ExpandConstant('{localappdata}\Crosstalk\Installers\started');
  DeleteFile(Started);
  OpenApp;
  Result := False;
  for Attempt := 1 to 180 do
  begin
    Sleep(250);
    if LoadStringFromFile(Started, Version) and (Trim(String(Version)) = '{#AppVersion}') then
    begin
      Result := True;
      DeleteFile(Started);
      Exit;
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep <> ssPostInstall) or (Update = '') then Exit;
  WizardForm.Hide;
  if ComesUp then
  begin
    Log('Update: the new version has started.');
    Closed := False;
    DelTree(Before, True, True, True);
  end;
end;

// An update that stopped halfway or whose new version didn't start: the version before is back, as it stood. It says so itself.
procedure DeinitializeSetup;
var
  ExitCode: Integer;
begin
  if not Closed then Exit;
  if Kept then
  begin
    Log('Update: the new version did not start. Version ' + OldVersion + ' goes back.');
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM Crosstalk.exe', '', SW_HIDE, ewWaitUntilTerminated, ExitCode);
    Sleep(1000);
    DelTree(ExpandConstant('{app}'), True, True, True);
    if Move(Before, ExpandConstant('{app}')) and (OldVersion <> '') then
    begin
      RegWriteStringValue(HKCU, Listed, 'DisplayName', OldName);
      RegWriteStringValue(HKCU, Listed, 'DisplayVersion', OldVersion);
    end;
  end;
  if Update <> 'none' then OpenApp;
end;

function InitializeUninstall: Boolean;
begin
  Result := CloseRunningApp;
  if not Result then
    SuppressibleMsgBox('Quit Crosstalk in the taskbar notification area, then try again.',
                       mbError, MB_OK, IDOK);
end;
