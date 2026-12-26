import { EXPRESSION_META, type AvatarBundle, type AvatarLayerSpec, type AvatarParams, type BackendPreference, type GrabPin, type MaterialPhysicsSettings } from '@lumia/core-engine';
import type { DecompositionBackend, PipelineResult, PortraitLandmarks, RigMode } from '@lumia/ai-pipeline';
import { BGM_TRACKS, type KawaiiBgmPlayer } from './bgmPlayer.ts';
import {
  ART_STYLE_LABELS,
  MATERIAL_LABELS,
  RELIGHT_LABELS,
  SCENE_LABELS,
  SOLO_LABELS,
  type PerceptionView,
} from './studioTypes.ts';

export interface StagePanelContext {
  activeBundle: AvatarBundle;
  aiGeneratedBundle: AvatarBundle | null;
  seeThroughDemoBundle: AvatarBundle | null;
  seeThroughDemoLoading: boolean;
  builtInBundle: AvatarBundle;
  params: AvatarParams;
  ttsKokoroOnline: boolean;
  ttsEngineLabel: string;
  ttsVoice: string;
  ttsSpeed: number;
  speechStatusText: string;
  tracker: { trackingEngineLabel: string; cameraActive: boolean; micActive: boolean; privacyMask: boolean };
  manualEyesClosed: boolean;
  bgm: KawaiiBgmPlayer;
  renderer: { backend: string };
  backendPref: BackendPreference;
}

