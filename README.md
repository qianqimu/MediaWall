# MediaWall — 电视 / 19:9 横屏多媒体展示系统

面向数字标牌、电视与横屏大屏的一体化多媒体展示方案：**一个后台集中管理，多个大屏按设备码区分与定向推送**，配套 Android 大屏端 APP。

## 仓库结构

| 目录 | 说明 |
| --- | --- |
| `app/` | 后台服务（零第三方依赖，Node.js 18+）+ 管理后台 + 大屏端网页 + 手机 H5 |
| `mediawall-android/` | 大屏端 Android WebView 工程（含 GitHub Actions 自动构建 APK） |
| `apk/` | 已构建好的大屏端安装包 `MediaWall-Screen-v1.0.apk`（可直接下载安装） |

## 快速开始

### 1. 启动后台

```bash
cd app
node server.js
```

Windows 可直接双击 `app/start.bat`。默认端口 `8787`（可用 `PORT=9000 node server.js` 修改）。

- 管理后台：<http://localhost:8787/admin>
- 大屏演示：<http://localhost:8787/screen?code=MW-7K3P-9Q2M>
- 手机端：<http://localhost:8787/mobile>

首次启动默认账号：`admin / admin123`（平台管理员，仅审核账号与分配账号类型）、`demo / 123456`（VIP 演示账号）。

### 2. 安装大屏端 APP

下载 `apk/MediaWall-Screen-v1.1.0.apk` 或 [Releases](../../releases) 中的安装包，安装到 Android 电视 / 电视盒子 / 平板（Android 5.0+）。

启动后是**设备信息卡片页**（连接状态、网络、排期节目、设备信息、版本、分辨率、存储空间），点「设置」或「售后技术支持」卡片填写后台服务地址，例如 `http://192.168.1.100:8787`（运行后台电脑的局域网 IP），设备码可留空自动申领后在后台「设备管理」中绑定，也可直接填写已有设备码。保存后进入大屏；双击返回键可从大屏回到信息页。

### 3. 自动构建 APK

推送到 `main` 分支会自动触发 `mediawall-android/.github/workflows/build-apk.yml`，在 Actions 的 Artifacts 与 Releases 中生成最新安装包。

## 功能概览

- **媒体类型**：图片、视频文件、视频链接、m3u8 直播源（含频道列表）、文字跑马灯、天气时钟、网页素材、数据源
- **编排能力**：多节目、单屏 / 多窗口分屏、9 种固定模板、自由摆放防重叠、比例精确输入、窗口边框、节目背景、逐条媒体时长/切换效果/填充/比例/静音
- **数字标牌增强**：定时排期、分组批量推送、播放日志、远程截图、紧急插播、远程控制、离线缓存、同步联动、开放 API / Webhook
- **多用户隔离**：每个账号除权限由管理员设置外数据完全独立；平台管理员只审核账号、分配账号类型与系统设置；按账号类型限制可用素材类型、设备/素材数量与功能菜单
- **大屏交互**：右上角设备码与在线状态胶囊、5 秒自动隐藏、SSE 实时下发 + 轮询兜底、心跳与 ACK 回执、离线兜底

## 数据位置

后台运行时数据保存在 `app/data/`、`app/uploads/`，已在 `.gitignore` 中排除，不会随源码提交。删除 `app/data/store.json` 可恢复初始演示数据。

详细使用说明见 [`app/README.md`](app/README.md) 与 [`mediawall-android/README.md`](mediawall-android/README.md)。
