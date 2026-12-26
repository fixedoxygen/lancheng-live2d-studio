import './styles.css';
import {
  DualBackendRenderer,
  EXPRESSION_META,
  LocalFaceAndVoiceTracker,
  MATERIAL_PRESETS,
  PhysicsWorld,
  buildCubismModel3Manifest,
  buildCubismPhysics3Json,
  buildInochi2DManifest,
  bundleToPsdLayers,
  clamp,
  createBuiltInLumiaBundle,
  createDefaultParams,
  type ArtStyleId,
  type AvatarBundle,
  type BackendPreference,
  type ExpressionKey,
  type LayerGroupId,
  type MaterialPresetId,
  type RelightPresetId,
  type ScenePresetId,
} from '@lumia/core-engine';
import { encodePsd } from '@lumia/psd-exporter';
import {
  buildSeeThroughBundle,
  probeLocalGpuWorker,
  runOneClickPipeline,
  type DecompositionBackend,
  type ExternalLayerOverrides,
  type PerceptionMaps,
  type PipelineResult,
  type PortraitLandmarks,
  type RigMode,
} from '@lumia/ai-pipeline';
import { canvasPxToNorm, drawSkeletonAndPinsOverlay } from './skeletonOverlay.ts';
import { LUMIA_INTRO_LINE, generatePersonaReply } from './digitalHumanPersona.ts';
import { BGM_TRACKS, KawaiiBgmPlayer, type BgmTrackId } from './bgmPlayer.ts';
import { MediaPipeArkitTracker, detectStaticPortraitLandmarks } from './mediapipeTracker.ts';
import { VTubeStudioBridge } from './vtsBridge.ts';
import { buildStudioShellHtml } from './shellTemplate.ts';
import {
  buildExportPanelHtml,
  buildGeneratorPanelHtml,
  buildPhysicsPanelHtml,
  buildStagePanelHtml,
} from './panelTemplates.ts';
import {
  decodeImageFileToRgba,
  downloadBlob,
  rgbaToImageData,
  type LoadedSourceImage,
  type PerceptionView,
  type TabId,
} from './studioTypes.ts';


class LumiaStudioApp {
  private root: HTMLElement;
  private builtInBundle: AvatarBundle = createBuiltInLumiaBundle();
  private aiGeneratedBundle: AvatarBundle | null = null;
  private seeThroughDemoBundle: AvatarBundle | null = null;
  private seeThroughDemoLoading = false;
  private seeThroughDemoMeta: { name: string; previewUrl: string } | null = null;
  private activeBundle: AvatarBundle = this.builtInBundle;

  private params = createDefaultParams();
  private physics = new PhysicsWorld();
  private tracker = new LocalFaceAndVoiceTracker();
  private renderer!: DualBackendRenderer;

  private activeTab: TabId = 'stage';
  private grabMode = false;
  private desktopPetMode = false;
  private backendPref: BackendPreference = 'auto';
  private speechBubbleText = LUMIA_INTRO_LINE;
  private soloBackdrop: 'stage' | 'light' | 'chroma' = 'stage';
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private recordingStartMs = 0;
  private recordingTimer: number | null = null;
  private mpTracker: MediaPipeArkitTracker | null = null;
  private vtsStatusText = '未连接（手动开启，默认 ws://localhost:8001）';
  private vtsBridge = new VTubeStudioBridge((_st, detail) => {
    this.vtsStatusText = detail || '未连接（手动开启，默认 ws://localhost:8001）';
    const elStatus = document.getElementById('vts-status-line');
    if (elStatus) elStatus.textContent = this.vtsStatusText;
    const btn = document.getElementById('btn-vts-connect');
    if (btn) btn.textContent = this.vtsBridge.currentState === 'connected' ? '断开 VTube Studio' : '连接 VTube Studio (WS)';
  });
  private compareMode = false;
  private compareRatio = 50;

  // Generator state
  private rightsConfirmed = false;
  private intendedUse: 'personal' | 'original' | 'licensed' = 'original';
  private aiBackend: DecompositionBackend = 'local-zero-gpu';
  private uploadRigMode: RigMode = 'whole-portrait';
  private preferSeeThrough = true;
  private bgm = new KawaiiBgmPlayer();
  private localWorkerUrl = 'http://127.0.0.1:8787';
  private localWorkerStatus = '未检测（需先在 local-worker 启动 Python 服务）';
  private byokApiKey = '';
  private enableByokImageEdit = true;
  private sourceImage: LoadedSourceImage | null = null;
  private pipelineResult: PipelineResult | null = null;
  private perceptionView: PerceptionView = 'cutout';
  private generatorStatus = '请先勾选风控授权确认，再点击加载「岚澄概念原画」或上传您的立绘。';
  private customLandmarks: PortraitLandmarks | null = null;
  private landmarkSourceLabel = '官方精修坐标';

  // Interactive pointer / blink state
  private pointerDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private cursorTarget = { eyeBallX: 0, eyeBallY: 0, headX: 0, headY: 0, headZ: 0, bodyX: 0 };
  private blinkTimer = 2.6;
  private blinkPhase = -1;
  private cursorFollowEnabled = true;
  private activeCamPreset = 'front';
  private camPoseTarget: {
    cameraAzimuthDeg: number;
    cameraElevationDeg: number;
    headX: number;
    headY: number;
    headZ: number;
    eyeBallX: number;
    eyeBallY: number;
    bodyX: number;
  } | null = null;
  private resumeCursorAfterCam = false;
  private manualEyesClosed = false;
  private manualMouthOpen = 0;
  private manualMouthForm = 0.25;
  private moodOverrideUntil = 0;
  private moodTarget: Partial<typeof this.params> = {};
  private speechStatusText = '输入文字或点击快捷按钮触发语音与口型同步';
  private ttsKokoroOnline = false;
  private ttsEngineLabel = '检测语音引擎...';
  private ttsVoice = 'zf_017';
  private ttsSpeed = 1.04;
  private selectedPinId = '';