export function buildStagePanelHtml(c: StagePanelContext): string {
  return `
      <div class="card">
        <div class="card-title">
          <span>当前角色切换</span>
          <span class="badge ok">${c.activeBundle.layers.length} 层</span>
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.aiGeneratedBundle && c.activeBundle.id === c.aiGeneratedBundle.id ? 'active' : ''}" id="sel-aigen" ${c.aiGeneratedBundle ? '' : 'disabled style="opacity:0.45"'}>
            ${c.aiGeneratedBundle ? c.aiGeneratedBundle.name : '岚澄 · 原画拆层加载中...'}
          </button>
          <button class="btn btn-sm ${c.seeThroughDemoBundle && c.activeBundle.id === c.seeThroughDemoBundle.id ? 'active' : ''}" id="sel-seethrough-demo">
            ${c.seeThroughDemoLoading ? '加载 See-through 中...' : '绯岚 · See-through 精拆'}
          </button>
          <button class="btn btn-sm ${c.activeBundle.id === c.builtInBundle.id ? 'active' : ''}" id="sel-builtin">程序化 34 层规范参考体</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>Blend Shapes 快捷表情叠加</span>
          <span class="badge ok">通用</span>
        </div>
        <div class="chip-grid">
          ${EXPRESSION_META.map((ex) => {
            const active = (c.params.expressions?.[ex.key] ?? 0) > 0.5;
            return `<button class="btn btn-sm ${active ? 'active' : ''}" data-expr="${ex.key}">${ex.emoji} ${ex.label}</button>`;
          }).join('')}
          <button class="btn btn-sm" id="btn-expr-clear">清除表情</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>内置数字人互动与语音（AIUEO 唇形同步）</span>
          <span class="badge ${c.ttsKokoroOnline ? 'ok' : ''}" id="tts-engine-badge">${c.ttsEngineLabel}</span>
        </div>
        <div class="chat-row">
          <input type="text" id="chat-input" placeholder="和岚澄对话（如：介绍一下自己 / 如何导出PSD）" />
          <button class="btn btn-sm primary" id="btn-chat-send">发送</button>
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm" id="btn-speak-intro">语音自我介绍</button>
          <button class="btn btn-sm" data-ask="怎么导出给 Cubism / VTube">导出问询</button>
          <button class="btn btn-sm" data-ask="说说抓拽和白模功能">物理功能</button>
          <button class="btn btn-sm" data-ask="怎么保证版权风控">版权风控</button>
        </div>
        <div class="field-row">
          <div class="field-head"><span>中文女声音色（Kokoro Apache-2.0）</span></div>
          <select id="sel-tts-voice">
            <option value="zf_017" ${c.ttsVoice === 'zf_017' ? 'selected' : ''}>元气少女 · zf_017 (304Hz 明亮推荐)</option>
            <option value="zf_001" ${c.ttsVoice === 'zf_001' ? 'selected' : ''}>清甜女生 · zf_001 (258Hz 自然清晰)</option>
            <option value="zf_018" ${c.ttsVoice === 'zf_018' ? 'selected' : ''}>软萌轻声 · zf_018 (251Hz 柔和)</option>
            <option value="zf_021" ${c.ttsVoice === 'zf_021' ? 'selected' : ''}>温润少女 · zf_021 (245Hz 亲切)</option>
            <option value="zf_004" ${c.ttsVoice === 'zf_004' ? 'selected' : ''}>知性柔和 · zf_004 (222Hz 舒缓)</option>
            <option value="zf_002" ${c.ttsVoice === 'zf_002' ? 'selected' : ''}>沉稳女声 · zf_002 (214Hz 御姐)</option>
          </select>
        </div>
        <div class="field-row">
          <div class="field-head"><span>语速</span><span id="val-tts-speed">${c.ttsSpeed.toFixed(2)}×</span></div>
          <input type="range" id="sl-tts-speed" min="0.85" max="1.25" step="0.02" value="${c.ttsSpeed}" />
        </div>
        <div class="speech-status-line" id="speech-status-line">${c.speechStatusText}</div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>本地隐私面捕与麦克风（One-Euro 自适应滤波）</span>
          <span class="badge ${c.tracker.trackingEngineLabel.includes('ARKit') ? 'ok' : ''}" id="tracker-engine-badge">${c.tracker.trackingEngineLabel}</span>
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.tracker.cameraActive ? 'active' : ''}" id="btn-cam">${c.tracker.cameraActive ? '关闭摄像头面捕' : '开启本地面捕'}</button>
          <button class="btn btn-sm ${c.tracker.micActive ? 'active' : ''}" id="btn-mic">${c.tracker.micActive ? '关闭麦克风口型' : '开启麦克风唇形'}</button>
          <button class="btn btn-sm ${c.tracker.privacyMask ? 'active' : ''}" id="btn-privacy">隐私遮罩：${c.tracker.privacyMask ? '开' : '关'}</button>
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.manualEyesClosed ? 'active' : ''}" id="btn-toggle-blink">${c.manualEyesClosed ? '睁眼恢复' : '测试笑眼闭合'}</button>
          <button class="btn btn-sm" id="btn-test-vowel">测试 AIUEO 张嘴</button>
        </div>
        <div class="field-row">
          <div class="field-head"><span>口型张合测试</span><span id="val-mouth">${c.params.mouthOpen.toFixed(2)}</span></div>
          <input type="range" id="sl-mouth" min="0" max="1" step="0.02" value="${c.params.mouthOpen}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>嘴角情绪 (O/U ↔ A/微笑)</span><span id="val-form">${c.params.mouthForm.toFixed(2)}</span></div>
          <input type="range" id="sl-form" min="-1" max="1" step="0.05" value="${c.params.mouthForm}" />
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>背景音乐（100% 原创无版权可商用）</span>
          <span class="badge ${c.bgm.isPlaying ? 'ok' : ''}" id="bgm-status-badge">${c.bgm.lastStatus}</span>
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.bgm.isPlaying ? 'active' : ''}" id="btn-bgm-toggle">${c.bgm.isPlaying ? '♪ 关闭音乐' : '♪ 开启音乐'}</button>
          ${BGM_TRACKS.map(
            (t) =>
              `<button class="btn btn-sm ${c.bgm.currentTrack === t.id ? 'active' : ''}" data-bgm="${t.id}" title="${t.description}">${t.label}</button>`
          ).join('')}
          <label class="btn btn-sm" style="cursor:pointer" title="可导入从 DOVA-SYNDROME / PeriTune / 甘茶の音楽工房 下载的授权 MP3/OGG/WAV">
            导入本地音频
            <input type="file" id="bgm-file-upload" accept="audio/*" hidden />
          </label>
        </div>
        <div class="field-row">
          <div class="field-head"><span>背景音量${c.bgm.localName && c.bgm.currentTrack === 'local_file' ? `（${c.bgm.localName}）` : ''}</span><span id="val-bgm-vol">${Math.round(c.bgm.currentVolume * 100)}%</span></div>
          <input type="range" id="sl-bgm-vol" min="0" max="1" step="0.02" value="${c.bgm.currentVolume}" />
        </div>
      </div>

      <div class="card">
        <div class="card-title">舞台氛围 · PBR 重打光 · 7 种风格化着色器</div>
        <div class="field-head"><span>环境场景</span></div>
        <div class="chip-grid" id="scene-chips">
          ${SCENE_LABELS.map(
            (s) =>
              `<button class="btn btn-sm ${c.params.scenePreset === s.id ? 'active' : ''}" data-scene="${s.id}">${s.label}</button>`
          ).join('')}
        </div>
        <div class="field-head"><span>PBR 重打光预设</span></div>
        <div class="chip-grid" id="relight-chips">
          ${RELIGHT_LABELS.map(
            (r) =>
              `<button class="btn btn-sm ${c.params.relightPreset === r.id ? 'active' : ''}" data-relight="${r.id}">${r.label}</button>`
          ).join('')}
        </div>
        <div class="field-head"><span>风格化 Shader</span></div>
        <div class="chip-grid" id="style-chips">
          ${ART_STYLE_LABELS.map(
            (a) =>
              `<button class="btn btn-sm ${c.params.artStyle === a.id ? 'active' : ''}" data-style="${a.id}">${a.label}</button>`
          ).join('')}
        </div>
        <div class="field-row">
          <div class="field-head"><span>主光方位角</span><span id="val-laz">${c.params.lightAzimuthDeg}°</span></div>
          <input type="range" id="sl-laz" min="-180" max="180" step="5" value="${c.params.lightAzimuthDeg}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>渲染后端偏好</span><span>${c.renderer.backend.toUpperCase()}</span></div>
          <select id="sel-backend">
            <option value="auto" ${c.backendPref === 'auto' ? 'selected' : ''}>自动优先 WebGPU (失败无缝降级 WebGL2)</option>
            <option value="webgpu" ${c.backendPref === 'webgpu' ? 'selected' : ''}>尝试 WebGPU</option>
            <option value="webgl2" ${c.backendPref === 'webgl2' ? 'selected' : ''}>强制 WebGL2 通用兼容模式</option>
          </select>
        </div>
      </div>
  `;
}

