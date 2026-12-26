#!/usr/bin/env node
/**
 * Zero-dependency stdio JSON-RPC MCP Server for Lancheng Live2D Studio.
 * Lets AI coding agents (Claude Code / Codex / Antigravity) inspect studio
 * architecture, check local Kokoro TTS & GPU worker readiness, and generate
 * reference export manifests without proprietary Cubism SDK dependencies.
 */
import readline from 'node:readline';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function probeHttpJson(port, urlPath) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', timeout: 1000 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c.toString('utf8'); });
      res.on('end', () => {
        try {
          resolve({ online: res.statusCode === 200, status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ online: res.statusCode === 200, status: res.statusCode, body: data.slice(0, 200) });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ online: false }); });
    req.on('error', () => resolve({ online: false }));
    req.end();
  });
}

const TOOLS = [
  {
    name: 'studio_status',
    description: 'Check local Lancheng Live2D Studio assets, Kokoro TTS sidecar (127.0.0.1:8788), GPU worker (127.0.0.1:8787), and preview server (localhost:4173).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_sample_plates',
    description: 'List built-in 2K reference plates and MediaPipe local assets bundled in apps/web/public.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_rig_exports_spec',
    description: 'Return supported open export formats and compliance notes for Live2D Cubism, VTube Studio, and Inochi2D.',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(name) {
  if (name === 'studio_status') {
    const [kokoro, gpuWorker, preview] = await Promise.all([
      probeHttpJson(8788, '/health'),
      probeHttpJson(8787, '/api/health'),
      probeHttpJson(4173, '/__tts/status'),
    ]);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ root: ROOT, kokoro, gpuWorker, preview }, null, 2),
      }],
    };
  }
  if (name === 'list_sample_plates') {
    const platesDir = path.join(ROOT, 'apps/web/public/samples/lumia-plates');
    const mediapipeDir = path.join(ROOT, 'apps/web/public/mediapipe');
    const plates = fs.existsSync(platesDir) ? fs.readdirSync(platesDir) : [];
    const mediapipe = fs.existsSync(mediapipeDir) ? fs.readdirSync(mediapipeDir) : [];
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ plates, mediapipe }, null, 2),
      }],
    };
  }
  if (name === 'read_rig_exports_spec') {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          formats: [
            { id: 'psd', ext: '.psd', note: 'Standard 8BPS grouped PSD with Unicode names, clipping, and blend modes (norm/mul /lddg/scrn).' },
            { id: 'physics3', ext: '.physics3.json', note: 'Live2D Cubism Physics3 spring-pendulum reference mapping.' },
            { id: 'model3', ext: '.model3.json', note: 'Reference manifest pairing PSD + physics3.json (official .moc3 exported via Cubism Editor).' },
            { id: 'inochi2d', ext: '.inx.json', note: 'Open Inochi2D-compatible node/part hierarchy manifest.' },
            { id: 'webm', ext: '.webm', note: 'Transparent-capable WebM canvas capture for OBS overlays.' },
          ],
          vtsBridge: 'ws://localhost:8001 (opt-in user-initiated VTube Studio public WebSocket API)',
        }, null, 2),
      }],
    };
  }
  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'lancheng-live2d-mcp', version: '0.1.0' },
      },
    }) + '\n');
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: TOOLS } }) + '\n');
    return;
  }
  if (method === 'tools/call') {
    try {
      const result = await callTool(params?.name);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      }) + '\n');
    }
    return;
  }
  if (id !== undefined) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    }) + '\n');
  }
});
