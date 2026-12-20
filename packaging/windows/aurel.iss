; AUREL per-user Windows installer (NSIS).
; Build: makensis -DVERSION=0.1.2 packaging/windows/aurel.iss
; Expects the extracted aurel-win-x64.zip contents in packaging/windows/payload/.
!ifndef VERSION
  !define VERSION "0.0.0"
!endif

!include "MUI2.nsh"

Name "AUREL ${VERSION}"
Caption "Install AUREL ${VERSION}"
OutFile "../../release-assets/aurel-setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\aurel"
InstallDirRegKey HKCU "Software\AUREL" "InstallDir"
RequestExecutionLevel user
Unicode true
SetCompressor /SOLID lzma
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "AUREL"
VIAddVersionKey "FileDescription" "AUREL setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "AUREL contributors"

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "AUREL" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "payload\*"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateDirectory "$SMPROGRAMS\AUREL"
  CreateShortCut "$SMPROGRAMS\AUREL\AUREL.lnk" "$INSTDIR\aurel.exe" "" "$INSTDIR\aurel.exe"
  CreateShortCut "$SMPROGRAMS\AUREL\Uninstall AUREL.lnk" "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "Software\AUREL" "InstallDir" "$INSTDIR"

  ; Explorer right-click "Open AUREL here" on a folder and in a folder background.
  WriteRegStr HKCU "Software\Classes\Directory\shell\AurelHere" "" "Open AUREL here"
  WriteRegStr HKCU "Software\Classes\Directory\shell\AurelHere" "Icon" "$INSTDIR\aurel.exe"
  WriteRegStr HKCU "Software\Classes\Directory\shell\AurelHere\command" "" '"$INSTDIR\aurel.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\AurelHere" "" "Open AUREL here"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\AurelHere" "Icon" "$INSTDIR\aurel.exe"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\AurelHere\command" "" '"$INSTDIR\aurel.exe" "%V"'

  Call AddToUserPath

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "DisplayName" "AUREL"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "Publisher" "AUREL"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "DisplayIcon" "$INSTDIR\aurel.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\AUREL\AUREL.lnk"
  Delete "$SMPROGRAMS\AUREL\Uninstall AUREL.lnk"
  RMDir "$SMPROGRAMS\AUREL"

  DeleteRegKey HKCU "Software\Classes\Directory\shell\AurelHere"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\AurelHere"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AUREL"
  DeleteRegKey HKCU "Software\AUREL"

  Call un.RemoveFromUserPath
  RMDir /r "$INSTDIR"
SectionEnd

; Append $INSTDIR to the per-user PATH once.
Function AddToUserPath
  ReadRegStr $R0 HKCU "Environment" "Path"
  StrCpy $R1 $R0
  Call FindAppEntry
  StrCmp $R2 "1" AddPath_done
  StrCmp $R0 "" AddPath_empty
  WriteRegExpandStr HKCU "Environment" "Path" "$R0;$INSTDIR"
  Goto AddPath_done
AddPath_empty:
  WriteRegExpandStr HKCU "Environment" "Path" "$INSTDIR"
AddPath_done:
FunctionEnd

; Input: $R1 is a PATH value. Output: $R2 is "1" when an entry equals $INSTDIR.
Function FindAppEntry
  StrCpy $R2 "0"
  StrCpy $R3 ""
  StrCpy $R4 0
  StrLen $R5 $R1
FindAppEntry_loop:
  IntCmp $R4 $R5 FindAppEntry_atend FindAppEntry_atend
  StrCpy $R6 $R1 1 $R4
  StrCmp $R6 ";" FindAppEntry_atend
  StrCpy $R3 "$R3$R6"
  IntOp $R4 $R4 + 1
  Goto FindAppEntry_loop
FindAppEntry_atend:
  StrCmp $R3 $INSTDIR FindAppEntry_match
  StrCmp $R4 $R5 FindAppEntry_done
  StrCpy $R3 ""
  IntOp $R4 $R4 + 1
  Goto FindAppEntry_loop
FindAppEntry_match:
  StrCpy $R2 "1"
FindAppEntry_done:
FunctionEnd

; Remove only the $INSTDIR entry from the per-user PATH during uninstall.
Function un.RemoveFromUserPath
  ReadRegStr $R0 HKCU "Environment" "Path"
  StrCmp $R0 "" RemovePath_done
  StrCpy $R1 ""
  StrCpy $R3 ""
  StrCpy $R4 0
  StrLen $R5 $R0
RemovePath_loop:
  IntCmp $R4 $R5 RemovePath_atend RemovePath_atend
  StrCpy $R6 $R0 1 $R4
  StrCmp $R6 ";" RemovePath_atend
  StrCpy $R3 "$R3$R6"
  IntOp $R4 $R4 + 1
  Goto RemovePath_loop
RemovePath_atend:
  StrCmp $R3 "" RemovePath_skip
  StrCmp $R3 $INSTDIR RemovePath_skip
  StrCmp $R1 "" RemovePath_first
  StrCpy $R1 "$R1;$R3"
  Goto RemovePath_skip
RemovePath_first:
  StrCpy $R1 "$R3"
RemovePath_skip:
  StrCpy $R3 ""
  StrCmp $R4 $R5 RemovePath_alldone
  IntOp $R4 $R4 + 1
  Goto RemovePath_loop
RemovePath_alldone:
  WriteRegExpandStr HKCU "Environment" "Path" "$R1"
RemovePath_done:
FunctionEnd
