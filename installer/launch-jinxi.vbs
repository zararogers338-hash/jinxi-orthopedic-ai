Option Explicit

Dim shell, fso, root, exePath, dataRoot, dataParent, dataPath, url, command, http, deadline, ready
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

root = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = fso.BuildPath(root, "Jinxi.Server.exe")
dataRoot = fso.BuildPath(shell.ExpandEnvironmentStrings("%LOCALAPPDATA%"), "Jinxi\data")
dataParent = fso.GetParentFolderName(dataRoot)
dataPath = fso.BuildPath(dataRoot, "jinxi.sqlite")
url = "http://127.0.0.1:3000"

If Not fso.FileExists(exePath) Then
  MsgBox "Jinxi.Server.exe was not found. Reinstall Jinxi.", 16, "Jinxi"
  WScript.Quit 2
End If

ready = False
On Error Resume Next
Set http = CreateObject("MSXML2.XMLHTTP.6.0")
http.Open "GET", url & "/api/health", False
http.setRequestHeader "Cache-Control", "no-cache"
http.Send
If Err.Number = 0 Then
  If http.Status = 200 And InStr(1, http.responseText, "jinxi-orthopedic-ai", 1) > 0 Then ready = True
End If
Err.Clear
On Error GoTo 0

If ready Then
  shell.Run url, 1, False
  WScript.Quit 0
End If

If Not fso.FolderExists(dataParent) Then fso.CreateFolder dataParent
If Not fso.FolderExists(dataRoot) Then fso.CreateFolder dataRoot

shell.Environment("Process")("JINXI_ROOT") = root
shell.Environment("Process")("JINXI_DB_PATH") = dataPath
shell.Environment("Process")("HOST") = "127.0.0.1"
shell.Environment("Process")("PORT") = "3000"

command = Chr(34) & exePath & Chr(34)
shell.Run command, 0, False

deadline = DateAdd("s", 35, Now)
Do While Now < deadline
  WScript.Sleep 350
  ready = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.XMLHTTP.6.0")
  http.Open "GET", url & "/api/health", False
  http.setRequestHeader "Cache-Control", "no-cache"
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 And InStr(1, http.responseText, "jinxi-orthopedic-ai", 1) > 0 Then ready = True
  End If
  Err.Clear
  On Error GoTo 0
  If ready Then Exit Do
Loop

If ready Then
  shell.Run url, 1, False
Else
  MsgBox "Jinxi did not become ready on 127.0.0.1:3000. Check whether another application is using port 3000.", 48, "Jinxi"
  WScript.Quit 3
End If
