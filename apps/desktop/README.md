# Lancheng Live2D Studio — 桌面端 & 透明桌宠外壳 (Tauri v2)

本目录直接复用 `apps/web/dist` 的同一套前端界面与渲染核心，并额外提供原生桌面端独享能力：
- **透明无边框窗口 (`transparent: true`, `decorations: false`)**：配合前端「桌面宠物窗」模式实现悬浮桌宠与 OBS 透明背景直播直采；
- **窗口置顶与鼠标点击穿透** (`set_always_on_top`, `set_ignore_cursor_events`)；
- **本地全离线隐私运行**：所有立绘、摄像头面捕、PSD 导出均留在本机磁盘，零云端上传。

## 快速构建桌面端（需安装 Rust & Tauri CLI）
```bash
# 1. 在仓库根目录构建共享 Web 前端产物
npm run build

# 2. 进入桌面端目录启动或打包原生安装包 (.dmg / .exe / .AppImage)
cd apps/desktop
cargo tauri dev
cargo tauri build
```
