# MediaWall 大屏端（Android APP）

面向电视 / 19:9 横屏的多媒体展示大屏客户端，以全屏沉浸式 WebView 加载 MediaWall 后台的 `/screen?code=xxx` 页面。零第三方依赖，仅需 Android SDK 即可构建。

## 功能
- 全屏横屏沉浸显示，隐藏状态栏与导航栏，屏幕常亮
- 首次打开可配置「服务器地址」与「设备码」，保存后自动进入大屏
- 设备码留空时自动向后台申领设备码（在后台「设备管理」中绑定即可）
- 支持图片、视频、视频链接、直播源(HLS)、文字跑马灯、天气时钟、网页、数据源等全部媒体类型
- 视频自动播放、Web 全屏视频、局域网 HTTP 混合内容、离线缓存续播
- 断网时显示友好的重试 / 修改设置界面
- 双击返回键进入设置页；设置页双击返回键退出应用

## 使用步骤
1. 安装 APK 到 Android 电视 / 电视盒子 / 平板（Android 5.0+）
2. 首次启动填写后台服务地址，例如 `http://192.168.1.100:8787`（运行后台的电脑局域网 IP）
3. 设备码填写后台「设备管理」中对应设备的码；留空则自动申领新设备并在后台绑定
4. 点「进入大屏」即可展示；需要改地址时双击返回键

## 构建 APK

### 方式一：GitHub Actions（推荐，无需本地环境）
推送到 GitHub 后自动触发 `.github/workflows/build-apk.yml`，在 Actions 的 Artifacts 或 Releases 中下载 `MediaWall-Screen-v1.0.apk`。

### 方式二：本地构建
需要 JDK 17 + Android SDK（platform 34、build-tools 34.0.0）+ Gradle 8.7：
```bash
gradle assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

## 与后台配合
本 APP 是展示端，需配合 MediaWall 后台服务（默认 8787 端口）使用。大屏端 API 免登录，通过设备码区分设备，支持 SSE 实时推送、心跳、ACK 回执、远程截图、紧急插播与离线缓存。
