#!/usr/bin/env node
'use strict';

/**
 * AI Hub Local × Aegis-MCP 标准 Stdio MCP 桥接器（自动读取 ~/.aegis/hub_token 携带 Bearer 鉴权）
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HUB_HOST = '127.0.0.1';
const HUB_PORT = Number(process.env.AI_HUB_PORT || 18765);
const AEGIS_HOME = process.env.AEGIS_HOME || path.join(os.homedir(), '.aegis');
const TOKEN_FILE = path.join(AEGIS_HOME, 'hub_token');

function readLocalHubToken() {
  if (process.env.AI_HUB_TOKEN) return process.env.AI_HUB_TOKEN.trim();
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

function forwardToHub(payload) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const token = readLocalHubToken();
    const req = http.request(
      {
        hostname: HUB_HOST,
        port: HUB_PORT,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: `${HUB_HOST}:${HUB_PORT}`,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
              error: { code: -32603, message: `Invalid response from AI Hub (HTTP ${res.statusCode})` },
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
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    } catch {}
  }
});
