# safari-app/
> L2 | Parent: ../AGENTS.md

Sip Extension/Sip Extension.xcodeproj/: 按相对路径打包 WXT 入口、字体、许可、头像和关于页资源。
Sip Extension/Sip Extension/AppDelegate.swift: 关闭最后的引导窗口时退出。
Sip Extension/Sip Extension/ViewController.swift: 从 Safari 读取状态。切回应用时更新引导。按用户选择打开设置或桌面端。
Sip Extension/Sip Extension/Info.plist: 登记引导应用和主窗口。
Sip Extension/Sip Extension/Base.lproj/Main.storyboard: 布置应用窗口和网页视图。
Sip Extension/Sip Extension/Assets.xcassets/: 十档应用图标来自 assets/app-icon.icns。保留桌面留白和强调色。
Sip Extension/Sip Extension/Resources/Base.lproj/Main.html: 展示连接、段落翻译、伴读与剪藏快捷键。
Sip Extension/Sip Extension/Resources/Icon.png: 引导窗口使用 public/icon/128.png 的副本。
Sip Extension/Sip Extension/Resources/Style.css: 随系统切换深浅外观。
Sip Extension/Sip Extension/Resources/Script.js: 按启用和安装状态显示主操作。启用后引导打开独立伴读窗。四种语言共用同一个页面。
Sip Extension/Sip Extension Extension/Info.plist: 注册 Safari 网页扩展。
Sip Extension/Sip Extension Extension/SafariWebExtensionHandler.swift: 响应宿主消息。正文和笔记由网页扩展传给桌面端。

[PROTOCOL]: Update this header on change, then check AGENTS.md
