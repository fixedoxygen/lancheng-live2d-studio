import { defineConfig, type Plugin } from 'vite';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

const KOKORO_HOST = '127.0.0.1';
const KOKORO_PORT = 8788;

function probeKokoroHealth(): Promise<{ ok: boolean; engine?: string; license?: string; defaultVoice?: string; zhFemales?: string[] }> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: KOKORO_HOST, port: KOKORO_PORT, path: '/health', method: 'GET', timeout: 1200 },
      (r) => {
        let data = '';
        r.on('data', (c: Buffer) => { data += c.toString('utf8'); });
        r.on('end', () => {
          if (r.statusCode !== 200) { resolve({ ok: false }); return; }
          try {
            const parsed = JSON.parse(data) as { ok?: boolean; engine?: string; license?: string; defaultVoice?: string; zhFemales?: string[] };
            resolve({ ok: Boolean(parsed.ok), ...parsed });
          } catch {
            resolve({ ok: false });
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
    req.on('error', () => resolve({ ok: false }));
    req.end();
  });
}

function requestKokoroTts(
  payload: { text: string; voice?: string; speed?: number; includeVisemes?: boolean }
): Promise<{ contentType: string; body: Buffer; voice: string; engine: string } | null> {
  return new Promise((resolve) => {
    const bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        host: KOKORO_HOST,
        port: KOKORO_PORT,
        path: '/tts',
        method: 'POST',
        timeout: 15000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(bodyBuf.length),
        },
      },
      (r) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => {
          if (r.statusCode !== 200) { resolve(null); return; }
          const ct = String(r.headers['content-type'] ?? '');
          const raw = Buffer.concat(chunks);
          if (ct.includes('application/json')) {
            try {
              const parsed = JSON.parse(raw.toString('utf8')) as { voice?: string; engine?: string; audioBase64?: string };
              if (!parsed.audioBase64 || parsed.audioBase64.length < 1024) { resolve(null); return; }
              resolve({
                contentType: 'application/json; charset=utf-8',
                body: raw,
                voice: String(parsed.voice ?? payload.voice ?? 'zf_017'),
                engine: String(parsed.engine ?? 'kokoro-v1.1-zh'),
              });
              return;
            } catch {
              resolve(null);
              return;
            }
          }
          if (!ct.includes('audio/wav') || raw.length <= 2048) { resolve(null); return; }
          resolve({
            contentType: 'audio/wav',
            body: raw,
            voice: String(r.headers['x-tts-voice'] ?? payload.voice ?? 'zf_017'),
            engine: String(r.headers['x-tts-engine'] ?? 'kokoro-v1.1-zh'),
          });
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.write(bodyBuf);
    req.end();
  });
}

function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const host = hostHeader.split(':')[0].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function handleLocalTts(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const urlPath = (req.url ?? '').split('?')[0];
  if (urlPath !== '/__tts' && urlPath !== '/__tts/status') {
    next();
    return;
  }
  if (!isLoopbackHost(req.headers.host)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'loopback-only' }));
    return;
  }
  if (urlPath === '/__tts/status') {
    void probeKokoroHealth().then((info) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({
        kokoroOnline: info.ok,
        engine: info.ok ? (info.engine ?? 'kokoro-v1.1-zh') : (process.platform === 'darwin' ? 'macos-say' : 'browser'),
        license: info.ok ? (info.license ?? 'Apache-2.0') : 'system',
        defaultVoice: info.defaultVoice ?? 'zf_017',
        zhFemales: info.zhFemales ?? [],
      }));
    });
    return;
  }
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end();
    return;
  }

  let body = '';
  req.on('data', (chunk: Buffer) => {
    body += chunk.toString('utf8');
    if (body.length > 8192) req.destroy();
  });
  req.on('end', () => {
    let text = '';
    let voice: string | undefined;
    let speed: number | undefined;
    let includeVisemes = false;
    try {
      const parsed = JSON.parse(body) as { text?: unknown; voice?: unknown; speed?: unknown; includeVisemes?: unknown };
      text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, 350) : '';
      voice = typeof parsed.voice === 'string' && /^z[fm]_\d{3}$/.test(parsed.voice) ? parsed.voice : undefined;
      includeVisemes = parsed.includeVisemes === true;
      if (typeof parsed.speed === 'number' && Number.isFinite(parsed.speed)) {
        speed = Math.max(0.75, Math.min(1.35, parsed.speed));
      }
    } catch {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'invalid-json' }));
      return;
    }
    if (!text) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'empty-text' }));
      return;
    }

    // 1. Prefer local offline Kokoro-82M v1.1-zh (Apache-2.0) when sidecar is running on 127.0.0.1:8788
    void requestKokoroTts({ text, voice, speed, includeVisemes }).then((kokoroRes) => {
      if (kokoroRes) {
        res.statusCode = 200;
        res.setHeader('Content-Type', kokoroRes.contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-TTS-Engine', kokoroRes.engine);
        res.setHeader('X-TTS-Voice', kokoroRes.voice);
        res.end(kokoroRes.body);
        return;
      }

      // 2. Fallback to macOS system `say` (Tingting / Samantha) when Kokoro sidecar is stopped
      if (process.platform !== 'darwin') {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'tts-unavailable' }));
        return;
      }

      const isZh = /[\u4e00-\u9fa5]/.test(text);
      const sysVoice = isZh ? 'Tingting' : 'Samantha';
      const tmpWav = path.join(os.tmpdir(), `lancheng_tts_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.wav`);

      execFile(
        '/usr/bin/say',
        ['-v', sysVoice, '-o', tmpWav, '--data-format=LEI16@22050', '--', text],
        { timeout: 12000 },
        (err) => {
          try {
            if (err || !fs.existsSync(tmpWav)) {
              res.statusCode = 503;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: 'say-failed' }));
              return;
            }
            const wavBuf = fs.readFileSync(tmpWav);
            if (wavBuf.length <= 4600) {
              res.statusCode = 503;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: 'empty-audio', size: wavBuf.length }));
              return;
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', 'audio/wav');
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-TTS-Engine', 'macos-say');
            res.setHeader('X-TTS-Voice', sysVoice);
            res.end(wavBuf);
          } finally {
            try {
              if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
            } catch {
              // ignore cleanup errors
            }
          }
        }
      );
    });
  });
}

function localOfflineTtsPlugin(): Plugin {
  return {
    name: 'lancheng-local-offline-tts',
    configureServer(server) {
      server.middlewares.use(handleLocalTts);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleLocalTts);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [localOfflineTtsPlugin()],
  resolve: {
    alias: {
      '@lumia/core-engine': path.resolve(__dirname, '../../packages/core-engine/src/index.ts'),
      '@lumia/psd-exporter': path.resolve(__dirname, '../../packages/psd-exporter/src/index.ts'),
      '@lumia/ai-pipeline': path.resolve(__dirname, '../../packages/ai-pipeline/src/index.ts'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
