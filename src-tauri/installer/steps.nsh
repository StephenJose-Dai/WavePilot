!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEPAGE_TITLE "$(WPWelcome)"
!define MUI_WELCOMEPAGE_TEXT "$(WPStart)"
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(WPPath)"
!define MUI_FINISHPAGE_TITLE "$(WPDone)"
!define MUI_FINISHPAGE_TEXT "$(WPFinish)"
LangString WPWelcome 2052 "欢迎安装 WavePilot"
LangString WPWelcome 1033 "Welcome to WavePilot"
LangString WPStart 2052 "频航 · 数字电台$\r$\n$\r$\n接下来请选择安装位置。安装向导会为你配置客户端、运行库和本地帮助。$\r$\n$\r$\n如果正在升级，请先结束通联，再从系统托盘退出 WavePilot。"
LangString WPStart 1033 "Digital radio$\r$\n$\r$\nChoose a destination for WavePilot, its runtime and local help.$\r$\n$\r$\nBefore upgrading, end your session and quit WavePilot from the system tray."
LangString WPPath 2052 "请选择程序安装位置。账户配置与通联日志单独保存在当前用户的数据目录中。"
LangString WPPath 1033 "Choose where to install WavePilot. Settings and logs are stored separately in your user profile."
LangString WPDone 2052 "WavePilot 已安装"
LangString WPDone 1033 "WavePilot is ready"
LangString WPFinish 2052 "首次使用时，请在「账户与身份」中设置电台资料，再选择服务器。$\r$\n$\r$\n关闭主窗口后，可以从系统托盘重新打开。"
LangString WPFinish 1033 "On first launch, set up your station identity and select a server.$\r$\n$\r$\nYou can reopen a hidden window from the system tray."
; The program asks Windows to prefer the discrete graphics card, see src/gpu.rs.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${EndIf}
!macroend