export interface GeneratorPanelContext {
  rightsConfirmed: boolean;
  intendedUse: 'personal' | 'original' | 'licensed';
  aiBackend: DecompositionBackend;
  localWorkerUrl: string;
  preferSeeThrough: boolean;
  localWorkerStatus: string;
  byokApiKey: string;
  enableByokImageEdit: boolean;
  uploadRigMode: RigMode;
  generatorStatus: string;
  perceptionView: PerceptionView;
  landmarkSourceLabel: string;
  activeBundle: AvatarBundle;
  seeThroughDemoMeta: { name: string; previewUrl: string } | null;
}

export function buildGeneratorPanelHtml(
  c: GeneratorPanelContext,
  res: PipelineResult | null,
  lm: PortraitLandmarks | undefined
): string {
  return `
      <div class="card">
        <div class="card-title">
          <span>Step 1 · 版权风控准入网关</span>
          <span class="badge ${c.rightsConfirmed ? 'ok' : 'warn'}">${c.rightsConfirmed ? '已确认合规' : '待确认'}</span>
        </div>
        <div class="risk-box">
          仅在本地浏览器会话处理图片，不上传公共服务器、不设公开分享广场。知名版权 IP 在云端商业接口可能会被过滤拦截。
        </div>
        <label class="check-row">
          <input type="checkbox" id="chk-rights" ${c.rightsConfirmed ? 'checked' : ''} />
          <span>我确认对输入立绘拥有合法使用权（原创/已授权），或仅用于本地个人学习研究，不作未授权商业分发。</span>
        </label>
        <div class="field-row">
          <div class="field-head"><span>声明用途</span></div>
          <select id="sel-use">
            <option value="original" ${c.intendedUse === 'original' ? 'selected' : ''}>原创角色 / OC 立绘</option>
            <option value="licensed" ${c.intendedUse === 'licensed' ? 'selected' : ''}>已获授权商用或二创作品</option>
            <option value="personal" ${c.intendedUse === 'personal' ? 'selected' : ''}>仅本地个人学习研究</option>
          </select>
        </div>
      </div>

      <div class="card">
        <div class="card-title">Step 2 · 选择拆层后端与输入原画</div>
        <div class="field-row">
          <div class="field-head"><span>拆层驱动引擎</span></div>
          <select id="sel-ai-backend">
            <option value="local-zero-gpu" ${c.aiBackend === 'local-zero-gpu' ? 'selected' : ''}>浏览器零显卡本地引擎 (免费/即时)</option>
            <option value="local-gpu-worker" ${c.aiBackend === 'local-gpu-worker' ? 'selected' : ''}>本地 Python GPU 服务 (See-through 精拆 / OpenCV)</option>
            <option value="byok-gemini-nb3" ${c.aiBackend === 'byok-gemini-nb3' ? 'selected' : ''}>BYOK Gemini NB3 云端多模态 + 图像编辑</option>
          </select>
        </div>
        ${
          c.aiBackend === 'local-gpu-worker'
            ? `<div class="field-row">
                 <div class="field-head"><span>本地 GPU 服务地址</span></div>
                 <div class="chat-row">
                   <input type="text" id="inp-worker-url" value="${c.localWorkerUrl}" />
                   <button class="btn btn-sm" id="btn-probe-worker">检测连通性</button>
                 </div>
                 <label class="check-row" style="margin-top:6px">
                   <input type="checkbox" id="chk-prefer-seethrough" ${c.preferSeeThrough ? 'checked' : ''} />
                   <span>使用 See-through 精拆（本地离线 21+ 语义层 · Apple Silicon 单张约 2–3 分钟）</span>
                 </label>
                 <div style="font-size:11px;color:var(--text-muted)">${c.localWorkerStatus}</div>
               </div>`
            : ''
        }
        ${
          c.aiBackend === 'byok-gemini-nb3'
            ? `<div class="field-row">
                 <div class="field-head"><span>Gemini API Key (仅存内存)</span></div>
                 <input type="password" id="inp-byok" value="${c.byokApiKey}" placeholder="AIza... (绝不上传至本项目服务器)" />
               </div>
               <label class="check-row">
                 <input type="checkbox" id="chk-byok-edit" ${c.enableByokImageEdit ? 'checked' : ''} />
                 <span>启用云端 Image Edit 真实合成闭眼差分与去五官补全底脸</span>
               </label>`
            : ''
        }
        <div class="field-row">
          <div class="field-head"><span>上传立绘驱动模式</span></div>
          <select id="sel-rig-mode">
            <option value="whole-portrait" ${c.uploadRigMode === 'whole-portrait' ? 'selected' : ''}>整图智能 2.5D（推荐 · 零破洞，任意复杂立绘可用）</option>
            <option value="layered-auto" ${c.uploadRigMode === 'layered-auto' ? 'selected' : ''}>实验性自动拆层（仅限浅底 A-pose 萌系立绘）</option>
          </select>
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm primary" id="btn-run-sample" ${c.rightsConfirmed ? '' : 'disabled style="opacity:0.45"'}>
            一键体验：岚澄原画概念图
          </button>
          <button class="btn btn-sm" id="btn-load-st-demo">
            体验实测：绯岚（See-through 精拆）
          </button>
          <label class="btn btn-sm" style="cursor:pointer;${c.rightsConfirmed ? '' : 'opacity:0.45;pointer-events:none'}">
            上传本地立绘
            <input type="file" id="file-upload" accept="image/png,image/jpeg,image/webp" hidden />
          </label>
        </div>
        <div style="font-size:11.5px;color:var(--text-muted)">${c.generatorStatus}</div>
      </div>

      ${
        c.activeBundle.id.startsWith('seethrough_') && c.seeThroughDemoMeta
          ? `
        <div class="card">
          <div class="card-title">
            <span>Step 3 · 当前实测精拆角色（${c.seeThroughDemoMeta.name}）</span>
            <span class="badge ok">${c.activeBundle.layers.length} 层</span>
          </div>
          <img src="${c.seeThroughDemoMeta.previewUrl}" alt="${c.seeThroughDemoMeta.name}" style="width:100%;border-radius:8px;display:block;max-height:280px;object-fit:contain;background:#1a2234" />
          <div style="font-size:11px;color:var(--text-muted);margin-top:6px">
            当前舞台为真实离线 See-through 精拆 22 语义层 + 5 驱动辅助层（含完整百褶裙、裸脸、双眼 Stencil 与闭眼弧线）。如需感知图校准，请上传新立绘或点击「一键体验：岚澄原画概念图」。
          </div>
        </div>`
          : res
          ? `
        <div class="card">
          <div class="card-title">
            <span>Step 3 · 多模态感知图检视（${res.bundle.name}）</span>
            <span class="badge ok">${res.audit.width}×${res.audit.height}</span>
          </div>
          <div class="chip-grid">
            ${(
              [
                ['cutout', '原画抠图'],
                ['depth', '相对深度'],
                ['normal', '表面法线'],
                ['clay', '泥塑白模'],
                ['metalness', '金属 PBR'],
              ] as Array<[PerceptionView, string]>
            )
              .map(
                ([k, label]) =>
                  `<button class="btn btn-sm ${c.perceptionView === k ? 'active' : ''}" data-pview="${k}">${label}</button>`
              )
              .join('')}
          </div>
          <canvas id="perception-canvas" class="perception-preview"></canvas>
          ${
            lm
              ? `<div style="font-size:11px;color:var(--text-muted)">识别来源：<strong>${c.landmarkSourceLabel}</strong> · 可直接在预览图上<strong>按住拖动</strong>青线（双眼）、珊瑚线（下巴）或琥珀线（腰线）校准：</div>
                 <div class="field-row">
                   <div class="field-head"><span>微调双眼高度</span><span id="val-eye-y">${Math.round(lm.eyeL[1] * 100)}%</span></div>
                   <input type="range" id="sl-eye-y" min="0.06" max="0.52" step="0.005" value="${lm.eyeL[1]}" />
                 </div>
                 <div class="field-row">
                   <div class="field-head"><span>微调下巴位置</span><span id="val-chin-y">${Math.round(lm.chinY * 100)}%</span></div>
                   <input type="range" id="sl-chin-y" min="0.12" max="0.62" step="0.005" value="${lm.chinY}" />
                 </div>
                 <div class="field-row">
                   <div class="field-head"><span>微调腰线 / 裙摆分界</span><span id="val-waist-y">${Math.round(lm.waistY * 100)}%</span></div>
                   <input type="range" id="sl-waist-y" min="0.35" max="0.85" step="0.01" value="${lm.waistY}" />
                 </div>
                 <button class="btn btn-sm" id="btn-redecompose">按校准坐标重新生成</button>`
              : ''
          }
        </div>

        <div class="card">
          <div class="card-title">
            <span>Step 4 · 14 项自动化 QA 门禁报告</span>
            <span class="badge ${res.overallScore >= 85 ? 'ok' : 'warn'}">${res.overallScore} 分</span>
          </div>
          ${
            res.vlmCritique
              ? `<div style="font-size:11.5px;color:var(--accent);background:rgba(92,214,229,0.08);padding:6px 8px;border-radius:8px;">${res.vlmCritique}</div>`
              : ''
          }
          <div class="qa-list">
            ${res.qaGates
              .map(
                (g) => `
              <div class="qa-item">
                <div><strong>${g.id}</strong> ${g.name}<div style="color:var(--text-muted)">${g.detail}</div></div>
                <span class="badge ${g.status === 'pass' ? 'ok' : 'warn'}">${g.status.toUpperCase()}</span>
              </div>`
              )
              .join('')}
          </div>
          <button class="btn primary" id="btn-send-to-stage">送入舞台实时驱动 & 物理调试</button>
        </div>`
          : ''
      }
  `;
}

