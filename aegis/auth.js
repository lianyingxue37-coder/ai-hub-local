'use strict';

/**
 * 本地 127.0.0.1 零信任鉴权与防 DNS Rebinding / CSRF 守卫
 * 1. 启动时在 ~/.aegis/hub_token 原子生成 256-bit 随机 Token（0o600 仅当前用户可读）
 * 2. 严格校验 Host 头必须为 127.0.0.1:<port> 或 localhost:<port>，阻断 DNS Rebinding
 * 3. 严禁 Access-Control-Allow-Origin: *；仅允许同源 127.0.0.1 / localhost
 * 4. 所有写接口、/mcp、/api/settings、/api/aegis/*、/api/collab/*、/api/desktop/* 强制校验 Authorization: Bearer <token>
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const AEGIS_HOME = process.env.AEGIS_HOME || path.join(os.homedir(), '.aegis');
const TOKEN_FILE = path.join(AEGIS_HOME, 'hub_token');

function restrictWindowsAcl(filePath) {
  if (process.platform !== 'win32') return;
  const user = process.env.USERNAME;
  if (!user) return;
  try {
    // 移除继承权限并仅授予当前登录用户完全控制权
    execFileSync('icacls.exe', [filePath, '/inheritance:r', '/grant:r', `${user}:F`], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 3000,
    });
  } catch {
    // 某些受限沙箱环境可能禁用 icacls，退回 0o600 文件模式
  }
}

function loadOrCreateHubToken() {
  fs.mkdirSync(AEGIS_HOME, { recursive: true, mode: 0o700 });
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(existing)) {
        return existing;
      }
    }
  } catch {}

  const token = crypto.randomBytes(32).toString('hex');
  const tmp = `${TOKEN_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
  fs.renameSync(tmp, TOKEN_FILE);
  restrictWindowsAcl(TOKEN_FILE);
  return token;
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function isAllowedHost(hostHeader, port) {
  const h = String(hostHeader || '').trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

function getAllowedOrigin(originHeader, port) {
  if (!originHeader) return null;
  const o = String(originHeader).trim().toLowerCase();
  if (o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`) {
    return originHeader;
  }
  // 允许用户已安装的本地桥接浏览器扩展（仍必须通过 Authorization: Bearer <hub_token> 校验）
  if (o.startsWith('chrome-extension://')) {
    return originHeader;
  }
  return null;
}

function extractBearerToken(req) {
  const auth = String(req.headers['authorization'] || '');
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  if (req.headers['x-hub-token']) {
    return String(req.headers['x-hub-token']).trim();
  }
  return '';
}

/**
 * 校验 API 请求授权：
 * - 写操作 / 敏感端点 (requireHeader=true) 必须携带 Authorization: Bearer <token> 或 X-Hub-Token 头（杜绝跨站表单/图片 CSRF）
 * - EventSource / 文件下载 (allowCookie=true) 允许通过 SameSite=Strict HttpOnly Cookie 鉴权
 */
function verifyRequestAuth(req, expectedToken, { allowCookie = false } = {}) {
  const headerToken = extractBearerToken(req);
  if (headerToken && timingSafeEqualStr(headerToken, expectedToken)) {
    return true;
  }
  if (allowCookie) {
    const cookies = parseCookies(req.headers.cookie || '');
    if (cookies.ai_hub_session && timingSafeEqualStr(cookies.ai_hub_session, expectedToken)) {
      return true;
    }
  }
  return false;
}

module.exports = {
  AEGIS_HOME,
  TOKEN_FILE,
  loadOrCreateHubToken,
  isAllowedHost,
  getAllowedOrigin,
  verifyRequestAuth,
};
