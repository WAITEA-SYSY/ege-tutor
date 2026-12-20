' Запуск ЕГЭ-репетитора без окна консоли.
' Вызывает launcher.mjs через node.exe; всё остальное он делает сам.
Option Explicit

Dim sh, fso, base, nodeExe, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

base = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

' ищем node: сначала рядом с приложением (установщик кладёт его туда),
' потом старый системный путь, потом PATH
nodeExe = base & "\node.exe"
If Not fso.FileExists(nodeExe) Then
  nodeExe = "C:\programs\node_js\node.exe"
  If Not fso.FileExists(nodeExe) Then
    nodeExe = "node.exe"
  End If
End If

cmd = """" & nodeExe & """ """ & base & "\launcher\launcher.mjs"""

' 0 = скрытое окно, False = не ждать завершения
sh.CurrentDirectory = base
sh.Run cmd, 0, False