export interface PhysicsPanelContext {
  physics: { keepOnRelease: boolean; showPins: boolean; material: MaterialPhysicsSettings };
  params: AvatarParams;
}

export function buildPhysicsPanelHtml(
  c: PhysicsPanelContext,
  mat: MaterialPhysicsSettings,
  pins: GrabPin[],
  activePin: GrabPin | undefined
): string {
  return `
      <div class="card">
        <div class="card-title">
          <span>抓拽与固定图钉（aki-maron 风格交互）</span>
          <span class="badge ${pins.length > 0 ? 'ok' : ''}">${pins.length} 个图钉</span>
        </div>
        <label class="check-row">
          <input type="checkbox" id="chk-keep-pin" ${c.physics.keepOnRelease ? 'checked' : ''} />
          <span>松手后保持抓拽位置（不勾则松手回弹）</span>
        </label>
        <label class="check-row">
          <input type="checkbox" id="chk-show-pins" ${c.physics.showPins ? 'checked' : ''} />
          <span>在画布显示固定图钉标记</span>
        </label>
        <div class="field-row">
          <div class="field-head"><span>选择图钉</span></div>
          <select id="sel-pin" ${pins.length === 0 ? 'disabled' : ''}>
            ${
              pins.length === 0
                ? '<option>暂无固定图钉（请切到“抓拽固定图钉”拖动头发/裙摆）</option>'
                : pins
                    .map(
                      (p) =>
                        `<option value="${p.id}" ${activePin?.id === p.id ? 'selected' : ''}>${p.label}</option>`
                    )
                    .join('')
            }
          </select>
        </div>
        <div class="field-row">
          <div class="field-head"><span>图钉前后深度偏移</span><span>${activePin ? activePin.depthOffset : 0}</span></div>
          <input type="range" id="sl-pin-depth" min="-44" max="44" step="1" value="${activePin ? activePin.depthOffset : 0}" ${activePin ? '' : 'disabled'} />
        </div>
        <div class="chip-grid">
          <button class="btn btn-sm" id="btn-del-pin" ${activePin ? '' : 'disabled'}>移除选中图钉</button>
          <button class="btn btn-sm" id="btn-clear-pins" ${pins.length ? '' : 'disabled'}>清除全部图钉</button>
          <button class="btn btn-sm" id="btn-reset-phys">复原物理形变</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">语义化布料 / 发丝材质预设</div>
        <div class="chip-grid">
          ${MATERIAL_LABELS.map(
            (m) =>
              `<button class="btn btn-sm ${mat.preset === m.id ? 'active' : ''}" data-mat="${m.id}">${m.label}</button>`
          ).join('')}
        </div>
        <div class="field-row">
          <div class="field-head"><span>硬度 (Stiffness)</span><span id="v-stiff">${mat.stiffness}</span></div>
          <input type="range" id="sl-stiff" min="0" max="100" value="${mat.stiffness}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>重量 (Mass)</span><span id="v-mass">${mat.mass}</span></div>
          <input type="range" id="sl-mass" min="0" max="100" value="${mat.mass}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>柔韧度 (Flexibility)</span><span id="v-flex">${mat.flexibility}</span></div>
          <input type="range" id="sl-flex" min="0" max="100" value="${mat.flexibility}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>摆动衰减 (Damping)</span><span id="v-damp">${mat.damping}</span></div>
          <input type="range" id="sl-damp" min="0" max="100" value="${mat.damping}" />
        </div>
      </div>

      <div class="card">
        <div class="card-title">风场与轻盈旋身摆裙</div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.params.windStrength === 0 ? 'active' : ''}" data-wind="0">无风</button>
          <button class="btn btn-sm ${c.params.windStrength === 0.35 ? 'active' : ''}" data-wind="0.35">微风</button>
          <button class="btn btn-sm ${c.params.windStrength === 0.85 ? 'active' : ''}" data-wind="0.85">强风</button>
          <button class="btn btn-sm" id="btn-spin-tab">旋身摆裙</button>
        </div>
        <div class="field-row">
          <div class="field-head"><span>风力强度</span><span id="val-wind">${Math.round(c.params.windStrength * 100)}%</span></div>
          <input type="range" id="sl-wind" min="0" max="1" step="0.05" value="${c.params.windStrength}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>风向角度</span><span id="val-wind-ang">${c.params.windAngleDeg}°</span></div>
          <input type="range" id="sl-wind-ang" min="-180" max="180" step="5" value="${c.params.windAngleDeg}" />
        </div>
        <div class="field-row">
          <div class="field-head"><span>舞台律动摆姿 (Sway)</span><span id="val-spin-rpm">${c.params.skirtSpinSpeed}</span></div>
          <input type="range" id="sl-spin-rpm" min="0" max="48" step="2" value="${c.params.skirtSpinSpeed}" />
        </div>
      </div>

      <div class="card">
        <div class="card-title">网面与光影审校模式</div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.params.whiteClayMode ? 'active' : ''}" id="btn-clay-tab">白模素体模式</button>
          <button class="btn btn-sm ${c.params.showMeshWireframe ? 'active' : ''}" id="btn-wire-tab">网格线框</button>
          <button class="btn btn-sm ${c.params.orthoMode ? 'active' : ''}" id="btn-ortho-tab">平行投影 (正交)</button>
          <button class="btn btn-sm ${c.params.showSkeleton ? 'active' : ''}" id="btn-skel-tab">骨骼物理线</button>
        </div>
      </div>
  `;
}

