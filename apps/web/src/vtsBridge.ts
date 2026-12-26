import type { AvatarParams } from '@lumia/core-engine';

const TOKEN_STORAGE_KEY = 'lancheng_vts_auth_token_v1';

export type VtsBridgeState = 'disconnected' | 'connecting' | 'awaiting-auth' | 'connected' | 'error';

/**
 * Opt-in VTube Studio public WebSocket API bridge (default ws://localhost:8001).
 * Never connects automatically — only connects when the user clicks "连接 VTube Studio".
 * Supports bidirectional parameter sync once approved inside VTube Studio.
 */
export class VTubeStudioBridge {
  private ws: WebSocket | null = null;
  private state: VtsBridgeState = 'disconnected';
  private lastError = '';
  private token: string | null = null;
  private reqCounter = 0;
  private onStateChange?: (state: VtsBridgeState, detail: string) => void;

  constructor(onStateChange?: (state: VtsBridgeState, detail: string) => void) {
    this.onStateChange = onStateChange;
    try {
      this.token = localStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
      this.token = null;
    }
  }

  get currentState(): VtsBridgeState {
    return this.state;
  }

  get errorDetail(): string {
    return this.lastError;
  }

  private setState(next: VtsBridgeState, detail = ''): void {
    this.state = next;
    this.lastError = detail;
    this.onStateChange?.(next, detail);
  }

  connect(url = 'ws://localhost:8001'): void {
    this.disconnect();
    this.setState('connecting', `正在连接 ${url} ...`);
    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        if (this.token) {
          this.sendAuth(this.token);
        } else {
          this.requestToken();
        }
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            messageType?: string;
            data?: { authenticationToken?: string; authenticated?: boolean; reason?: string };
          };
          if (msg.messageType === 'AuthenticationTokenResponse') {
            const tok = msg.data?.authenticationToken;
            if (tok) {
              this.token = tok;
              try {
                localStorage.setItem(TOKEN_STORAGE_KEY, tok);
              } catch {
                // ignore storage limits
              }
              this.sendAuth(tok);
            } else {
              this.setState('error', msg.data?.reason ?? 'VTS 未授权令牌');
            }
          } else if (msg.messageType === 'AuthenticationResponse') {
            if (msg.data?.authenticated) {
              this.setState('connected', '已连接 VTube Studio（可实时推送面部参数）');
            } else {
              this.token = null;
              try {
                localStorage.removeItem(TOKEN_STORAGE_KEY);
              } catch {
                // ignore
              }
              this.setState('error', msg.data?.reason ?? '鉴权被拒绝，请重新授权');
            }
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        this.setState('error', '无法连接到本机 VTube Studio（请确认已开启插件 API，端口 8001）');
      };

      ws.onclose = () => {
        if (this.state !== 'error') {
          this.setState('disconnected', '已断开 VTube Studio 连接');
        }
        this.ws = null;
      };
    } catch (err) {
      this.setState('error', (err as Error).message);
    }
  }

  private requestToken(): void {
    this.setState('awaiting-auth', '请在 VTube Studio 弹窗中点击「Allow」授权连接');
    this.send({
      apiName: 'VTubeStudioPublicAPI',
      apiVersion: '1.0',
      requestID: `tok_${++this.reqCounter}`,
      messageType: 'AuthenticationTokenRequest',
      data: {
        pluginName: 'Lancheng Live2D Studio',
        pluginDeveloper: 'Lancheng Open Source',
      },
    });
  }

  private sendAuth(token: string): void {
    this.send({
      apiName: 'VTubeStudioPublicAPI',
      apiVersion: '1.0',
      requestID: `auth_${++this.reqCounter}`,
      messageType: 'AuthenticationRequest',
      data: {
        pluginName: 'Lancheng Live2D Studio',
        pluginDeveloper: 'Lancheng Open Source',
        authenticationToken: token,
      },
    });
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(payload));
  }

  pushParams(params: AvatarParams): void {
    if (this.state !== 'connected' || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.send({
      apiName: 'VTubeStudioPublicAPI',
      apiVersion: '1.0',
      requestID: `inj_${++this.reqCounter}`,
      messageType: 'InjectParameterDataRequest',
      data: {
        mode: 'set',
        parameterValues: [
          { id: 'FaceAngleX', value: Number((params.headX * 30).toFixed(2)) },
          { id: 'FaceAngleY', value: Number((params.headY * 30).toFixed(2)) },
          { id: 'FaceAngleZ', value: Number((params.headZ * 30).toFixed(2)) },
          { id: 'EyeOpenLeft', value: Number(params.eyeOpenL.toFixed(3)) },
          { id: 'EyeOpenRight', value: Number(params.eyeOpenR.toFixed(3)) },
          { id: 'EyeRightX', value: Number(params.eyeBallX.toFixed(3)) },
          { id: 'EyeRightY', value: Number(params.eyeBallY.toFixed(3)) },
          { id: 'MouthOpen', value: Number(params.mouthOpen.toFixed(3)) },
          { id: 'MouthSmile', value: Number(((params.mouthForm + 1) * 0.5).toFixed(3)) },
        ],
      },
    });
  }

  disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setState('disconnected', '');
  }
}
