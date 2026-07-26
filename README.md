# XStar Desktop

面向 Windows 与 macOS 的 Electron 桌面客户端。应用在独立、受控的 Chromium 会话中加载学习平台，允许用户完成正常登录并保存本地访问偏好。

## 安全范围

- 保持 `contextIsolation`、沙箱与 Web 安全策略开启。
- 禁用渲染进程 Node.js 访问，学习平台窗口仅通过最小化 preload 获取内置脚本依赖。
- 学习平台地址和油猴脚本均固定在应用资源中。

## 本地运行

```bash
npm install
npm start
```

## 打包

```bash
npm run dist:win
npm run dist:mac
```

构建产物写入 `release/`。macOS 需要在 macOS 构建机上产出、签名并公证；Windows 安装包建议在 Windows CI 中完成签名，以减少系统拦截。

## 项目结构

- `electron/main.ts`：窗口、内置脚本、OAuth、IPC 与应用生命周期。
- `electron/learning-preload.ts`：学习平台窗口的受限脚本依赖桥接。
- `electron/oauth-config.ts`：固定平台地址和 OAuth 配置。
- `assets/userscripts/`：内置油猴脚本资源。