export interface ExportPanelContext {
  params: AvatarParams;
  soloBackdrop: 'stage' | 'light' | 'chroma';
  vtsBridge: { currentState: string };
  vtsStatusText: string;
  mediaRecorder: MediaRecorder | null;
}

export function buildExportPanelHtml(c: ExportPanelContext, layers: AvatarLayerSpec[]): string {
  return `
      <div class="card">
        <div class="card-title">图层爆炸视图与分组独奏（live2d-forge 风格）</div>
        <div class="field-row">
          <div class="field-head"><span>Z 轴展开程度</span><span id="val-explode">${Math.round(c.params.explodeAmount * 100)}%</span></div>
          <input type="range" id="sl-explode" min="0" max="1" step="0.02" value="${c.params.explodeAmount}" />
        </div>
        <div class="field-head"><span>分组独奏 (Solo)</span></div>
        <div class="chip-grid">
          ${SOLO_LABELS.map(
            (s) =>
              `<button class="btn btn-sm ${c.params.layerSolo === s.id ? 'active' : ''}" data-solo="${s.id}">${s.label}</button>`
          ).join('')}
        </div>
        <div class="field-row" style="margin-top:8px">
          <div class="field-head"><span>离屏组透明度 · 头发（无重影透视检视）</span><span id="val-gopacity-hair">${Math.round((c.params.groupOpacity?.hair ?? 1) * 100)}%</span></div>
          <input type="range" id="sl-gopacity-hair" min="0.1" max="1" step="0.05" value="${c.params.groupOpacity?.hair ?? 1}" />
        </div>
        <div class="field-head" style="margin-top:8px"><span>杂边检视底色（img2live2d 三底色校验）</span></div>
        <div class="chip-grid">
          <button class="btn btn-sm ${c.soloBackdrop === 'stage' ? 'active' : ''}" data-backdrop="stage">深蓝舞台</button>
          <button class="btn btn-sm ${c.soloBackdrop === 'light' ? 'active' : ''}" data-backdrop="light">纯白检视</button>
          <button class="btn btn-sm ${c.soloBackdrop === 'chroma' ? 'active' : ''}" data-backdrop="chroma">绿幕扣像</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">双出口分发（内置数字人 & 专业软件入口）</div>
        <button class="btn primary" id="btn-export-psd">导出标准分层 PSD (.psd) — Cubism / PS 入口</button>
        <div class="chip-grid">
          <button class="btn btn-sm" id="btn-export-physics3">Cubism Physics3</button>
          <button class="btn btn-sm" id="btn-export-model3">参考 model3.json</button>
          <button class="btn btn-sm" id="btn-export-inochi">Inochi2D .inx</button>
          <button class="btn btn-sm" id="btn-export-bundle">轻量包 .l2d.json</button>
        </div>
        <div class="chip-grid" style="margin-top:6px">
          <button class="btn btn-sm" id="btn-export-png">导出透明 PNG</button>
          <button class="btn btn-sm ${c.mediaRecorder ? 'active' : ''}" id="btn-record-webm">${c.mediaRecorder ? '停止并保存 WebM' : '录制透明 WebM 视频'}</button>
        </div>
        <div style="font-size:11px;line-height:1.5;color:var(--text-muted);margin-top:6px">
          提示：导出的 <code>.psd</code> 含标准 <code>8BPS</code> 分组、Unicode 命名、裁剪蒙版与混合模式（<code>norm/mul /lddg/scrn</code>），配合 <code>.physics3.json</code> 拖入 Live2D Cubism Editor 精修并导出合规 <code>.moc3</code>。
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>VTube Studio 实时桥接（WebSocket）</span>
          <span class="badge ${c.vtsBridge.currentState === 'connected' ? 'ok' : ''}">${c.vtsBridge.currentState === 'connected' ? '已连接' : '手动连接'}</span>
        </div>
        <button class="btn btn-sm" id="btn-vts-connect">${c.vtsBridge.currentState === 'connected' ? '断开 VTube Studio' : '连接 VTube Studio (WS)'}</button>
        <div class="speech-status-line" id="vts-status-line" style="margin-top:6px">${c.vtsStatusText}</div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>当前模型图层树（点击任意层单层独奏）</span>
          <span class="badge ok">${layers.length} 层</span>
        </div>
        ${
          c.params.singleLayerSoloId
            ? `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <span class="badge ok">单层独奏审校中</span>
                <button class="btn btn-sm" id="btn-exit-single-solo">退出单层预览</button>
              </div>`
            : ''
        }
        <div class="layer-list">
          ${layers
            .map(
              (l) => `
            <div class="layer-row ${c.params.singleLayerSoloId === l.id ? 'active' : ''}" data-single-solo="${l.id}">
              <span>${l.name}</span>
              <span class="badge">${l.psdGroup}${l.clipTo ? ' · 裁剪' : ''}</span>
            </div>`
            )
            .join('')}
        </div>
      </div>
  `;
}
