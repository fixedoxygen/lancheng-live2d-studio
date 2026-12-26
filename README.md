# 岚澄 · Lancheng Live2D Studio

<p align="center">
  <strong>简体中文</strong> | <a href="README.en.md">English</a>
</p>

**风控合规优先的 AI 一键转 Live2D 生成工坊 & 原创数字人舞台（零 SDK · WebGPU/WebGL2 双后端 · See-through 语义精拆 · 物理抓拽 · 标准分层 PSD 导出）**

本项目采用「**一套核心引擎、双端共用（Web 在线试玩 + Tauri 桌面端）、双出口分发（内置数字人 + Cubism/VTube/Inochi2D 开放格式入口）**」架构设计，同时在开源协议与版权合规上执行严格的双协议隔离。

<p align="center">
  <img src="docs/screenshots/demo-preview.gif" alt="岚澄与绯岚双角色实时动态与 Z 轴爆炸预览" width="760" />
</p>

> 高清电影感宣传片（`1920×1080 · 2.39:1 · 30fps · 40s`，无配音纯角色细节展示，含原创双主题管弦与钢片琴配乐，约 7.3 MB）：[前往 `v0.1.0` Release 观看 / 下载高清宣传片 (`lancheng-studio-demo.mp4`)](https://github.com/fixedoxygen/lancheng-live2d-studio/releases/download/v0.1.0/lancheng-studio-demo.mp4)｜[GitHub Pages 在线试玩](https://fixedoxygen.github.io/lancheng-live2d-studio/)

| 岚澄 · 原画精修拆层（WebGPU 120fps） | 岚澄 · 抓拽固定图钉（腰部与双袖修复版） | 绯岚 · See-through 22 层语义精拆 | Z 轴爆炸拆层与双出口导出 |
| :---: | :---: | :---: | :---: |
| ![岚澄舞台实机截图](docs/screenshots/lancheng-stage.png) | ![岚澄抓拽图钉实机截图](docs/screenshots/lancheng-grab-pin.png) | ![绯岚 See-through 实机截图](docs/screenshots/feilan-seethrough.png) | ![绯岚 Z 轴爆炸视图与导出面板](docs/screenshots/feilan-z-explode.png) |

---

## 核心特性

1. **版权风控与洁净室架构（第一原则）**
   - **代码全自研 MIT 协议**：不包含、不分发任何专有 Live2D Cubism SDK 或 `.moc3` 编译器，也不引入传染性 Copyleft 代码。
   - **双协议资产隔离**：内置原创角色 **「岚澄 · Lancheng」**（原画精修拆层，无损 WebP 底板）与 **「绯岚 · Feilan」**（离线 See-through 22 层语义精拆演示包，约 1 MB），详见 [ASSET_LICENSE.md](ASSET_LICENSE.md)。
   - **零服务器存储与强准入网关**：纯浏览器上传图片仅在当前会话本地处理；生成前须勾选版权 / 个人学习声明，详见 [docs/RISK_CONTROL.md](docs/RISK_CONTROL.md)。

2. **WebGPU + WebGL2 自动降级双后端引擎 (`packages/core-engine`)**
   - **4×4 三次贝塞尔曲面 FFD**、**硬件 Stencil 模板缓冲果冻眼裁剪**、**3D 颅骨投影转头**、**Perlin C² 呼吸微动** 与 **正雅可比防折叠保护**（防止极端姿势出现翻转四边形）；
   - **4 种 PBR 重打光**（原画 / 暮光 / 烛火 / 月夜提灯）与 **7 种风格化着色器**（清透 / 赛璐璐 / 丙烯 / 岩彩金箔 / 网点漫画 / 全息镭射 / 水彩）；
   - **5 套程序化 Blend Shapes 表情叠加**：星星眼、爱心眼、害羞红晕、尴尬汗滴、黑化阴影，支持转头时自动调整绘制层级。

3. **创作者物理抓拽实验室与风场摆裙**
   - **抓拽与固定图钉（Grab & Pin）**：直接拖拽头发、呆毛或裙摆并留下可调深度的固定图钉；
   - **迎风贴腿与旋身摆裙**：风场下裙腰锁稳、迎风侧微贴大腿防穿模、背风侧自然鼓胀，并联动身体微倾、头部偏转与手臂随动；
   - **语义化材质预设 + 白模素体（White Clay）+ 平行投影 + 骨骼物理线 + 1:1 原画对照**。

4. **AI 一键单图生成 & See-through 离线精拆 (`packages/ai-pipeline` & `local-worker`)**
   - **任意立绘默认整图无损 2.5D 模式**：零破洞保留原画全部细节，支持静态人像关键点自动检测（内置本地 MediaPipe 模型，零 CDN 依赖）与手动拖拽校准；
   - **发丝级剥离与 14 项 QA 门禁**：内置形态学细丝剥离（`stripThinHairFilaments`）与裙摆边界追踪，防止提拉后发时在腰部、袖口或裙边残留暗线与杂色条；
   - **三类拆层后端**：
     1. 浏览器零显卡本地管线（默认零门槛，开机即玩）；
     2. 本地 Python GPU 服务（`local-worker/`，端口 `:8787`）：集成 **`shitagaki-lab/see-through`** 离线精拆适配器（`packages/ai-pipeline/src/seeThroughAdapter.ts`），支持 Apple Silicon MPS (`bfloat16`) 与 CUDA；
     3. BYOK Gemini 多模态与图像编辑分层入口。

5. **内置数字人舞台 & 专业软件双出口 (`packages/psd-exporter`)**
   - **出口 A（直接互动与直播）**：
     - 本地离线 **Kokoro v1.1-zh**（Apache-2.0，端口 `:8788`）元气女声 TTS + `misaki` 音素/WAV 能量对齐的 **AIUEO + 闭唇音** 口型同步（未启动时自动回退系统 / 浏览器语音）；
     - 本地内置 **MediaPipe ARKit 52** 面捕（`apps/web/public/mediapipe/`，31 MB 离线零 CDN）+ **One-Euro 自适应滤波** + 隐私遮罩；
     - **透明背景 PNG 导出**、**VP9/VP8 透明 WebM 录制**（直拖 OBS 使用）、内置可开关轻柔 BGM 与 **桌面宠物透明模式**。
   - **出口 B（专业工作流）**：
     - 纯 TypeScript 二进制 `.psd` 编码器（PackBits RLE + Unicode 图层名 + 混合模式 + 分组），一键导出 **标准分层 PSD** 无缝进入 **Live2D Cubism Editor → VTube Studio**（详见 [docs/CUBISM_VTUBE_WORKFLOW.md](docs/CUBISM_VTUBE_WORKFLOW.md)）；
     - 同时支持导出 **Cubism `physics3.json`**、参考 **`model3.json`**、**Inochi2D `.inx.json`**、轻量包 **`.l2d.json`**，以及手动开启的 **VTube Studio WebSocket 实时桥接**（默认 `ws://localhost:8001`）。

6. **AI Agent MCP 入口 (`tools/mcp-server.mjs`)**
   - 提供零依赖 stdio JSON-RPC MCP 服务，方便外部 Agent 查询本机服务状态、底板资产与导出规范。

---

## GitHub Pages 纯浏览器 vs 本地算力服务能力对照

| 功能模块 | GitHub Pages 纯浏览器体验 | 配合本地 `:8788` / `:8787` 服务 |
| :--- | :--- | :--- |
| 「岚澄」原画精修拆层（WebGPU/WebGL2） | 完整可用 | 完整可用 |
| 「绯岚」See-through 22 层精拆演示包 | 完整可用（内置 1 MB 演示包） | 完整可用 |
| 抓拽固定图钉 / 风场摆裙 / 着色器 / 表情 | 完整可用 | 完整可用 |
| 上传任意立绘（整图无损 2.5D + 关键点校准） | 完整可用（零上传） | 完整可用 |
| 上传任意立绘执行 **See-through 全新 22 层精拆** | 不可用（需本机 Python/GPU） | 可用（`local-worker/` `:8787`） |
| MediaPipe ARKit 52 摄像头面捕 & 麦克风口型 | 完整可用（内置 31 MB 离线 WASM） | 完整可用 |
| **Kokoro v1.1-zh** 可商用中文女声 + 音素唇形 | 回退浏览器 Web Speech 语音 | 可用（`kokoro_tts.py` `:8788`） |
| 分层 PSD / `physics3` / `model3` / `.inx` / PNG / WebM | 完整可用 | 完整可用 |
| VTube Studio WebSocket 实时桥接 | 手动连本机 `ws://localhost:8001` | 手动连本机 `ws://localhost:8001` |

> 说明：仓库 `apps/web/public/mediapipe/`（约 31 MB）用于保障 GitHub Pages 与离线环境下 ARKit 52 面捕零外部 CDN 依赖；`apps/web/public/samples/lumia-*` 已转为无损 exact WebP（像素误差 `maxDiff=0`，较 PNG 体积缩减约 5.4 MB）。

---

## 项目结构

```text
apps/
  web/              Web Studio 前端（Vite + TypeScript + WebGPU/WebGL2 UI）
  desktop/          Tauri v2 桌面端与透明悬浮桌宠外壳
packages/
  core-engine/      零 SDK 渲染内核、FFD、Stencil 裁剪、物理、运动学、Blend Shapes
  ai-pipeline/      感知图、关键点检测、语义拆层、图像算子、See-through 适配器、14 项 QA
  psd-exporter/     纯 TypeScript 8BPS 二进制分层 PSD 编码器
local-worker/       本地 Python 算力服务（:8787 拆层 / See-through MPS 隔离）& Kokoro TTS（:8788）
tools/              零依赖 stdio MCP 服务入口（mcp-server.mjs）
docs/               风控说明、Cubism/VTube 工作流与展示截图
```

---

## 快速启动

```bash
npm install
npm test        # 运行 core-engine / ai-pipeline / psd-exporter 全部 19 项单元测试
npm run dev     # 启动 Web Studio 本地开发服务器
npm run build   # TypeScript 类型检查 + 生成静态构建产物 apps/web/dist
```

可选本地 Python 服务（Kokoro 中文女声 & See-through 离线精拆）安装与卸载说明见 [local-worker/README.md](local-worker/README.md)。  
桌面端原生包装指南见 [apps/desktop/README.md](apps/desktop/README.md)。

---

## 致谢与灵感参考

- [`pengx17/live2d-forge`](https://github.com/pengx17/live2d-forge)：Z 轴爆炸视图与分组独奏 UX 灵感参考
- [`Misakago/langcore-live2d-studio`](https://github.com/Misakago/langcore-live2d-studio)：舞台交互与多模态管线参考
- [`youngstudent2/img2live2d-skill`](https://github.com/youngstudent2/img2live2d-skill)：三底色杂边校验与分层质量门禁参考
- [`shitagaki-lab/see-through`](https://github.com/shitagaki-lab/see-through)：本地可选离线 22 层语义精拆后端（权重与依赖严格隔离在 `.gitignore` 目录，不随本仓库分发）
- `Kokoro-82M / v1.1-zh`（Apache-2.0）：本地可选离线中文语音合成后端
- `aki-maron.site/skirt`：直观的物理抓拽与图钉调试体验参考

## 许可证

- **源代码**：[MIT License](LICENSE)
- **内置原创角色素材（岚澄 · Lancheng、绯岚 · Feilan）**：独立授权条款见 [ASSET_LICENSE.md](ASSET_LICENSE.md)
