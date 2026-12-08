#!/usr/bin/env node
'use strict';

/**
 * AI Hub Local × Aegis-MCP 标准 Stdio MCP 桥接器（零依赖）
 * 用法（供 Claude Desktop / Cursor / Windsurf / Antigravity MCP 配置直接挂载）：
 *   node mcp-stdio.js
 *
 * 自动将 Stdio 的 JSON-RPC 2.0 消息转发至本地运行中的 AI Hub + Aegis 中枢 (http://127.0.0.1:18765/mcp)
 */

const http = require('http');

const HUB_HOST = '127.0.0.1';
const HUB_PORT = Number(process.env.AI_HUB_PORT || 18765);

function forwardToHub(payload) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: HUB_HOST,
        port: HUB_PORT,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 245000,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if (!data.trim()) return resolve(null);
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve({
              jsonrpc: '2.0',
              id: payload?.id ?? null,
              error: { code: -32603, message: 'Invalid JSON from AI Hub Local' },
            });
          }
        });
      }
    );
    req.on('error', () => {
      resolve({
        jsonrpc: '2.0',
        id: payload?.id ?? null,
        error: {
          code: -32003,
          message: `AI Hub Local 未启动，请先运行 start.bat (http://${HUB_HOST}:${HUB_PORT})`,
        },
      });
    });
    req.write(body);
    req.end();
  });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      const reply = await forwardToHub(msg);
      if (reply) {
        process.stdout.write(JSON.stringify(reply) + '\n');
      }
    } catch {
      // 忽略非 JSON 杂行
    }
  }
});
