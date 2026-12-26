import type { ScenePresetId } from '@lumia/core-engine';

export function buildStudioShellHtml(scenePreset: ScenePresetId): string {
  return `
      <div class="studio-shell" id="studio-shell">
        <button class="btn primary pet-exit-pill" id="btn-pet-exit">退出桌宠 / 恢复工作室</button>
        <header class="topbar">
          <div class="brand">
            <div class="brand-mark">澄</div>
            <div>
              <div class="brand-title">岚澄 · Lancheng Live2D Studio</div>
              <div class="brand-sub">零 SDK · 双后端渲染 · AI 一键拆层 · 抓拽物理 · 标准 PSD 导出</div>
            </div>
          </div>
          <div class="topbar-actions">
            <span class="badge ok" id="backend-badge">初始化渲染器...</span>
            <button class="btn" id="btn-bgm-quick" title="原创无版权可商用日系轻音乐（点击开启/关闭）">♪ 音乐：关</button>
            <button class="btn warm" id="btn-risk-modal">风控与协议</button>
            <button class="btn" id="btn-pet-mode">桌面宠物窗</button>
            <button class="btn" id="btn-reset-all">初期设定</button>
            <button class="btn primary" id="btn-save-png">保存透明 PNG</button>
          </div>
        </header>

        <div class="main-layout">
          <main class="viewport scene-${scenePreset}" id="viewport">
            <canvas id="stage-canvas" aria-label="Live2D 数字人实时舞台"></canvas>
            <div class="compare-overlay" id="compare-overlay">
              <img id="compare-img" src="./samples/lumia-concept.webp" alt="1:1 原画对照参考" />
            </div>
            <div class="compare-divider" id="compare-divider" style="display:none;left:50%"></div>
            <canvas id="skeleton-canvas"></canvas>

            <div class="viewport-top-left">
              <div class="segmented">
                <button class="btn active" id="mode-view">视角 / 凝视</button>
                <button class="btn" id="mode-grab">抓拽固定图钉</button>
              </div>
              <button class="btn" id="btn-spin-once" title="触发 2.5D 无纸片感旋身舞步：饱满斜侧扭转、双臂平衡展开、长发与裙摆离心螺旋甩动（绝不压扁成纸片）">旋身摆裙</button>
              <button class="btn" id="btn-pause-physics">暂停物理</button>
            </div>

            <div class="viewport-top-right">
              <button class="btn active" id="btn-cursor-follow">鼠标跟随</button>
              <button class="btn" id="btn-white-clay">白模素体</button>
              <button class="btn" id="btn-wireframe">网格</button>
              <button class="btn" id="btn-skeleton">骨骼物理线</button>
              <button class="btn" id="btn-compare">原画对照</button>
            </div>

            <div class="compare-bar" id="compare-bar">
              <span>原画 ↔ 实时</span>
              <input type="range" id="sl-compare" min="0" max="100" value="50" style="width:96px" />
              <span id="val-compare">50%</span>
            </div>

            <div class="speech-bubble" id="speech-bubble">
              <div class="speech-bubble-name" id="speech-bubble-name">岚澄（100% 原创数字人）</div>
              <div id="bubble-text"></div>
            </div>

            <div class="telemetry-hud" id="telemetry-hud">-- fps</div>

            <div class="viewport-bottom-bar">
              <div class="camera-bar">
                <button class="btn btn-sm active" data-cam="front">正面</button>
                <button class="btn btn-sm" data-cam="threeq">斜角</button>
                <button class="btn btn-sm" data-cam="left">左转头</button>
                <button class="btn btn-sm" data-cam="right">右转头</button>
                <button class="btn btn-sm" data-cam="low">仰视</button>
                <button class="btn btn-sm" data-cam="high">俯瞰</button>
              </div>
              <div class="hint-line" id="hint-line">移动鼠标引导视线 · 拖拽调整头部与视角 · 滚轮缩放</div>
            </div>

            <div class="webcam-box privacy" id="webcam-box">
              <video id="webcam-video" autoplay muted playsinline></video>
              <div class="webcam-privacy-tag" id="webcam-privacy-tag">隐私保护中<br/>仅本地提取特征</div>
            </div>
          </main>

          <aside class="sidebar">
            <nav class="tabs">
              <button class="tab-btn active" data-tab="stage">舞台与对话</button>
              <button class="tab-btn" data-tab="generator">AI 一键生成</button>
              <button class="tab-btn" data-tab="physics">物理与抓拽</button>
              <button class="tab-btn" data-tab="export">拆层与导出</button>
            </nav>
            <div class="panel-scroll" id="sidebar-body"></div>
          </aside>
        </div>

        <div class="modal-backdrop" id="risk-modal">
          <div class="modal-card">
            <div class="card-title">
              <span>风控合规、开源协议与专业软件衔接说明</span>
              <button class="btn btn-sm" id="btn-close-modal">关闭</button>
            </div>
            <div class="risk-box">
              <strong>1. 版权风险控制（一号原则）</strong><br/>
              • 内置示范数字人「岚澄」为 100% 原创设计，不含任何第三方版权动漫/游戏 IP。<br/>
              • 您上传的立绘仅在<strong>当前浏览器本地会话</strong>处理，不保存至服务器、不设公开广场。<br/>
              • 使用 BYOK 云端接口时，API Key 仅留在内存，不作任何服务端持久化。
            </div>
            <div class="card">
              <div class="card-title">2. 洁净室代码协议与零 SDK 声明</div>
              <div style="font-size:12px;line-height:1.6;color:var(--text-muted)">
                • 本项目所有渲染（WebGPU / WebGL2）、4×4 贝塞尔 FFD、Stencil 裁剪、One-Euro 滤波与二进制 PSD 编码器均为洁净室 MIT 实现，不含 AGPL 代码，也不包含/分发任何专有 Live2D Cubism SDK 或 <code>.moc3</code> 编译器。
              </div>
            </div>
            <div class="card">
              <div class="card-title">3. 如何导出给 Live2D Cubism / VTube Studio？</div>
              <div style="font-size:12px;line-height:1.6;color:var(--text-muted)">
                • 点击「拆层与导出 → 导出标准分层 PSD」，即可下载带规范命名的多分组 <code>.psd</code> 文件。<br/>
                • 拖入 Live2D Cubism Editor 精修绑定后，由官方编辑器导出合规 <code>.moc3</code> 放入 VTube Studio。<br/>
                • 若需免 Cubism 快速直播，直接点击顶部「桌面宠物窗」配合 OBS 透明窗口采集即可。
              </div>
            </div>
          </div>
        </div>
      </div>
  `;
}
