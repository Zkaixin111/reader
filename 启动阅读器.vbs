' Novel Reader Launcher - opens the packaged desktop app window
Option Explicit
Dim ws, appDir, nodeExe, launcher, envVars
Set ws = CreateObject("WScript.Shell")

appDir = "D:\soft\NovelReader"
nodeExe = appDir & "\bin\node.exe"
launcher = appDir & "\launcher.js"

' Remove ELECTRON_RUN_AS_NODE so the packaged app runs as a real Electron window.
Set envVars = ws.Environment("PROCESS")
envVars.Remove("ELECTRON_RUN_AS_NODE")

' launcher.js resolves the (Chinese-named) exe path and starts it.
ws.Run """" & nodeExe & """ """ & launcher & """", 0, False
