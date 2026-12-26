# Local Python Workers (算力拆层 `:8787` & 离线中文语音 `:8788`)

本目录包含两个**完全可选、纯本地回环运行**的 Python 辅助服务。所有虚拟环境、克隆源码与动辄十几 GB 的模型权重均已在根目录 `.gitignore` 中隔离，**不会随 Git 仓库提交或分发**。

- `local-worker/.venv/`：主 FastAPI 拆层服务（`:8787`）独立虚拟环境
- `local-worker/.kokoro-venv/`：Kokoro 中文语音服务（`:8788`）独立虚拟环境
- `local-worker/.see-through-venv/`：See-through 推理隔离环境
- `local-worker/vendor/see-through/`：See-through 源码（含 4 处 Apple Silicon MPS 补丁）
- `local-worker/models/see-through/`：See-through 离线模型权重（`HF_HOME`，约 13 GB）

---

## 1. 本地 GPU / See-through 拆层服务 (`127.0.0.1:8787`)

提供发丝级抠图（优先 `rembg`，回退 OpenCV）、深度/法线估计、局部遮挡修补（优先 `LaMa`，回退 `INPAINT_TELEA`），以及 **`shitagaki-lab/see-through`** 多层语义精拆子进程调度。

### 启动主服务（使用独立 `.venv`）

```bash
cd local-worker
python3 -m venv .venv   # 或 uv venv .venv --python 3.12
.venv/bin/pip install -r requirements.txt
# 启动（建议仅监听回环地址 127.0.0.1）
.venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port 8787
```

启动后，在 Studio **「AI 一键生成 → 拆层驱动引擎」** 选择 **`本地 Python GPU 服务`**，点击 **`检测连通性`**；若已就绪隔离环境，状态将显示 **`See-through 精拆`**，勾选「使用 See-through 精拆」即可对上传立绘执行真实多层分解。

---

## 2. `shitagaki-lab/see-through` 离线部署与 Apple Silicon MPS 补丁说明

`local-worker/see_through_runner.py` 会通过 `local-worker/.see-through-venv/bin/python` 以独立子进程调用 `vendor/see-through/inference/scripts/inference_psd.py`，默认设置：

- `HF_HOME = local-worker/models/see-through`
- `HF_HUB_DISABLE_XET = 1`
- `HF_HUB_OFFLINE = 1`（权重就绪后全离线推理）
- `PYTORCH_ENABLE_MPS_FALLBACK = 1`

并从顶层输出 `*.psd`（保留 `--tblr-split` 左右拆分与 `*.psd.json` 的 `depth_median` 元数据）直接导出带 `bbox` / `zOrder` / `depthMedian` 的语义图层列表，供前端 `seeThroughAdapter.ts` 自动绑定眼部模板裁剪、闭眼弧线、AIUEO 口腔与裙摆/发丝物理链。

### 已验证的 4 处 Apple Silicon MPS 补丁（`local-worker/vendor/see-through/`）

由于上游脚本默认硬编码 `cuda`，本机部署时在以下 4 个文件做了最小 MPS 兼容改动（`bfloat16` 离线实测 M5 Max 约 2m30s–2m50s 产出 22 层）：

1. `common/utils/inference_utils.py`：新增 `_resolve_infer_device_dtype()`（优先读取 `SEE_THROUGH_DEVICE` / `SEE_THROUGH_DTYPE`，否则按 `cuda → mps → cpu` 自动选择），并仅在 `infer_dev == 'cuda'` 时启用 `enable_group_offload`。
2. `common/modules/layerdiffuse/diffusers_kdiffusion_sdxl.py`：`torch.cuda.empty_cache()` 改为按可用后端调用 `cuda` 或 `mps` 的 `empty_cache()`。
3. `common/modules/marigold/marigold_depth_pipeline.py`：两处 `torch.cuda.empty_cache()` 改为按 `cuda / mps` 条件调用。
4. `common/utils/torch_utils.py`：`seed_everything()` 中 `torch.cuda.manual_seed_all(seed)` 增加 `if torch.cuda.is_available():` 保护。

### 一键完整卸载 See-through（释放约 14.2 GB）

所有 See-through 相关文件严格隔离在以下 3 个目录，不影响主程序或其他环境：

```bash
rm -rf local-worker/vendor/see-through local-worker/.see-through-venv local-worker/models/see-through
```

---

## 3. 本地离线 Kokoro-82M 中文女声服务 (`127.0.0.1:8788`, Apache-2.0)

`local-worker/kokoro_tts.py` 提供 `kokoro-v1.1-zh` 的 55 个免费可商用中文女声（默认 `zf_017` 元气少女音色），无需联网或 GPU：

```bash
local-worker/.kokoro-venv/bin/python local-worker/kokoro_tts.py
```

`apps/web/vite.config.ts` 的 `/__tts` 接口会优先调用 `:8788`；传入 `includeVisemes: true` 时同时返回基于 `misaki` 音素与真实 WAV 能量对齐的 AIUEO + 闭唇音（`M`）时间戳 JSON。若未启动 `:8788`，会自动回退到 macOS 系统语音 `Tingting` 或浏览器内置 Web Speech。

---

## 4. AI Agent MCP 服务入口

项目根目录提供零依赖 stdio JSON-RPC MCP 服务（`tools/mcp-server.mjs`）：

```bash
node tools/mcp-server.mjs
```
