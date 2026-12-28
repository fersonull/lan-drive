Option Explicit

Dim fso, shell, scriptDir, projectRoot, pidFile, logFile, existingPid, cmd

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
projectRoot = fso.GetParentFolderName(scriptDir)
pidFile = projectRoot & "\data\server.pid"
logFile = projectRoot & "\data\server.log"

If Not fso.FolderExists(projectRoot & "\data") Then
  fso.CreateFolder(projectRoot & "\data")
End If

' Prevent duplicate background instances
If fso.FileExists(pidFile) Then
  On Error Resume Next
  existingPid = Trim(fso.OpenTextFile(pidFile, 1).ReadAll)
  If IsNumeric(existingPid) Then
    Dim wmi, procs
    Set wmi = GetObject("winmgmts:\\.\root\cimv2")
    Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ProcessId = " & existingPid)
    If procs.Count > 0 Then
      WScript.Quit 0
    End If
  End If
  On Error GoTo 0
End If

shell.CurrentDirectory = projectRoot
cmd = "cmd.exe /c node src\server.ts >> """ & logFile & """ 2>&1"
shell.Run cmd, 0, False
