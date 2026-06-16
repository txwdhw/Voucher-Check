!macro customInstall
  ; 安装完毕后给出 Python 检查提示（PyInstaller 已打包到 resources/engine，无需系统 Python）
  DetailPrint "凭证检查智能体：Python 引擎已随安装包分发，无需额外安装 Python。"
!macroend

!macro customUnInstall
  ; 卸载时清理本地豁免库与规则缓存
  DeleteRegKey HKCU "Software\VoucherChecker"
!macroend
