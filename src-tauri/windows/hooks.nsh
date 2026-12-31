; Put the console launcher before the GUI executable, including on upgrades.
!include "LogicLib.nsh"
!include "StrFunc.nsh"
!include "WinMessages.nsh"
${StrStr}
${StrRep}
${UnStrRep}

!macro NSIS_HOOK_POSTINSTALL
  ClearErrors
  ReadRegStr $0 HKCU "Environment" "Path"
  ${If} ${Errors}
    ; A missing value and one too long for ReadRegStr both return an empty string.
    StrCpy $2 0
    ${Do}
      EnumRegValue $1 HKCU "Environment" $2
      ${If} $1 == "Path"
        Goto ce_ade_path_full
      ${EndIf}
      IntOp $2 $2 + 1
    ${LoopUntil} $1 == ""
    ClearErrors
  ${EndIf}
  StrLen $1 ";$0;$INSTDIR\bin;$INSTDIR;"
  IntOp $2 ${NSIS_MAX_STRLEN} - 1
  ${If} $1 >= $2
    Goto ce_ade_path_full
  ${EndIf}
  ${StrStr} $1 ";$0;" ";$INSTDIR\bin;"
  ${If} $1 == ""
    StrCpy $2 "$INSTDIR\bin;$INSTDIR"
    ${StrRep} $1 ";$0;" ";$INSTDIR;" ";$2;"
    ${If} $0 == ""
      StrCpy $1 "$2"
    ${ElseIf} $1 == ";$0;"
      StrCpy $1 "$0;$2"
    ${Else}
      StrCpy $1 $1 -1 1
    ${EndIf}
    WriteRegExpandStr HKCU "Environment" "Path" "$1"
    SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${EndIf}
  Goto ce_ade_path_done
  ce_ade_path_full:
    DetailPrint "User PATH too long to update safely. Add $INSTDIR\bin to PATH manually."
    ClearErrors
  ce_ade_path_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $0 HKCU "Environment" "Path"
  StrLen $1 ";$0;"
  IntOp $2 ${NSIS_MAX_STRLEN} - 1
  ${If} $0 != ""
  ${AndIf} $1 < $2
    ${UnStrRep} $1 ";$0;" ";$INSTDIR\bin;" ";"
    ${UnStrRep} $1 "$1" ";$INSTDIR;" ";"
    ${If} $1 != ";$0;"
      StrCpy $1 $1 "" 1
      StrLen $2 $1
      ${If} $2 > 0
        IntOp $2 $2 - 1
        StrCpy $1 $1 $2
      ${EndIf}
      WriteRegExpandStr HKCU "Environment" "Path" "$1"
      SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
    ${EndIf}
  ${EndIf}
!macroend
