' Starts the AgentOffice server without a window (used by the logon task and by
' "npm run setup -- server start" on Windows). It does not look at the port: when the port is
' taken, the server itself logs why and exits.
' Output goes to <data>\logs\server-<yyyy-mm-dd>.log, where <data> is CLAUDE_OFFICE_DATA_DIR or
' the repo's data folder. Argument 1: the node.exe to run (else "node" from PATH).
Option Explicit
Dim fso, sh, repo, node, dataDir, logDir, d, logFile, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If WScript.Arguments.Count > 0 Then
  node = WScript.Arguments(0)
Else
  node = "node"
End If
dataDir = sh.ExpandEnvironmentStrings("%CLAUDE_OFFICE_DATA_DIR%")
If dataDir = "%CLAUDE_OFFICE_DATA_DIR%" Or dataDir = "" Then dataDir = repo & "\data"
' A relative folder is relative to the repo, as for the server (its cwd is the repo).
If Mid(dataDir, 2, 1) <> ":" And Left(dataDir, 2) <> "\\" Then dataDir = fso.BuildPath(repo, dataDir)
dataDir = fso.GetAbsolutePathName(dataDir)
logDir = dataDir & "\logs"
If Not fso.FolderExists(dataDir) Then fso.CreateFolder dataDir
If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir
d = Now
logFile = logDir & "\server-" & Year(d) & "-" & Right("0" & Month(d), 2) & "-" & Right("0" & Day(d), 2) & ".log"
sh.CurrentDirectory = repo
' cmd /s /c ""node" "repo\server.js" >> "log" 2>&1": /s strips only the outer quotes.
cmd = "cmd.exe /s /c """"" & node & """ """ & repo & "\server.js"" >> """ & logFile & """ 2>&1"""
sh.Run cmd, 0, False