  // DOM refs
  private shellEl!: HTMLElement;
  private viewportEl!: HTMLElement;
  private stageCanvas!: HTMLCanvasElement;
  private skeletonCanvas!: HTMLCanvasElement;
  private telemetryEl!: HTMLElement;
  private hintLineEl!: HTMLElement;
  private bubbleTextEl!: HTMLElement;
  private backendBadgeEl!: HTMLElement;
  private webcamBoxEl!: HTMLElement;
  private webcamVideoEl!: HTMLVideoElement;
  private sidebarBodyEl!: HTMLElement;
  private riskModalEl!: HTMLElement;
  private compareOverlayEl!: HTMLElement;
  private compareImgEl!: HTMLImageElement;
  private compareDividerEl!: HTMLElement;
  private compareBarEl!: HTMLElement;
  private compareSliderEl!: HTMLInputElement;
  private compareValEl!: HTMLElement;
  private bgmQuickBtn!: HTMLButtonElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.physics.loadSpecs(this.activeBundle.physicsChains);
    this.renderShell();
    this.bindGlobalCanvasEvents();
    void this.initRenderer();
    void this.probeLocalTtsStatus();
  }

  private async probeLocalTtsStatus(): Promise<void> {
    try {
      const resp = await fetch('./__tts/status', { cache: 'no-store' });
      if (!resp.ok) throw new Error('status-unavailable');
      const data = (await resp.json()) as {
        kokoroOnline?: boolean;
        engine?: string;
        license?: string;
        defaultVoice?: string;
      };
      this.ttsKokoroOnline = Boolean(data.kokoroOnline);
      this.ttsEngineLabel = data.kokoroOnline
        ? `Kokoro v1.1-zh · ${data.license ?? 'Apache-2.0'}`
        : data.engine === 'macos-say'
          ? '回退 macOS Tingting'
          : '浏览器默认语音';
    } catch {
      this.ttsKokoroOnline = false;
      this.ttsEngineLabel = '浏览器默认语音';
    }
    const badge = document.getElementById('tts-engine-badge');
    if (badge) {
      badge.textContent = this.ttsEngineLabel;
      badge.classList.toggle('ok', this.ttsKokoroOnline);
    }
  }

  private renderShell(): void {
    this.root.innerHTML = buildStudioShellHtml(this.params.scenePreset);

    this.shellEl = document.getElementById('studio-shell')!;
    this.viewportEl = document.getElementById('viewport')!;
    this.stageCanvas = document.getElementById('stage-canvas') as HTMLCanvasElement;
    this.skeletonCanvas = document.getElementById('skeleton-canvas') as HTMLCanvasElement;
    this.telemetryEl = document.getElementById('telemetry-hud')!;
    this.hintLineEl = document.getElementById('hint-line')!;
    this.bubbleTextEl = document.getElementById('bubble-text')!;
    this.backendBadgeEl = document.getElementById('backend-badge')!;
    this.webcamBoxEl = document.getElementById('webcam-box')!;
    this.webcamVideoEl = document.getElementById('webcam-video') as HTMLVideoElement;
    this.sidebarBodyEl = document.getElementById('sidebar-body')!;
    this.riskModalEl = document.getElementById('risk-modal')!;
    this.compareOverlayEl = document.getElementById('compare-overlay')!;
    this.compareImgEl = document.getElementById('compare-img') as HTMLImageElement;
    this.compareDividerEl = document.getElementById('compare-divider')!;
    this.compareBarEl = document.getElementById('compare-bar')!;
    this.compareSliderEl = document.getElementById('sl-compare') as HTMLInputElement;
    this.compareValEl = document.getElementById('val-compare')!;
    this.bgmQuickBtn = document.getElementById('btn-bgm-quick') as HTMLButtonElement;

    this.bubbleTextEl.textContent = this.speechBubbleText;
    this.renderer = new DualBackendRenderer(this.stageCanvas, (fresh) => {
      this.stageCanvas = fresh;
      this.stageCanvas.classList.toggle('grab-cursor', this.grabMode);
    });
    this.bindHeaderAndTabs();
    this.renderSidebar();
  }

  private async initRenderer(): Promise<void> {
    const active = await this.renderer.init(this.backendPref);
    this.renderer.loadBundle(this.activeBundle);
    this.backendBadgeEl.textContent = active === 'webgpu' ? '渲染内核: WebGPU' : '渲染内核: WebGL2';
    this.renderSidebar();
    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());
    this.startLoop();
    void this.loadDefaultHeroSample();
  }

  private async loadOfficialSampleOverrides(w: number, h: number): Promise<ExternalLayerOverrides> {
    const out: ExternalLayerOverrides = {};
    const load = async (url: string): Promise<Uint8ClampedArray | undefined> => {
      try {
        const res = await decodeImageFileToRgba(url, 1536);
        return res.width === w && res.height === h ? res.rgba : undefined;
      } catch {
        return undefined;
      }
    };
    const [backHair, inpaintedFace, frontHair, torsoClean] = await Promise.all([
      load('./samples/lumia-plates/back_hair_amodal.webp'),
      load('./samples/lumia-plates/face_clean.webp'),
      load('./samples/lumia-plates/hair_front_clean.webp'),
      load('./samples/lumia-plates/torso_clean.webp'),
    ]);
    if (backHair) out.backHairRgba = backHair;
    if (inpaintedFace) out.inpaintedFaceRgba = inpaintedFace;
    if (frontHair) out.frontHairCleanRgba = frontHair;
    if (torsoClean) out.torsoCleanRgba = torsoClean;
    return out;
  }

  private async loadDefaultHeroSample(): Promise<void> {
    try {
      const loaded = await decodeImageFileToRgba('./samples/lumia-concept.webp', 1536);
      const externalOverrides = await this.loadOfficialSampleOverrides(loaded.width, loaded.height);
      const res = await runOneClickPipeline(
        loaded.rgba,
        loaded.width,
        loaded.height,
        {
          attestation: {
            confirmedRights: true,
            intendedUse: 'original',
            confirmedAtIso: new Date().toISOString(),
          },
          backend: 'local-zero-gpu',
          landmarks: {
            crownY: 0.073,
            eyeL: [0.443, 0.273],
            eyeR: [0.557, 0.273],
            mouth: [0.5, 0.326],
            chinY: 0.360,
            waistY: 0.625,
            headHalfWidth: 0.105,
          },
          characterName: '岚澄（原画精修拆层）',
          externalOverrides,
        },
        loaded.base64Png
      );
      this.sourceImage = loaded;
      this.pipelineResult = res;
      this.customLandmarks = { ...res.landmarks };
      this.aiGeneratedBundle = res.bundle;
      this.switchBundle(res.bundle);
    } catch {
      // Fallback safely to procedural 34-layer reference bundle if offline sample load fails
    }
  }

  private handleResize(): void {
    const rect = this.viewportEl.getBoundingClientRect();
    this.renderer.resize(rect.width, rect.height);
  }

  private bindHeaderAndTabs(): void {
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.tab as TabId;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.renderSidebar();
      });
    });

    this.bgmQuickBtn.addEventListener('click', () => {
      this.bgm.toggle(() => {
        this.syncBgmUi();
        if (this.activeTab === 'stage') this.renderSidebar();
      });
      this.syncBgmUi();
      if (this.activeTab === 'stage') this.renderSidebar();
    });

    document.getElementById('btn-risk-modal')!.addEventListener('click', () => {
      this.riskModalEl.classList.add('open');
    });
    document.getElementById('btn-close-modal')!.addEventListener('click', () => {
      this.riskModalEl.classList.remove('open');
    });
    this.riskModalEl.addEventListener('click', (e) => {
      if (e.target === this.riskModalEl) this.riskModalEl.classList.remove('open');
    });

    const togglePet = (on: boolean) => {
      this.desktopPetMode = on;
      this.shellEl.classList.toggle('pet-mode', on);
      setTimeout(() => this.handleResize(), 20);
    };
    document.getElementById('btn-pet-mode')!.addEventListener('click', () => togglePet(true));
    document.getElementById('btn-pet-exit')!.addEventListener('click', () => togglePet(false));

    document.getElementById('btn-reset-all')!.addEventListener('click', () => {
      this.params = createDefaultParams();
      this.physics.resetShape();
      this.physics.setMaterialPreset('standard');
      this.grabMode = false;
      this.cursorFollowEnabled = true;
      this.manualEyesClosed = false;
      this.manualMouthOpen = 0;
      this.manualMouthForm = 0.25;
      this.moodOverrideUntil = 0;
      this.moodTarget = {};
      this.tracker.stopSpeech();
      this.speechStatusText = '输入文字或点击快捷按钮触发语音与口型同步';
      this.activeCamPreset = 'front';
      this.camPoseTarget = null;
      this.resumeCursorAfterCam = false;
      this.soloBackdrop = 'stage';
      this.compareMode = false;
      this.cursorTarget = { eyeBallX: 0, eyeBallY: 0, headX: 0, headY: 0, headZ: 0, bodyX: 0 };
      this.syncTopFloatingButtons();
      this.applyViewportClasses();
      this.syncCompareView();
      this.renderSidebar();
    });

    document.getElementById('btn-save-png')!.addEventListener('click', () => {
      this.stageCanvas.toBlob((blob) => {
        if (blob) downloadBlob(blob, `${this.activeBundle.id}_snapshot.png`);
      }, 'image/png');
    });

    document.getElementById('mode-view')!.addEventListener('click', () => {
      this.grabMode = false;
      this.syncTopFloatingButtons();
    });
    document.getElementById('mode-grab')!.addEventListener('click', () => {
      this.grabMode = true;
      this.syncTopFloatingButtons();
      if (this.activeTab !== 'physics') {
        this.activeTab = 'physics';
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-tab') === 'physics');
        });
        this.renderSidebar();
      }
    });

    document.getElementById('btn-spin-once')!.addEventListener('click', () => {
      this.physics.triggerSingleTurn();
    });

    document.getElementById('btn-pause-physics')!.addEventListener('click', (e) => {
      this.params.physicsEnabled = !this.params.physicsEnabled;
      (e.currentTarget as HTMLButtonElement).classList.toggle('active', !this.params.physicsEnabled);
      (e.currentTarget as HTMLButtonElement).textContent = this.params.physicsEnabled ? '暂停物理' : '恢复物理';
    });

    document.getElementById('btn-cursor-follow')!.addEventListener('click', () => {
      this.cursorFollowEnabled = !this.cursorFollowEnabled;
      if (this.cursorFollowEnabled) {
        this.camPoseTarget = null;
        this.resumeCursorAfterCam = false;
      }
      this.syncTopFloatingButtons();
    });

    document.getElementById('btn-white-clay')!.addEventListener('click', () => {
      this.params.whiteClayMode = !this.params.whiteClayMode;
      this.syncTopFloatingButtons();
      if (this.activeTab === 'physics') this.renderSidebar();
    });

    document.getElementById('btn-wireframe')!.addEventListener('click', () => {
      this.params.showMeshWireframe = !this.params.showMeshWireframe;
      this.syncTopFloatingButtons();
      if (this.activeTab === 'physics') this.renderSidebar();
    });

    document.getElementById('btn-skeleton')!.addEventListener('click', () => {
      this.params.showSkeleton = !this.params.showSkeleton;
      this.syncTopFloatingButtons();
      if (this.activeTab === 'physics') this.renderSidebar();
    });

    document.getElementById('btn-compare')!.addEventListener('click', () => {
      this.compareMode = !this.compareMode;
      if (this.compareMode && this.sourceImage?.base64Png) {
        this.compareImgEl.src = `data:image/png;base64,${this.sourceImage.base64Png}`;
      }
      this.syncTopFloatingButtons();
      this.syncCompareView();
    });

    this.compareSliderEl.addEventListener('input', () => {
      this.compareRatio = Number(this.compareSliderEl.value);
      this.syncCompareView();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.cam ?? 'front';
        this.activeCamPreset = preset;
        // Restrained, comfortable 2.5D angles eased smoothly over ~0.6s in tick() instead of snapping in 1 frame
        if (preset === 'front') {
          this.cursorFollowEnabled = false;
          this.resumeCursorAfterCam = true;
          this.camPoseTarget = {
            cameraAzimuthDeg: 0,
            cameraElevationDeg: 0,
            headX: 0,
            headY: 0,
            headZ: 0,
            eyeBallX: 0,
            eyeBallY: 0,
            bodyX: 0,
          };
          this.cursorTarget = { eyeBallX: 0, eyeBallY: 0, headX: 0, headY: 0, headZ: 0, bodyX: 0 };
        } else if (preset === 'threeq') {
          this.cursorFollowEnabled = false;
          this.resumeCursorAfterCam = false;
          this.camPoseTarget = {
            cameraAzimuthDeg: 11,
            cameraElevationDeg: 4,
            headX: 0.34,
            headY: -0.04,
            headZ: 0.08,
            eyeBallX: 0.2,
            eyeBallY: 0.03,
            bodyX: 0.14,
          };
        } else if (preset === 'left') {
          this.cursorFollowEnabled = false;
          this.resumeCursorAfterCam = false;
          this.camPoseTarget = {
            cameraAzimuthDeg: -10,
            cameraElevationDeg: 0,
            headX: -0.56,
            headY: 0,
            headZ: -0.08,
            eyeBallX: -0.44,
            eyeBallY: 0,
            bodyX: -0.14,
          };
        } else if (preset === 'right') {
          this.cursorFollowEnabled = false;
          this.resumeCursorAfterCam = false;
          this.camPoseTarget = {
            cameraAzimuthDeg: 10,
            cameraElevationDeg: 0,
            headX: 0.56,
            headY: 0,
            headZ: 0.08,
            eyeBallX: 0.44,
            eyeBallY: 0,
            bodyX: 0.14,
          };
        } else if (preset === 'low') {
          this.cursorFollowEnabled = false;
          this.resumeCursorAfterCam = false;
          this.camPoseTarget = {
            cameraAzimuthDeg: 0,
            cameraElevationDeg: -13,
            headX: 0,
            headY: 0.2,
            headZ: 0,
            eyeBallX: 0,
            eyeBallY: -0.18,
            bodyX: 0,
          };
        } else if (preset === 'high') {
          this.cursorFollowEnabled = false;
          this.resumeCursorAfterCam = false;
          this.camPoseTarget = {
            cameraAzimuthDeg: 0,
            cameraElevationDeg: 14,
            headX: 0,
            headY: -0.2,
            headZ: 0,
            eyeBallX: 0,
            eyeBallY: 0.18,
            bodyX: 0,
          };
        }
        this.syncTopFloatingButtons();
      });
    });
  }

  private applyViewportClasses(): void {
    const bdClass = this.soloBackdrop === 'light' ? ' backdrop-light' : this.soloBackdrop === 'chroma' ? ' backdrop-chroma' : '';
    const styleClass = this.params.artStyle && this.params.artStyle !== 'clear' ? ` style-${this.params.artStyle}` : '';
    this.viewportEl.className = `viewport scene-${this.params.scenePreset}${styleClass}${bdClass}`;
  }

  private syncCompareView(): void {
    this.compareOverlayEl.classList.toggle('active', this.compareMode);
    this.compareBarEl.classList.toggle('active', this.compareMode);
    this.compareDividerEl.style.display = this.compareMode ? 'block' : 'none';
    this.compareDividerEl.style.left = `${this.compareRatio}%`;
    this.compareOverlayEl.style.clipPath = `inset(0 ${100 - this.compareRatio}% 0 0)`;
    this.compareValEl.textContent = `${this.compareRatio}%`;
  }

  private syncTopFloatingButtons(): void {
    document.getElementById('mode-view')!.classList.toggle('active', !this.grabMode);
    document.getElementById('mode-grab')!.classList.toggle('active', this.grabMode);
    this.stageCanvas.classList.toggle('grab-cursor', this.grabMode);
    document.getElementById('btn-cursor-follow')!.classList.toggle('active', this.cursorFollowEnabled);
    document.getElementById('btn-white-clay')!.classList.toggle('active', this.params.whiteClayMode);
    document.getElementById('btn-wireframe')!.classList.toggle('active', Boolean(this.params.showMeshWireframe));
    document.getElementById('btn-skeleton')!.classList.toggle('active', this.params.showSkeleton);
    document.getElementById('btn-compare')!.classList.toggle('active', this.compareMode);
    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => {
      b.classList.toggle('active', b.dataset.cam === this.activeCamPreset);
    });
    this.hintLineEl.textContent = this.grabMode
      ? '抓拽模式：直接按住头发、呆毛或裙摆拖动并留置固定图钉'
      : this.cursorFollowEnabled
        ? '视角模式（鼠标跟随中）：拖拽转动视角 · 滚轮缩放'
        : '视角模式（固定姿势中）：点击“正面”或“鼠标跟随”恢复光标追踪';
  }

  private bindGlobalCanvasEvents(): void {
    const toNorm = (clientX: number, clientY: number): [number, number] => {
      const rect = this.stageCanvas.getBoundingClientRect();
      return canvasPxToNorm(
        clientX - rect.left,
        clientY - rect.top,
        this.params,
        this.activeBundle,
        rect.width,
        rect.height
      );
    };

    this.viewportEl.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.viewport-top-left, .viewport-top-right, .viewport-bottom-bar, .speech-bubble, .webcam-box')) {
        return;
      }
      this.viewportEl.setPointerCapture(e.pointerId);
      this.pointerDragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (this.grabMode) {
        const [nx, ny] = toNorm(e.clientX, e.clientY);
        const pin = this.physics.startGrab(nx, ny);
        if (pin) {
          this.selectedPinId = pin.id;
          if (this.activeTab === 'physics') this.renderSidebar();
        }
      }
    });

    this.viewportEl.addEventListener('pointermove', (e) => {
      const rect = this.stageCanvas.getBoundingClientRect();
      if (this.grabMode && this.pointerDragging) {
        const [nx, ny] = toNorm(e.clientX, e.clientY);
        this.physics.moveGrab(nx, ny);
        return;
      }

      if (this.pointerDragging) {
        this.camPoseTarget = null;
        this.resumeCursorAfterCam = false;
        const dx = (e.clientX - this.lastPointerX) / Math.max(1, rect.width);
        const dy = (e.clientY - this.lastPointerY) / Math.max(1, rect.height);
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.params.cameraAzimuthDeg = clamp(this.params.cameraAzimuthDeg + dx * 110, -45, 45);
        this.params.cameraElevationDeg = clamp(this.params.cameraElevationDeg - dy * 90, -35, 35);
      } else if (!this.tracker.cameraActive && this.cursorFollowEnabled) {
        // Coordinated cursor target (critical-damped in tick loop: fast saccades -> smooth head -> body follow)
        const gx = clamp(((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2, -1, 1);
        const gy = clamp(((e.clientY - rect.top) / Math.max(1, rect.height) - 0.3) * 2, -1, 1);
        this.cursorTarget.eyeBallX = gx;
        this.cursorTarget.eyeBallY = -gy;
        this.cursorTarget.headX = clamp(gx * 0.72, -0.9, 0.9);
        this.cursorTarget.headY = clamp(-gy * 0.52, -0.75, 0.75);
        this.cursorTarget.headZ = clamp(gx * 0.14, -0.25, 0.25);
        this.cursorTarget.bodyX = clamp(gx * 0.26, -0.5, 0.5);
      }
    });

    const endDrag = () => {
      if (!this.pointerDragging) return;
      this.pointerDragging = false;
      if (this.grabMode) {
        this.physics.endGrab();
        if (this.activeTab === 'physics') this.renderSidebar();
      }
    };

    this.viewportEl.addEventListener('pointerup', endDrag);
    this.viewportEl.addEventListener('pointercancel', endDrag);

    this.viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.params.cameraZoom = clamp(this.params.cameraZoom - e.deltaY * 0.001, 0.65, 2.1);
      },
      { passive: false }
    );
  }

  private switchBundle(bundle: AvatarBundle): void {
    this.activeBundle = bundle;
    this.physics.loadSpecs(bundle.physicsChains);
    // Reset expressions/camera to crisp neutral pose when switching characters (prevents carried-over AIUEO open mouth)
    this.params.mouthOpen = 0;
    this.params.mouthForm = 0.25;
    this.manualEyesClosed = false;
    this.params.eyeOpenL = 1;
    this.params.eyeOpenR = 1;
    this.moodOverrideUntil = 0;
    this.moodTarget = {};
    this.camPoseTarget = null;
    this.resumeCursorAfterCam = false;
    this.renderer.loadBundle(bundle);
    const nameTag = document.getElementById('speech-bubble-name');
    if (nameTag) nameTag.textContent = bundle.name;
    if (bundle.id.startsWith('seethrough_') && this.seeThroughDemoMeta?.previewUrl) {
      this.compareImgEl.src = this.seeThroughDemoMeta.previewUrl;
    } else if (bundle.id.includes('lumia') || bundle.name.includes('岚澄')) {
      this.compareImgEl.src = './samples/lumia-concept.webp';
    } else if (this.sourceImage && this.sourceImage.base64Png) {
      this.compareImgEl.src = `data:image/png;base64,${this.sourceImage.base64Png}`;
    }
    this.renderSidebar();
  }

  private async loadSeeThroughDemoBundle(switchImmediately = true): Promise<void> {
    if (this.seeThroughDemoBundle) {
      if (switchImmediately) this.switchBundle(this.seeThroughDemoBundle);
      return;
    }
    if (this.seeThroughDemoLoading) return;
    this.seeThroughDemoLoading = true;
    this.renderSidebar();
    try {
      const resp = await fetch('./samples/seethrough-demo/manifest.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const manifest = (await resp.json()) as {
        name: string;
        width: number;
        height: number;
        previewUrl: string;
        layers: Array<{
          id: string;
          name: string;
          file: string;
          bbox: [number, number, number, number];
          zOrder: number;
          depthMedian: number | null;
        }>;
      };
      this.seeThroughDemoMeta = { name: manifest.name, previewUrl: manifest.previewUrl };
      const decoded = await Promise.all(
        manifest.layers.map(async (item) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error(`加载图层失败: ${item.file}`));
            img.src = `./samples/seethrough-demo/${item.file}`;
          });
          const c = document.createElement('canvas');
          c.width = manifest.width;
          c.height = manifest.height;
          const ctx = c.getContext('2d')!;
          const [left, top, right, bottom] = item.bbox;
          ctx.drawImage(img, left, top, Math.max(1, right - left), Math.max(1, bottom - top));
          return {
            id: item.id,
            name: item.name,
            zOrder: item.zOrder,
            depthMedian: item.depthMedian,
            bbox: item.bbox,
            rgba: ctx.getImageData(0, 0, manifest.width, manifest.height).data,
          };
        })
      );
      const { bundle } = buildSeeThroughBundle(decoded, manifest.width, manifest.height, manifest.name);
      this.seeThroughDemoBundle = bundle;
      if (switchImmediately) {
        this.switchBundle(bundle);
        this.speechBubbleText = `已加载「${bundle.name}」：真实 See-through 离线精拆 ${manifest.layers.length} 个语义层，已接入双眼 Stencil 裁剪、眨眼弧线、Kokoro 唇形同步与发丝/裙摆物理！`;
        this.bubbleTextEl.textContent = this.speechBubbleText;
      }
    } catch (err) {
      this.bubbleTextEl.textContent = `加载 See-through 实测角色失败：${(err as Error).message}`;
    } finally {
      this.seeThroughDemoLoading = false;
      this.renderSidebar();
    }
  }

  private startLoop(): void {
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const tSec = now / 1000;

      const moodActive = now <= this.moodOverrideUntil;
      const moodOwnsEyes =
        moodActive && (this.moodTarget.eyeOpenL !== undefined || this.moodTarget.eyeOpenR !== undefined);
      const moodOwnsHead =
        moodActive &&
        (this.moodTarget.headX !== undefined ||
          this.moodTarget.headY !== undefined ||
          this.moodTarget.headZ !== undefined);

      // Physiological asymmetric auto-blink with occasional anime double-blink (NEVER freeze mid-blink on non-eye replies!)
      if (!this.tracker.cameraActive && !moodOwnsEyes) {
        if (this.manualEyesClosed) {
          this.params.eyeOpenL = 0;
          this.params.eyeOpenR = 0;
        } else {
          if (this.blinkPhase < 0) {
            this.blinkTimer -= dt;
            if (this.blinkTimer <= 0) {
              this.blinkPhase = 0;
              const isDouble = Math.random() < 0.16;
              this.blinkTimer = isDouble ? 0.26 : 2.3 + Math.random() * 2.6;
            }
            this.params.eyeOpenL += (1 - this.params.eyeOpenL) * (1 - Math.exp(-16 * dt));
            this.params.eyeOpenR += (1 - this.params.eyeOpenR) * (1 - Math.exp(-16 * dt));
          } else {
            this.blinkPhase += dt / 0.19;
            if (this.blinkPhase >= 1) {
              this.blinkPhase = -1;
              this.params.eyeOpenL = 1;
              this.params.eyeOpenR = 1;
            } else {
              const p = this.blinkPhase;
              const closed =
                p < 0.36
                  ? Math.sin((p / 0.36) * (Math.PI * 0.5))
                  : Math.cos(((p - 0.36) / 0.64) * (Math.PI * 0.5));
              const mult = Math.max(0, 1 - closed);
              this.params.eyeOpenL = mult;
              this.params.eyeOpenR = clamp(mult * 1.03, 0, 1);
            }
          }
        }
      }

      // Smooth damped camera preset transitions & cursor follow (no harsh 1-frame angle snaps)
      if (this.camPoseTarget && !this.tracker.cameraActive && !this.pointerDragging) {
        const tgt = this.camPoseTarget;
        const kCam = 1 - Math.exp(-5.0 * dt);
        const kEye = 1 - Math.exp(-7.5 * dt);
        const kBody = 1 - Math.exp(-4.2 * dt);
        this.params.cameraAzimuthDeg += (tgt.cameraAzimuthDeg - this.params.cameraAzimuthDeg) * kCam;
        this.params.cameraElevationDeg += (tgt.cameraElevationDeg - this.params.cameraElevationDeg) * kCam;
        this.params.headX += (tgt.headX - this.params.headX) * kCam;
        this.params.headY += (tgt.headY - this.params.headY) * kCam;
        this.params.headZ += (tgt.headZ - this.params.headZ) * kCam;
        this.params.eyeBallX += (tgt.eyeBallX - this.params.eyeBallX) * kEye;
        this.params.eyeBallY += (tgt.eyeBallY - this.params.eyeBallY) * kEye;
        this.params.bodyX += (tgt.bodyX - this.params.bodyX) * kBody;

        const settled =
          Math.abs(tgt.cameraAzimuthDeg - this.params.cameraAzimuthDeg) < 0.08 &&
          Math.abs(tgt.cameraElevationDeg - this.params.cameraElevationDeg) < 0.08 &&
          Math.abs(tgt.headX - this.params.headX) < 0.004 &&
          Math.abs(tgt.headY - this.params.headY) < 0.004 &&
          Math.abs(tgt.headZ - this.params.headZ) < 0.004 &&
          Math.abs(tgt.eyeBallX - this.params.eyeBallX) < 0.004 &&
          Math.abs(tgt.eyeBallY - this.params.eyeBallY) < 0.004 &&
          Math.abs(tgt.bodyX - this.params.bodyX) < 0.004;
        if (settled) {
          this.params.cameraAzimuthDeg = tgt.cameraAzimuthDeg;
          this.params.cameraElevationDeg = tgt.cameraElevationDeg;
          this.params.headX = tgt.headX;
          this.params.headY = tgt.headY;
          this.params.headZ = tgt.headZ;
          this.params.eyeBallX = tgt.eyeBallX;
          this.params.eyeBallY = tgt.eyeBallY;
          this.params.bodyX = tgt.bodyX;
          this.camPoseTarget = null;
          if (this.resumeCursorAfterCam) {
            this.resumeCursorAfterCam = false;
            this.cursorFollowEnabled = true;
            this.syncTopFloatingButtons();
          }
        }
      } else if (!this.tracker.cameraActive && this.cursorFollowEnabled && !moodOwnsHead) {
        const kEye = 1 - Math.exp(-22 * dt);
        const kHead = 1 - Math.exp(-9.5 * dt);
        const kBody = 1 - Math.exp(-5.5 * dt);
        this.params.eyeBallX += (this.cursorTarget.eyeBallX - this.params.eyeBallX) * kEye;
        this.params.eyeBallY += (this.cursorTarget.eyeBallY - this.params.eyeBallY) * kEye;
        this.params.headX += (this.cursorTarget.headX - this.params.headX) * kHead;
        this.params.headY += (this.cursorTarget.headY - this.params.headY) * kHead;
        this.params.headZ += (this.cursorTarget.headZ - this.params.headZ) * kHead;
        this.params.bodyX += (this.cursorTarget.bodyX - this.params.bodyX) * kBody;
      }

      // Smoothly damp temporary persona mood pose & cleanly decay back to neutral when finished
      const kMood = 1 - Math.exp(-9.0 * dt);
      if (moodActive) {
        if (this.moodTarget.headX !== undefined) this.params.headX += (this.moodTarget.headX - this.params.headX) * kMood;
        if (this.moodTarget.headY !== undefined) this.params.headY += (this.moodTarget.headY - this.params.headY) * kMood;
        if (this.moodTarget.headZ !== undefined) this.params.headZ += (this.moodTarget.headZ - this.params.headZ) * kMood;
        if (this.moodTarget.browY !== undefined) this.params.browY += (this.moodTarget.browY - this.params.browY) * kMood;
        if (this.moodTarget.mouthForm !== undefined) this.params.mouthForm += (this.moodTarget.mouthForm - this.params.mouthForm) * kMood;
        if (this.moodTarget.eyeOpenL !== undefined) this.params.eyeOpenL += (this.moodTarget.eyeOpenL - this.params.eyeOpenL) * (1 - Math.exp(-14 * dt));
        if (this.moodTarget.eyeOpenR !== undefined) this.params.eyeOpenR += (this.moodTarget.eyeOpenR - this.params.eyeOpenR) * (1 - Math.exp(-14 * dt));
      } else if (!this.tracker.cameraActive) {
        this.params.browY += (0 - this.params.browY) * (1 - Math.exp(-5.0 * dt));
        if (!this.cursorFollowEnabled && !this.camPoseTarget && !this.pointerDragging) {
          this.params.headZ += (0 - this.params.headZ) * (1 - Math.exp(-4.0 * dt));
        }
      }

      // Sample local camera/mic/TTS tracker
      const trackOut: Partial<typeof this.params> = {};
      this.tracker.sample(dt, trackOut);
      if (trackOut.headX !== undefined) this.params.headX = trackOut.headX;
      if (trackOut.headY !== undefined) this.params.headY = trackOut.headY;
      if (trackOut.headZ !== undefined) this.params.headZ = trackOut.headZ;
      if (trackOut.eyeOpenL !== undefined) this.params.eyeOpenL = trackOut.eyeOpenL;
      if (trackOut.eyeOpenR !== undefined) this.params.eyeOpenR = trackOut.eyeOpenR;
      if (trackOut.eyeBallX !== undefined) this.params.eyeBallX = trackOut.eyeBallX;
      if (trackOut.eyeBallY !== undefined) this.params.eyeBallY = trackOut.eyeBallY;
      if (trackOut.browY !== undefined) this.params.browY = trackOut.browY;
      if (trackOut.mouthOpen !== undefined) {
        this.params.mouthOpen = trackOut.mouthOpen;
      } else if (!this.tracker.micActive && !this.tracker.isSpeaking) {
        // Smoothly close mouth back to user slider resting value after speech/reply completes!
        this.params.mouthOpen += (this.manualMouthOpen - this.params.mouthOpen) * (1 - Math.exp(-11 * dt));
        if (Math.abs(this.params.mouthOpen - this.manualMouthOpen) < 0.005) {
          this.params.mouthOpen = this.manualMouthOpen;
        }
      }
      if (trackOut.mouthForm !== undefined) {
        this.params.mouthForm = trackOut.mouthForm;
      } else if (!moodActive && !this.tracker.micActive && !this.tracker.isSpeaking) {
        this.params.mouthForm += (this.manualMouthForm - this.params.mouthForm) * (1 - Math.exp(-6 * dt));
      }

      this.physics.step(dt, this.params);
      if (this.vtsBridge.currentState === 'connected') {
        this.vtsBridge.pushParams(this.params);
      }
      const stats = this.renderer.render(this.params, this.physics, tSec);
      drawSkeletonAndPinsOverlay(
        this.skeletonCanvas,
        this.activeBundle,
        this.params,
        this.physics,
        this.grabMode,
        tSec
      );

      this.telemetryEl.textContent = `${this.activeBundle.name} · ${stats.layerCount} 层 · ${stats.triangleCount} 面 · ${stats.fps}fps (${stats.frameMs}ms) [${stats.backend.toUpperCase()}]`;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private renderSidebar(): void {
    if (this.activeTab === 'stage') this.renderStageTab();
    else if (this.activeTab === 'generator') this.renderGeneratorTab();
    else if (this.activeTab === 'physics') this.renderPhysicsTab();
    else this.renderExportTab();
  }

  private renderStageTab(): void {
    const el = this.sidebarBodyEl;
    el.innerHTML = buildStagePanelHtml({
      activeBundle: this.activeBundle,
      aiGeneratedBundle: this.aiGeneratedBundle,
      seeThroughDemoBundle: this.seeThroughDemoBundle,
      seeThroughDemoLoading: this.seeThroughDemoLoading,
      builtInBundle: this.builtInBundle,
      params: this.params,
      ttsKokoroOnline: this.ttsKokoroOnline,
      ttsEngineLabel: this.ttsEngineLabel,
      ttsVoice: this.ttsVoice,
      ttsSpeed: this.ttsSpeed,
      speechStatusText: this.speechStatusText,
      tracker: this.tracker,
      manualEyesClosed: this.manualEyesClosed,
      bgm: this.bgm,
      renderer: this.renderer,
      backendPref: this.backendPref,
    });

    el.querySelector('#sel-builtin')!.addEventListener('click', () => {
      this.switchBundle(this.builtInBundle);
    });
    el.querySelector('#sel-aigen')?.addEventListener('click', () => {
      if (this.aiGeneratedBundle) this.switchBundle(this.aiGeneratedBundle);
    });
    el.querySelector('#sel-seethrough-demo')?.addEventListener('click', () => {
      void this.loadSeeThroughDemoBundle(true);
    });

    el.querySelector('#btn-bgm-toggle')?.addEventListener('click', () => {
      this.bgm.toggle(() => {
        this.syncBgmUi();
        const bd = document.getElementById('bgm-status-badge');
        if (bd) bd.textContent = this.bgm.lastStatus;
      });
      this.syncBgmUi();
      this.renderSidebar();
    });
    el.querySelectorAll<HTMLButtonElement>('[data-bgm]').forEach((b) => {
      b.addEventListener('click', () => {
        this.bgm.setTrack(b.dataset.bgm as BgmTrackId);
        if (!this.bgm.isPlaying) {
          this.bgm.start(() => this.syncBgmUi());
        }
        this.syncBgmUi();
        this.renderSidebar();
      });
    });
    el.querySelector('#bgm-file-upload')?.addEventListener('change', (e) => {
      const file = (e.currentTarget as HTMLInputElement).files?.[0];
      if (!file) return;
      this.bgm.loadLocalFile(file);
      if (!this.bgm.isPlaying) this.bgm.start();
      this.syncBgmUi();
      this.renderSidebar();
    });
    el.querySelector('#sl-bgm-vol')?.addEventListener('input', (e) => {
      const v = Number((e.currentTarget as HTMLInputElement).value);
      this.bgm.setVolume(v);
      const lbl = el.querySelector('#val-bgm-vol');
      if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
    });

    const handleChat = (text: string) => {
      if (!text.trim()) return;
      const reply = generatePersonaReply(text);
      this.speechBubbleText = reply.text;
      this.bubbleTextEl.textContent = reply.text;
      if (reply.moodAction) {
        this.moodTarget = reply.moodAction;
        this.moodOverrideUntil = performance.now() + 2100;
      }
      const updateStatusEl = (msg: string) => {
        this.speechStatusText = msg;
        const stEl = document.getElementById('speech-status-line');
        if (stEl) stEl.textContent = msg;
      };
      this.tracker.speakText(
        reply.text,
        () => {
          updateStatusEl(this.tracker.lastSpeechStatus);
        },
        updateStatusEl,
        { voice: this.ttsVoice, speed: this.ttsSpeed }
      );
    };

    el.querySelector('#sel-tts-voice')?.addEventListener('change', (e) => {
      this.ttsVoice = (e.currentTarget as HTMLSelectElement).value;
    });
    el.querySelector('#sl-tts-speed')?.addEventListener('input', (e) => {
      this.ttsSpeed = Number((e.currentTarget as HTMLInputElement).value);
      const lbl = el.querySelector('#val-tts-speed');
      if (lbl) lbl.textContent = `${this.ttsSpeed.toFixed(2)}×`;
    });

    const chatInput = el.querySelector('#chat-input') as HTMLInputElement;
    el.querySelector('#btn-chat-send')!.addEventListener('click', () => {
      handleChat(chatInput.value);
      chatInput.value = '';
    });
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        handleChat(chatInput.value);
        chatInput.value = '';
      }
    });
    el.querySelector('#btn-speak-intro')!.addEventListener('click', () => handleChat('介绍一下自己'));
    el.querySelectorAll<HTMLButtonElement>('[data-ask]').forEach((b) => {
      b.addEventListener('click', () => handleChat(b.dataset.ask!));
    });

    el.querySelectorAll<HTMLButtonElement>('[data-expr]').forEach((b) => {
      b.addEventListener('click', () => {
        const key = b.dataset.expr as ExpressionKey;
        const cur = this.params.expressions ?? {};
        const nextVal = (cur[key] ?? 0) > 0.5 ? 0 : 1;
        this.params.expressions = { ...cur, [key]: nextVal };
        this.renderSidebar();
      });
    });
    el.querySelector('#btn-expr-clear')?.addEventListener('click', () => {
      this.params.expressions = {};
      this.renderSidebar();
    });

    el.querySelector('#btn-cam')!.addEventListener('click', async () => {
      try {
        if (this.tracker.cameraActive) {
          this.tracker.stopCamera();
          this.webcamBoxEl.classList.remove('visible');
        } else {
          await this.tracker.startCamera(this.webcamVideoEl);
          this.webcamBoxEl.classList.add('visible');
          if (!this.mpTracker) {
            this.mpTracker = new MediaPipeArkitTracker();
          }
          this.tracker.setExternalFaceTracker(this.mpTracker);
          void this.mpTracker
            .init()
            .then(() => {
              const badge = document.getElementById('tracker-engine-badge');
              if (badge) {
                badge.textContent = this.tracker.trackingEngineLabel;
                badge.classList.add('ok');
              }
            })
            .catch(() => {
              this.tracker.setExternalFaceTracker(null);
            });
        }
      } catch (err) {
        this.bubbleTextEl.textContent = `摄像头开启受限：${(err as Error).message}`;
      }
      this.renderSidebar();
    });

    el.querySelector('#btn-mic')!.addEventListener('click', async () => {
      try {
        if (this.tracker.micActive) this.tracker.stopMic();
        else await this.tracker.startMic();
      } catch (err) {
        this.bubbleTextEl.textContent = `麦克风开启受限：${(err as Error).message}`;
      }
      this.renderSidebar();
    });

    el.querySelector('#btn-privacy')!.addEventListener('click', () => {
      this.tracker.privacyMask = !this.tracker.privacyMask;
      this.webcamBoxEl.classList.toggle('privacy', this.tracker.privacyMask);
      this.renderSidebar();
    });

    el.querySelector('#btn-toggle-blink')!.addEventListener('click', () => {
      this.manualEyesClosed = !this.manualEyesClosed;
      this.renderSidebar();
    });
    el.querySelector('#btn-test-vowel')!.addEventListener('click', () => {
      const nextOpen = this.manualMouthOpen > 0.4 ? 0 : 0.78;
      this.manualMouthOpen = nextOpen;
      this.manualMouthForm = nextOpen > 0.4 ? 0.65 : 0.25;
      this.params.mouthOpen = nextOpen;
      this.params.mouthForm = this.manualMouthForm;
      this.renderSidebar();
    });

    const slMouth = el.querySelector('#sl-mouth') as HTMLInputElement;
    slMouth.addEventListener('input', () => {
      this.manualMouthOpen = Number(slMouth.value);
      this.params.mouthOpen = this.manualMouthOpen;
      el.querySelector('#val-mouth')!.textContent = this.params.mouthOpen.toFixed(2);
    });
    const slForm = el.querySelector('#sl-form') as HTMLInputElement;
    slForm.addEventListener('input', () => {
      this.manualMouthForm = Number(slForm.value);
      this.params.mouthForm = this.manualMouthForm;
      el.querySelector('#val-form')!.textContent = this.params.mouthForm.toFixed(2);
    });

    el.querySelectorAll<HTMLButtonElement>('[data-scene]').forEach((b) => {
      b.addEventListener('click', () => {
        this.params.scenePreset = b.dataset.scene as ScenePresetId;
        this.applyViewportClasses();
        this.renderSidebar();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-relight]').forEach((b) => {
      b.addEventListener('click', () => {
        this.params.relightPreset = b.dataset.relight as RelightPresetId;
        this.renderSidebar();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((b) => {
      b.addEventListener('click', () => {
        this.params.artStyle = b.dataset.style as ArtStyleId;
        this.applyViewportClasses();
        this.renderSidebar();
      });
    });

    const slLaz = el.querySelector('#sl-laz') as HTMLInputElement;
    slLaz.addEventListener('input', () => {
      this.params.lightAzimuthDeg = Number(slLaz.value);
      el.querySelector('#val-laz')!.textContent = `${this.params.lightAzimuthDeg}°`;
    });

    (el.querySelector('#sel-backend') as HTMLSelectElement).addEventListener('change', async (e) => {
      this.backendPref = (e.currentTarget as HTMLSelectElement).value as BackendPreference;
      const active = await this.renderer.init(this.backendPref);
      this.backendBadgeEl.textContent = active === 'webgpu' ? '渲染内核: WebGPU' : '渲染内核: WebGL2';
      this.renderSidebar();
    });
  }

  private renderGeneratorTab(): void {
    const el = this.sidebarBodyEl;
    const res = this.pipelineResult;
    const lm = this.customLandmarks ?? res?.landmarks;

    el.innerHTML = buildGeneratorPanelHtml(
      {
        rightsConfirmed: this.rightsConfirmed,
        intendedUse: this.intendedUse,
        aiBackend: this.aiBackend,
        localWorkerUrl: this.localWorkerUrl,
        preferSeeThrough: this.preferSeeThrough,
        localWorkerStatus: this.localWorkerStatus,
        byokApiKey: this.byokApiKey,
        enableByokImageEdit: this.enableByokImageEdit,
        uploadRigMode: this.uploadRigMode,
        generatorStatus: this.generatorStatus,
        perceptionView: this.perceptionView,
        landmarkSourceLabel: this.landmarkSourceLabel,
        activeBundle: this.activeBundle,
        seeThroughDemoMeta: this.seeThroughDemoMeta,
      },
      res,
      lm
    );

    el.querySelector('#chk-rights')!.addEventListener('change', (e) => {
      this.rightsConfirmed = (e.currentTarget as HTMLInputElement).checked;
      this.renderSidebar();
    });
    el.querySelector('#sel-use')!.addEventListener('change', (e) => {
      this.intendedUse = (e.currentTarget as HTMLSelectElement).value as typeof this.intendedUse;
    });
    el.querySelector('#sel-ai-backend')!.addEventListener('change', (e) => {
      this.aiBackend = (e.currentTarget as HTMLSelectElement).value as DecompositionBackend;
      this.renderSidebar();
    });
    el.querySelector('#sel-rig-mode')?.addEventListener('change', (e) => {
      this.uploadRigMode = (e.currentTarget as HTMLSelectElement).value as RigMode;
    });
    el.querySelector('#inp-worker-url')?.addEventListener('input', (e) => {
      this.localWorkerUrl = (e.currentTarget as HTMLInputElement).value;
    });
    el.querySelector('#chk-prefer-seethrough')?.addEventListener('change', (e) => {
      this.preferSeeThrough = (e.currentTarget as HTMLInputElement).checked;
    });
    el.querySelector('#btn-load-st-demo')?.addEventListener('click', () => {
      this.activeTab = 'stage';
      document.querySelectorAll('.tab-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-tab') === 'stage');
      });
      void this.loadSeeThroughDemoBundle(true);
    });
    el.querySelector('#btn-probe-worker')?.addEventListener('click', async () => {
      this.localWorkerStatus = '正在检测本地服务...';
      this.renderSidebar();
      const health = await probeLocalGpuWorker(this.localWorkerUrl);
      this.localWorkerStatus = health.message;
      this.renderSidebar();
    });
    el.querySelector('#inp-byok')?.addEventListener('input', (e) => {
      this.byokApiKey = (e.currentTarget as HTMLInputElement).value;
    });
    el.querySelector('#chk-byok-edit')?.addEventListener('change', (e) => {
      this.enableByokImageEdit = (e.currentTarget as HTMLInputElement).checked;
    });

    const executePipeline = async (
      src: LoadedSourceImage,
      customLm?: PortraitLandmarks,
      externalOverrides?: ExternalLayerOverrides,
      charNameOverride?: string,
      rigModeOverride?: RigMode
    ) => {
      this.generatorStatus =
        this.aiBackend === 'local-gpu-worker' && this.preferSeeThrough
          ? '正在调用本地 See-through 精拆（Apple Silicon 离线约需 2–3 分钟，请勿关闭页面）...'
          : '正在执行风控准入、感知图生成、关键点校准与 14 项 QA 检查...';
      this.renderSidebar();
      try {
        const result = await runOneClickPipeline(
          src.rgba,
          src.width,
          src.height,
          {
            attestation: {
              confirmedRights: this.rightsConfirmed,
              intendedUse: this.intendedUse,
              confirmedAtIso: new Date().toISOString(),
            },
            backend: this.aiBackend,
            preferredLocalBackend: this.preferSeeThrough ? 'see_through' : 'opencv',
            rigMode: rigModeOverride ?? (externalOverrides ? 'layered-auto' : this.uploadRigMode),
            localWorkerUrl: this.localWorkerUrl,
            byokApiKey: this.byokApiKey || undefined,
            enableByokImageEdit: this.enableByokImageEdit,
            landmarks: customLm,
            characterName: charNameOverride ?? src.name.replace(/\.[^.]+$/, '') + '（AI 2.5D）',
            externalOverrides,
          },
          src.base64Png
        );
        this.sourceImage = src;
        this.pipelineResult = result;
        this.customLandmarks = { ...result.landmarks };
        this.aiGeneratedBundle = result.bundle;
        this.generatorStatus = `生成完成！共 ${result.bundle.layers.length} 个图层与 ${result.bundle.physicsChains.length} 条物理链，QA 得分 ${result.overallScore}/100。请先确认预览图上青线位于双眼，再点击「送入舞台」。`;
        this.renderSidebar();
      } catch (err) {
        this.generatorStatus = `生成失败：${(err as Error).message}`;
        this.renderSidebar();
      }
    };

    el.querySelector('#btn-run-sample')!.addEventListener('click', async () => {
      this.generatorStatus = '正在加载岚澄概念原画 (/samples/lumia-concept.webp)...';
      this.landmarkSourceLabel = '官方精修坐标';
      this.renderSidebar();
      const loaded = await decodeImageFileToRgba('./samples/lumia-concept.webp');
      const sampleOverrides = await this.loadOfficialSampleOverrides(loaded.width, loaded.height);
      await executePipeline(
        loaded,
        {
          crownY: 0.073,
          eyeL: [0.443, 0.273],
          eyeR: [0.557, 0.273],
          mouth: [0.5, 0.326],
          chinY: 0.360,
          waistY: 0.625,
          headHalfWidth: 0.105,
        },
        sampleOverrides,
        '岚澄（原画精修拆层）'
      );
    });

    el.querySelector('#file-upload')?.addEventListener('change', async (e) => {
      const file = (e.currentTarget as HTMLInputElement).files?.[0];
      if (!file) return;
      this.generatorStatus = '正在使用本地 MediaPipe 识别立绘五官比例...';
      this.renderSidebar();
      const loaded = await decodeImageFileToRgba(file);
      let detectedLm: PortraitLandmarks | undefined;
      try {
        const mp = await detectStaticPortraitLandmarks(loaded.rgba, loaded.width, loaded.height);
        if (mp) {
          // Derive crownY & waistY directly from uploaded character silhouette bounds (never borrow Lumia's proportions!)
          let topY = loaded.height;
          let botY = 0;
          const bgR = loaded.rgba[0], bgG = loaded.rgba[1], bgB = loaded.rgba[2], bgA = loaded.rgba[3];
          for (let y = 0; y < loaded.height; y += 4) {
            for (let x = 0; x < loaded.width; x += 4) {
              const i = (y * loaded.width + x) * 4;
              const isFg = bgA < 20 ? loaded.rgba[i + 3] > 60 : Math.abs(loaded.rgba[i] - bgR) + Math.abs(loaded.rgba[i + 1] - bgG) + Math.abs(loaded.rgba[i + 2] - bgB) > 42;
              if (isFg) {
                if (y < topY) topY = y;
                if (y > botY) botY = y;
              }
            }
          }
          const crownY = topY < loaded.height ? topY / loaded.height : Math.max(0.02, mp.eyeL[1] - mp.headHalfWidth * 1.15);
          const spanH = botY > topY ? (botY - topY) / loaded.height : 0.85;
          const waistY = Math.min(0.88, Math.max(mp.chinY + 0.16, crownY + spanH * 0.60));
          detectedLm = {
            crownY,
            eyeL: mp.eyeL,
            eyeR: mp.eyeR,
            mouth: mp.mouth,
            chinY: mp.chinY,
            waistY,
            headHalfWidth: mp.headHalfWidth,
          };
          this.landmarkSourceLabel = 'MediaPipe 本地 478 关键点';
        } else {
          this.landmarkSourceLabel = '智能启发式识别（已针对高个/深影脸优化）';
        }
      } catch {
        this.landmarkSourceLabel = '智能启发式识别（已针对高个/深影脸优化）';
      }
      await executePipeline(loaded, detectedLm, undefined, undefined, this.uploadRigMode);
    });

    const showingSeeThroughDemo =
      this.activeBundle.id.startsWith('seethrough_') && Boolean(this.seeThroughDemoMeta);
    if (res && !showingSeeThroughDemo) {
      this.drawPerceptionCanvas(res.perception);
      // Direct drag-to-calibrate guide lines on Step 3 preview canvas!
      const pCanvas = document.getElementById('perception-canvas') as HTMLCanvasElement | null;
      if (pCanvas) {
        let dragTarget: 'eye' | 'chin' | 'waist' | null = null;
        pCanvas.style.cursor = 'ns-resize';
        const getNormY = (ev: PointerEvent): number => {
          const rect = pCanvas.getBoundingClientRect();
          return clamp((ev.clientY - rect.top) / Math.max(1, rect.height), 0.04, 0.90);
        };
        pCanvas.addEventListener('pointerdown', (ev) => {
          if (!this.customLandmarks) return;
          const ny = getNormY(ev);
          const dEye = Math.abs(ny - this.customLandmarks.eyeL[1]);
          const dChin = Math.abs(ny - this.customLandmarks.chinY);
          const dWaist = Math.abs(ny - this.customLandmarks.waistY);
          dragTarget = dEye <= dChin && dEye <= dWaist ? 'eye' : dChin <= dWaist ? 'chin' : 'waist';
          pCanvas.setPointerCapture(ev.pointerId);
        });
        pCanvas.addEventListener('pointermove', (ev) => {
          if (!dragTarget || !this.customLandmarks) return;
          const ny = getNormY(ev);
          if (dragTarget === 'eye') {
            this.customLandmarks.eyeL[1] = ny;
            this.customLandmarks.eyeR[1] = ny;
            this.customLandmarks.mouth[1] = Math.min(this.customLandmarks.chinY - 0.01, ny + this.customLandmarks.headHalfWidth * 0.55);
            const sl = el.querySelector('#sl-eye-y') as HTMLInputElement | null;
            const lb = el.querySelector('#val-eye-y');
            if (sl) sl.value = String(ny);
            if (lb) lb.textContent = `${Math.round(ny * 100)}%`;
          } else if (dragTarget === 'chin') {
            this.customLandmarks.chinY = ny;
            const sl = el.querySelector('#sl-chin-y') as HTMLInputElement | null;
            const lb = el.querySelector('#val-chin-y');
            if (sl) sl.value = String(ny);
            if (lb) lb.textContent = `${Math.round(ny * 100)}%`;
          } else {
            this.customLandmarks.waistY = ny;
            const sl = el.querySelector('#sl-waist-y') as HTMLInputElement | null;
            const lb = el.querySelector('#val-waist-y');
            if (sl) sl.value = String(ny);
            if (lb) lb.textContent = `${Math.round(ny * 100)}%`;
          }
          this.drawPerceptionCanvas(res.perception);
        });
        const stopDrag = () => { dragTarget = null; };
        pCanvas.addEventListener('pointerup', stopDrag);
        pCanvas.addEventListener('pointercancel', stopDrag);
      }
      el.querySelectorAll<HTMLButtonElement>('[data-pview]').forEach((b) => {
        b.addEventListener('click', () => {
          this.perceptionView = b.dataset.pview as PerceptionView;
          this.renderSidebar();
        });
      });
      el.querySelector('#sl-eye-y')?.addEventListener('input', (e) => {
        if (!this.customLandmarks) return;
        const val = Number((e.currentTarget as HTMLInputElement).value);
        this.customLandmarks.eyeL[1] = val;
        this.customLandmarks.eyeR[1] = val;
        this.customLandmarks.mouth[1] = val + this.customLandmarks.headHalfWidth * 0.55;
        const lbl = el.querySelector('#val-eye-y');
        if (lbl) lbl.textContent = `${Math.round(val * 100)}%`;
        this.drawPerceptionCanvas(res.perception);
      });
      el.querySelector('#sl-chin-y')?.addEventListener('input', (e) => {
        if (!this.customLandmarks) return;
        const val = Number((e.currentTarget as HTMLInputElement).value);
        this.customLandmarks.chinY = val;
        const lbl = el.querySelector('#val-chin-y');
        if (lbl) lbl.textContent = `${Math.round(val * 100)}%`;
        this.drawPerceptionCanvas(res.perception);
      });
      el.querySelector('#sl-waist-y')?.addEventListener('input', (e) => {
        if (!this.customLandmarks) return;
        const val = Number((e.currentTarget as HTMLInputElement).value);
        this.customLandmarks.waistY = val;
        const lbl = el.querySelector('#val-waist-y');
        if (lbl) lbl.textContent = `${Math.round(val * 100)}%`;
        this.drawPerceptionCanvas(res.perception);
      });
      el.querySelector('#btn-redecompose')?.addEventListener('click', async () => {
        if (this.sourceImage && this.customLandmarks) {
          const isSample = this.sourceImage.name.includes('lumia-concept');
          const overrides = isSample
            ? await this.loadOfficialSampleOverrides(this.sourceImage.width, this.sourceImage.height)
            : undefined;
          await executePipeline(
            this.sourceImage,
            this.customLandmarks,
            overrides,
            undefined,
            isSample ? 'layered-auto' : this.uploadRigMode
          );
        }
      });
      el.querySelector('#btn-send-to-stage')?.addEventListener('click', () => {
        this.switchBundle(res.bundle);
        this.activeTab = 'stage';
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-tab') === 'stage');
        });
        this.speechBubbleText = `「${res.bundle.name}」已送入实时舞台！可移动鼠标测试转头、点击抓拽裙摆发丝，或在「拆层与导出」下载标准分层 PSD。`;
        this.bubbleTextEl.textContent = this.speechBubbleText;
        this.renderSidebar();
      });
    }
  }

  private syncBgmUi(): void {
    if (!this.bgmQuickBtn) return;
    this.bgmQuickBtn.classList.toggle('active', this.bgm.isPlaying);
    this.bgmQuickBtn.textContent = this.bgm.isPlaying ? '♪ 音乐：开' : '♪ 音乐：关';
  }

  private drawPerceptionCanvas(p: PerceptionMaps): void {
    const c = document.getElementById('perception-canvas') as HTMLCanvasElement | null;
    if (!c) return;
    c.width = p.width;
    c.height = p.height;
    const ctx = c.getContext('2d')!;
    const buf =
      this.perceptionView === 'cutout'
        ? p.cutoutRgba
        : this.perceptionView === 'depth'
        ? p.depthRgba
        : this.perceptionView === 'normal'
        ? p.normalRgba
        : this.perceptionView === 'clay'
        ? p.clayRgba
        : p.metalnessRgba;
    ctx.putImageData(rgbaToImageData(buf, p.width, p.height), 0, 0);

    // Draw live landmark calibration overlay so users immediately spot eye/chin/waist alignment before rigging!
    const lm = this.customLandmarks ?? this.pipelineResult?.landmarks;
    if (lm) {
      const lw = Math.max(2, Math.round(p.width * 0.004));
      const rDot = Math.max(5, Math.round(p.width * 0.014));
      const eyeY = ((lm.eyeL[1] + lm.eyeR[1]) * 0.5) * p.height;
      ctx.save();
      ctx.lineWidth = lw;
      // Eye line + dots (cyan)
      ctx.strokeStyle = 'rgba(72, 232, 255, 0.92)';
      ctx.beginPath();
      ctx.moveTo(0, eyeY);
      ctx.lineTo(p.width, eyeY);
      ctx.stroke();
      for (const [ex, ey] of [lm.eyeL, lm.eyeR]) {
        ctx.beginPath();
        ctx.arc(ex * p.width, ey * p.height, rDot, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Chin & mouth (coral)
      ctx.strokeStyle = 'rgba(255, 118, 128, 0.9)';
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(p.width * 0.25, lm.chinY * p.height);
      ctx.lineTo(p.width * 0.75, lm.chinY * p.height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(lm.mouth[0] * p.width, lm.mouth[1] * p.height, rDot * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 118, 128, 0.9)';
      ctx.fill();
      // Waist line (amber)
      ctx.strokeStyle = 'rgba(255, 198, 72, 0.92)';
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(0, lm.waistY * p.height);
      ctx.lineTo(p.width, lm.waistY * p.height);
      ctx.stroke();
      ctx.restore();
    }
  }

  private renderPhysicsTab(): void {
    const el = this.sidebarBodyEl;
    const mat = this.physics.material;
    const pins = this.physics.pins;
    const activePin = pins.find((p) => p.id === this.selectedPinId) ?? pins[0];
    el.innerHTML = buildPhysicsPanelHtml(
      { physics: this.physics, params: this.params },
      mat,
      pins,
      activePin
    );

    el.querySelector('#chk-keep-pin')!.addEventListener('change', (e) => {
      this.physics.keepOnRelease = (e.currentTarget as HTMLInputElement).checked;
    });
    el.querySelector('#chk-show-pins')!.addEventListener('change', (e) => {
      this.physics.showPins = (e.currentTarget as HTMLInputElement).checked;
    });
    el.querySelector('#sel-pin')!.addEventListener('change', (e) => {
      this.selectedPinId = (e.currentTarget as HTMLSelectElement).value;
      this.renderSidebar();
    });
    el.querySelector('#sl-pin-depth')!.addEventListener('input', (e) => {
      if (activePin) {
        activePin.depthOffset = Number((e.currentTarget as HTMLInputElement).value);
      }
    });
    el.querySelector('#btn-del-pin')!.addEventListener('click', () => {
      if (activePin) {
        this.physics.removePin(activePin.id);
        this.selectedPinId = '';
        this.renderSidebar();
      }
    });
    el.querySelector('#btn-clear-pins')!.addEventListener('click', () => {
      this.physics.clearAllPins();
      this.selectedPinId = '';
      this.renderSidebar();
    });
    el.querySelector('#btn-reset-phys')!.addEventListener('click', () => {
      this.physics.resetShape();
      this.renderSidebar();
    });

    el.querySelectorAll<HTMLButtonElement>('[data-mat]').forEach((b) => {
      b.addEventListener('click', () => {
        this.physics.setMaterialPreset(b.dataset.mat as MaterialPresetId);
        this.renderSidebar();
      });
    });

    const bindMatSlider = (id: string, valId: string, key: keyof typeof MATERIAL_PRESETS['standard']) => {
      (el.querySelector(id) as HTMLInputElement).addEventListener('input', (e) => {
        const val = Number((e.currentTarget as HTMLInputElement).value);
        this.physics.material[key] = val as never;
        this.physics.material.preset = 'custom';
        el.querySelector(valId)!.textContent = String(val);
      });
    };
    bindMatSlider('#sl-stiff', '#v-stiff', 'stiffness');
    bindMatSlider('#sl-mass', '#v-mass', 'mass');
    bindMatSlider('#sl-flex', '#v-flex', 'flexibility');
    bindMatSlider('#sl-damp', '#v-damp', 'damping');

    el.querySelectorAll<HTMLButtonElement>('[data-wind]').forEach((b) => {
      b.addEventListener('click', () => {
        this.params.windStrength = Number(b.dataset.wind);
        this.renderSidebar();
      });
    });
    el.querySelector('#btn-spin-tab')!.addEventListener('click', () => this.physics.triggerSingleTurn());
    el.querySelector('#sl-wind')!.addEventListener('input', (e) => {
      this.params.windStrength = Number((e.currentTarget as HTMLInputElement).value);
      const lw = el.querySelector('#val-wind');
      if (lw) lw.textContent = `${Math.round(this.params.windStrength * 100)}%`;
    });
    el.querySelector('#sl-wind-ang')!.addEventListener('input', (e) => {
      this.params.windAngleDeg = Number((e.currentTarget as HTMLInputElement).value);
    });
    el.querySelector('#sl-spin-rpm')!.addEventListener('input', (e) => {
      this.params.skirtSpinSpeed = Number((e.currentTarget as HTMLInputElement).value);
    });

    el.querySelector('#btn-clay-tab')!.addEventListener('click', () => {
      this.params.whiteClayMode = !this.params.whiteClayMode;
      this.syncTopFloatingButtons();
      this.renderSidebar();
    });
    el.querySelector('#btn-wire-tab')!.addEventListener('click', () => {
      this.params.showMeshWireframe = !this.params.showMeshWireframe;
      this.syncTopFloatingButtons();
      this.renderSidebar();
    });
    el.querySelector('#btn-ortho-tab')!.addEventListener('click', () => {
      this.params.orthoMode = !this.params.orthoMode;
      this.renderSidebar();
    });
    el.querySelector('#btn-skel-tab')!.addEventListener('click', () => {
      this.params.showSkeleton = !this.params.showSkeleton;
      this.syncTopFloatingButtons();
      this.renderSidebar();
    });
  }

  private renderExportTab(): void {
    const el = this.sidebarBodyEl;
    const layers = this.activeBundle.layers
      .filter((l) => l.renderMode !== 'live-only')
      .sort((a, b) => b.zOrder - a.zOrder);
    el.innerHTML = buildExportPanelHtml(
      {
        params: this.params,
        soloBackdrop: this.soloBackdrop,
        vtsBridge: this.vtsBridge,
        vtsStatusText: this.vtsStatusText,
        mediaRecorder: this.mediaRecorder,
      },
      layers
    );

    const slExplode = el.querySelector('#sl-explode') as HTMLInputElement;
    slExplode.addEventListener('input', () => {
      this.params.explodeAmount = Number(slExplode.value);
      el.querySelector('#val-explode')!.textContent = `${Math.round(this.params.explodeAmount * 100)}%`;
    });

    const slHairOpacity = el.querySelector('#sl-gopacity-hair') as HTMLInputElement;
    slHairOpacity.addEventListener('input', () => {
      const val = Number(slHairOpacity.value);
      this.params.groupOpacity = { ...(this.params.groupOpacity ?? {}), hair: val };
      el.querySelector('#val-gopacity-hair')!.textContent = `${Math.round(val * 100)}%`;
    });

    el.querySelectorAll<HTMLButtonElement>('[data-solo]').forEach((b) => {
      b.addEventListener('click', () => {
        this.params.layerSolo = b.dataset.solo as LayerGroupId;
        this.params.singleLayerSoloId = null;
        this.renderSidebar();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-backdrop]').forEach((b) => {
      b.addEventListener('click', () => {
        this.soloBackdrop = b.dataset.backdrop as 'stage' | 'light' | 'chroma';
        this.applyViewportClasses();
        this.renderSidebar();
      });
    });

    el.querySelector('#btn-exit-single-solo')?.addEventListener('click', () => {
      this.params.singleLayerSoloId = null;
      this.renderSidebar();
    });

    el.querySelectorAll<HTMLElement>('[data-single-solo]').forEach((row) => {
      row.addEventListener('click', () => {
        const lid = row.dataset.singleSolo ?? null;
        this.params.singleLayerSoloId = this.params.singleLayerSoloId === lid ? null : lid;
        this.renderSidebar();
      });
    });

    el.querySelector('#btn-export-psd')!.addEventListener('click', () => {
      const psdBytes = encodePsd({
        width: this.activeBundle.width,
        height: this.activeBundle.height,
        layers: bundleToPsdLayers(this.activeBundle),
      });
      const blob = new Blob([psdBytes as Uint8Array<ArrayBuffer>], {
        type: 'application/octet-stream',
      });
      downloadBlob(blob, `${this.activeBundle.id}_cubism_layers.psd`);
      this.bubbleTextEl.textContent = `已生成标准分层 PSD（${(psdBytes.byteLength / 1024).toFixed(0)} KB），可直接拖入 Photoshop 或 Live2D Cubism Editor！`;
    });

    el.querySelector('#btn-export-bundle')!.addEventListener('click', () => {
      const portable = {
        schema: 'lumia-l2d-bundle/v1',
        id: this.activeBundle.id,
        name: this.activeBundle.name,
        width: this.activeBundle.width,
        height: this.activeBundle.height,
        physicsChains: this.activeBundle.physicsChains,
        layers: this.activeBundle.layers.map((l) => ({
          id: l.id,
          name: l.name,
          psdGroup: l.psdGroup,
          role: l.role,
          zOrder: l.zOrder,
          depthBias: l.depthBias,
          pivot: l.pivot,
          meshGrid: l.meshGrid,
          clipTo: l.clipTo,
          physicsChainId: l.physicsChainId,
        })),
      };
      const blob = new Blob([JSON.stringify(portable, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `${this.activeBundle.id}.l2d.json`);
    });

    el.querySelector('#btn-export-physics3')!.addEventListener('click', () => {
      const json = buildCubismPhysics3Json(this.activeBundle);
      downloadBlob(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), `${this.activeBundle.id}.physics3.json`);
      this.bubbleTextEl.textContent = `已导出 Live2D Cubism Physics3 映射（${this.activeBundle.physicsChains.length} 条物理摆链）。`;
    });

    el.querySelector('#btn-export-model3')!.addEventListener('click', () => {
      const json = buildCubismModel3Manifest(this.activeBundle);
      downloadBlob(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), `${this.activeBundle.id}.model3.json`);
      this.bubbleTextEl.textContent = '已导出参考 model3.json 清单（请使用 Cubism Editor 导出正式 .moc3）。';
    });

    el.querySelector('#btn-export-inochi')!.addEventListener('click', () => {
      const json = buildInochi2DManifest(this.activeBundle);
      downloadBlob(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), `${this.activeBundle.id}.inx.json`);
      this.bubbleTextEl.textContent = '已导出 Inochi2D 开放标准 .inx.json 节点清单。';
    });

    el.querySelector('#btn-export-png')!.addEventListener('click', () => {
      this.stageCanvas.toBlob((blob) => {
        if (blob) downloadBlob(blob, `${this.activeBundle.id}_transparent.png`);
      }, 'image/png');
    });

    el.querySelector('#btn-record-webm')!.addEventListener('click', () => {
      if (this.mediaRecorder) {
        this.mediaRecorder.stop();
        return;
      }
      if (typeof MediaRecorder === 'undefined' || typeof this.stageCanvas.captureStream !== 'function') {
        this.bubbleTextEl.textContent = '当前浏览器不支持 Canvas MediaRecorder WebM 录制。';
        return;
      }
      const stream = this.stageCanvas.captureStream(30);
      const mimeTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
      const chosenMime = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      try {
        const rec = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime, videoBitsPerSecond: 6_000_000 }) : new MediaRecorder(stream);
        this.recordedChunks = [];
        this.recordingStartMs = performance.now();
        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) this.recordedChunks.push(ev.data);
        };
        rec.onstop = () => {
          if (this.recordingTimer !== null) {
            clearInterval(this.recordingTimer);
            this.recordingTimer = null;
          }
          const blob = new Blob(this.recordedChunks, { type: chosenMime || 'video/webm' });
          this.recordedChunks = [];
          this.mediaRecorder = null;
          if (blob.size > 0) {
            downloadBlob(blob, `${this.activeBundle.id}_stage.webm`);
            this.bubbleTextEl.textContent = `已保存 WebM 视频（${(blob.size / 1024 / 1024).toFixed(2)} MB），可直接拖入 OBS 使用！`;
          }
          this.renderSidebar();
        };
        rec.start(250);
        this.mediaRecorder = rec;
        this.recordingTimer = window.setInterval(() => {
          const btn = document.getElementById('btn-record-webm');
          if (btn && this.mediaRecorder) {
            const sec = ((performance.now() - this.recordingStartMs) / 1000).toFixed(1);
            btn.textContent = `停止并保存 WebM (${sec}s)`;
          }
        }, 250);
        this.renderSidebar();
      } catch (err) {
        this.mediaRecorder = null;
        this.bubbleTextEl.textContent = `录制启动失败：${(err as Error).message}`;
      }
    });

    el.querySelector('#btn-vts-connect')!.addEventListener('click', () => {
      if (this.vtsBridge.currentState === 'connected' || this.vtsBridge.currentState === 'connecting' || this.vtsBridge.currentState === 'awaiting-auth') {
        this.vtsBridge.disconnect();
      } else {
        this.vtsBridge.connect();
      }
      this.renderSidebar();
    });
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new LumiaStudioApp(appRoot);
}
