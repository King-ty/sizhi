; Inno Setup script template for 司直 sizhi (Windows installer packaging config; not a local hard gate on macOS)
; Build on Windows runner via: iscc /DMyAppVersion=0.3.0 /DSourceDir=..\release-dist\win-package packaging\windows\inno-setup.iss

#ifndef MyAppVersion
  #define MyAppVersion "0.3.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\release-dist\packages\windows-stage"
#endif

[Setup]
AppName=司直 Sizhi
AppVersion={#MyAppVersion}
AppPublisher=King-ty
DefaultDirName={localappdata}\sizhi
DefaultGroupName=司直 Sizhi
PrivilegesRequired=lowest
OutputDir={#SourceDir}\..\installer
OutputBaseFilename=sizhi-setup-{#MyAppVersion}-windows-x64
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Files]
Source: "{#SourceDir}\sizhi.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "{#SourceDir}\resources\*"; DestDir: "{app}\resources"; Flags: recursesubdirs ignoreversion skipifsourcedoesntexist

[Registry]
Root: HKCU; Subkey: "Environment"; ValueType: expandsz; ValueName: "Path"; ValueData: "{olddata};{app}\bin"; Flags: preservestringtype uninsdeletevalue noerror
