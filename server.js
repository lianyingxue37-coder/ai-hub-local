/**
 * 多 AI 本地桌面协作中枢服务器（零外部依赖、低内存、直连桌面 .exe 软件 + CLI + Antigravity）
 * 地址：http://127.0.0.1:18765
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { PROVIDERS_META } = require('./engine/prompts');
const { DiscussionStore } = require('./engine/store');
const { SettingsStore } = require('./engine/settings');
const { CollaborationOrchestrator } = require('./engine/orchestrator');
const { DesktopDriverManager } = require('./drivers/manager');
const { getResolvedApps } = require('./drivers/registry');
const { HubGuard } = require('./aegis/hub_guard');
const {
  TOKEN_FILE,
  loadOrCreateHubToken,
  isAllowedHost,
  getAllowedOrigin,
  verifyRequestAuth,
} = require('./aegis/auth');

const PORT = Number(process.env.AI_HUB_PORT || 18765);
const HOST = '127.0.0.1';
const HUB_TOKEN = loadOrCreateHubToken();
const ROOT_DIR = __dirname;
const WEB_DIR = path.join(ROOT_DIR, 'web');
const BRIDGE_DIR = path.join(ROOT_DIR, 'bridge');
fs.mkdirSync(BRIDGE_DIR, { recursive: true });

const PENDING_FILE = path.join(BRIDGE_DIR, 'pending.json');
const PROMPT_MD_FILE = path.join(BRIDGE_DIR, 'TO_ANTIGRAVITY.md');
const REPLY_FILE = path.join(BRIDGE_DIR, 'reply.json');

const store = new DiscussionStore(ROOT_DIR);
const settingsStore = new SettingsStore(ROOT_DIR);
const desktopManager = new DesktopDriverManager(settingsStore);

// ─── SSE 客户端广播 ───────────────────────────────────────
const sseClients = new Set();

function broadcast(eventObj) {
  const payload = `data: ${JSON.stringify(eventObj)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

// ─── 可选浏览器扩展通道（作为补充） ──────────────────────
let extensionLastSeen = 0;
let detectedExtTabs = {};
const commandQueue = [];
const pollWaiters = new Set();
const activeExtJobs = new Map();

function isExtensionOnline() {
  return Date.now() - extensionLastSeen < 25000;
}

function enqueueExtensionCommand(cmd) {
  commandQueue.push(cmd);
  if (pollWaiters.size === 0) return;
  const cmds = commandQueue.splice(0, commandQueue.length);
  for (const waiter of pollWaiters) {
    clearTimeout(waiter.timer);
    pollWaiters.delete(waiter);
    sendJson(waiter.res, 200, { ok: true, commands: cmds });
    return;
  }
}

// ─── 统一状态快照 ─────────────────────────────────────────
function getStatusSnapshot() {
  const extOnline = isExtensionOnline();
  const bridgeInfo = {
    port: PORT,
    promptFile: PROMPT_MD_FILE,
    replyFile: REPLY_FILE,
    hasPending: Boolean(agPendingTask),
  };

  const providers = {};
  const currentApps = desktopManager.getApps();
  for (const id of Object.keys(currentApps)) {
    providers[id] = desktopManager.resolveProviderState(id, detectedExtTabs[id], extOnline, bridgeInfo);
  }

  return {
    desktopSummary: desktopManager.getSummary(),
    extensionOnline: extOnline,
    providers,
    settings: settingsStore.get(),
    aegis: hubGuard ? hubGuard.getDashboardState() : null,
    mcpStdioPath: path.join(ROOT_DIR, 'mcp-stdio.js'),
    tokenFile: TOKEN_FILE,
    bridge: bridgeInfo,
    engine: orchestrator.getSnapshot(),
  };
}

// ─── Antigravity 本地双向信箱 ─────────────────────────────
let agPendingTask = null;
let agPendingResolve = null;

function clearAgPending() {
  agPendingTask = null;
  agPendingResolve = null;
  try {
    if (fs.existsSync(PENDING_FILE)) fs.unlinkSync(PENDING_FILE);
    if (fs.existsSync(REPLY_FILE)) fs.unlinkSync(REPLY_FILE);
  } catch {}
}

function submitAgReply(content) {
  if (!agPendingResolve) return false;
  const resolve = agPendingResolve;
  clearAgPending();
  resolve(String(content || '').trim());
  broadcast({
    type: 'engine:notice',
    level: 'success',
    message: '🟣 已收到 Antigravity 的回复，自动推进下一棒！',
  });
  return true;
}

function waitForAntigravity(promptText, { msgId, signal }) {
  const taskObj = {
    id: `ag_${Date.now()}`,
    msgId,
    createdAt: Date.now(),
    prompt: promptText,
    replyEndpoint: `http://${HOST}:${PORT}/api/antigravity/reply`,
    replyFile: REPLY_FILE,
    promptFile: PROMPT_MD_FILE,
  };
  agPendingTask = taskObj;

  try {
    if (fs.existsSync(REPLY_FILE)) fs.unlinkSync(REPLY_FILE);
  } catch {}
  fs.writeFileSync(PENDING_FILE, JSON.stringify(taskObj, null, 2), 'utf-8');
  fs.writeFileSync(
    PROMPT_MD_FILE,
    `# 🟣 来自本地多 AI 协作中枢的待办任务\n\n> 时间：${new Date().toLocaleString('zh-CN')}\n> 回复后请直接写入 \`${REPLY_FILE}\`（\`{"content": "你的完整回答"}\`），或携带 \`Authorization: Bearer <~/.aegis/hub_token>\` POST 至 \`${taskObj.replyEndpoint}\`\n\n---\n\n${promptText}\n`,
    'utf-8'
  );

  broadcast({ type: 'antigravity:waiting', msgId, task: taskObj });

  return new Promise((resolve, reject) => {
    agPendingResolve = resolve;
    const watcher = setInterval(() => {
      if (!agPendingResolve) {
        clearInterval(watcher);
        return;
      }
      if (fs.existsSync(REPLY_FILE)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(REPLY_FILE, 'utf-8'));
          const text = String(parsed.content || parsed.reply || '').trim();
          if (text) {
            clearInterval(watcher);
            submitAgReply(text);
          }
        } catch {}
      }
    }, 600);

    if (signal) {
      const onAbort = () => {
        clearInterval(watcher);
        clearAgPending();
        const err = new Error('已取消等待 Antigravity');
        err.code = 'ABORTED';
        reject(err);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

// ─── 浏览器扩展备选调用 ───────────────────────────────────
function invokeViaExtension(providerId, tab, promptText, { signal, onStream }) {
  const jobId = `job_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      activeExtJobs.delete(jobId);
      const err = new Error(`${providerId} 浏览器标签等待回复超时`);
      err.code = 'NEED_USER_ACTION';
      reject(err);
    }, 185000);

    activeExtJobs.set(jobId, { resolve, reject, onStream, timer, providerId });

    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        activeExtJobs.delete(jobId);
        enqueueExtensionCommand({ type: 'cancel_job', jobId, providerId, tabId: tab.tabId });
        const err = new Error('已取消当前步骤');
        err.code = 'ABORTED';
        reject(err);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    enqueueExtensionCommand({ type: 'send_prompt', jobId, providerId, tabId: tab.tabId, prompt: promptText });
  });
}

// ─── 统一路由调用入口 ─────────────────────────────────────
async function invokeProvider(providerId, promptText, { msgId, signal, onStream }) {
  if (providerId === 'antigravity') {
    return waitForAntigravity(promptText, { msgId, signal });
  }

  // 优先走本地桌面软件驱动（CLI -> CDP -> Windows 原生 UIA 窗口）
  const resolved = desktopManager.resolveProviderState(
    providerId,
    detectedExtTabs[providerId],
    isExtensionOnline()
  );

  if (resolved && ['cli', 'cdp', 'uia'].includes(resolved.channel)) {
    return desktopManager.sendPrompt(providerId, promptText, { onStream, signal });
  }

  // 若本地桌面软件未开但浏览器扩展有该标签页，平滑兼容
  if (resolved && resolved.channel === 'extension' && detectedExtTabs[providerId]) {
    return invokeViaExtension(providerId, detectedExtTabs[providerId], promptText, { signal, onStream });
  }

  // 最后做一次即时扫描再尝试本地桌面软件
  await desktopManager.scanAll();
  broadcast({ type: 'status:snapshot', snapshot: getStatusSnapshot() });
  return desktopManager.sendPrompt(providerId, promptText, { onStream, signal });
}

const orchestrator = new CollaborationOrchestrator({
  invokeProvider,
  submitManualBridgeReply: submitAgReply,
  store,
  emit: broadcast,
});

const hubGuard = new HubGuard({
  settingsStore,
  invokeProvider,
  getReadyProviders: () => {
    const extOn = isExtensionOnline();
    return Object.keys(desktopManager.getApps()).filter((id) => {
      const st = desktopManager.resolveProviderState(id, detectedExtTabs[id], extOn);
      return st && st.status === 'ready';
    });
  },
  orchestrator,
  emit: broadcast,
});

// ─── HTTP 工具 ────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function buildCorsHeaders(req) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  };
  const allowedOrigin = getAllowedOrigin(req?.headers?.origin, PORT);
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Hub-Token';
  }
  return headers;
}

function sendJson(res, status, data, req = null) {
  if (res.writableEnded) return;
  const effectiveReq = req || res.__req || null;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...buildCorsHeaders(effectiveReq),
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) {
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, relPath) {
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(WEB_DIR, safePath);
  if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

function serveIndexHtml(res) {
  const fullPath = path.join(WEB_DIR, 'index.html');
  if (!fs.existsSync(fullPath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const rawHtml = fs.readFileSync(fullPath, 'utf8');
  const metaTag = `<meta name="ai-hub-token" content="${HUB_TOKEN}" />`;
  const html = rawHtml.includes('name="ai-hub-token"')
    ? rawHtml
    : rawHtml.replace('<head>', `<head>\n  ${metaTag}`);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Set-Cookie': `ai_hub_session=${HUB_TOKEN}; HttpOnly; SameSite=Strict; Path=/`,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(html);
}

// ─── HTTP 路由（零信任鉴权 + 防 DNS Rebinding + 禁通配符 CORS） ───
const server = http.createServer(async (req, res) => {
  // 1. 严格校验 Host 头，阻断 DNS Rebinding 攻击
  if (!isAllowedHost(req.headers.host, PORT)) {
    return sendJson(res, 403, { ok: false, error: 'Forbidden: Invalid Host header (DNS Rebinding protection)' }, req);
  }

  // 2. 严格校验 Origin 头（若存在，仅放行本地同源或已安装浏览器扩展，拒绝任意跨站网页）
  if (req.headers.origin && !getAllowedOrigin(req.headers.origin, PORT)) {
    return sendJson(res, 403, { ok: false, error: 'Forbidden: Cross-origin request blocked' }, req);
  }

  res.__req = req;
  const pathname = new URL(req.url, `http://${HOST}:${PORT}`).pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, buildCorsHeaders(req));
    res.end();
    return;
  }

  try {
    // 静态页面资源（index.html 动态注入同源鉴权 Token 与 HttpOnly SameSite=Strict Cookie）
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) return serveIndexHtml(res);
    if (req.method === 'GET' && (pathname === '/styles.css' || pathname === '/app.js')) return serveStatic(res, pathname.slice(1));
    if (req.method === 'GET' && (pathname === '/glass/liquid-glass.css' || pathname === '/glass/liquid-glass.js' || pathname === '/site/glass/liquid-glass.css' || pathname === '/site/glass/liquid-glass.js')) {
      const fname = path.basename(pathname);
      const glassFile = path.join(ROOT_DIR, 'glass', fname);
      if (fs.existsSync(glassFile)) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(glassFile)] || 'application/octet-stream' });
        fs.createReadStream(glassFile).pipe(res);
        return;
      }
    }
    if (req.method === 'GET' && (pathname === '/site' || pathname === '/site/')) {
      const siteFile = path.join(ROOT_DIR, 'docs', 'index.html');
      if (fs.existsSync(siteFile)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(siteFile).pipe(res);
        return;
      }
    }

    // EventSource 与文件导出允许使用 SameSite=Strict HttpOnly Cookie 或 Bearer Token
    const cookieAllowedRoute =
      req.method === 'GET' &&
      (pathname === '/api/events' || /^\/api\/discussions\/[a-zA-Z0-9_-]+\/export(?:-html)?$/.test(pathname));

    if (!verifyRequestAuth(req, HUB_TOKEN, { allowCookie: cookieAllowedRoute })) {
      return sendJson(
        res,
        401,
        { ok: false, error: 'Unauthorized: Missing or invalid Authorization Bearer hub_token (~/.aegis/hub_token)' },
        req
      );
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
        ...buildCorsHeaders(req),
      });
      res.write(`data: ${JSON.stringify({ type: 'init', snapshot: getStatusSnapshot() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      return sendJson(res, 200, getStatusSnapshot());
    }

    // ─── 标准 MCP Server 端点 (HTTP JSON-RPC 2.0) ────────
    if (req.method === 'POST' && pathname === '/mcp') {
      const rpc = await readJsonBody(req);
      const reply = await hubGuard.handleMcpRpc(rpc);
      if (!reply) {
        res.writeHead(204);
        res.end();
        return;
      }
      return sendJson(res, 200, reply);
    }

    // ─── Aegis-MCP 安全护栏与快照回滚接口 ───────────────
    if (req.method === 'GET' && pathname === '/api/aegis/state') {
      return sendJson(res, 200, { ok: true, aegis: hubGuard.getDashboardState() });
    }
    if (req.method === 'POST' && pathname === '/api/aegis/license') {
      const { key, apiBase } = await readJsonBody(req);
      const license = await hubGuard.activateLicense(key, apiBase);
      return sendJson(res, 200, { ok: true, license, aegis: hubGuard.getDashboardState() });
    }
    if (req.method === 'POST' && pathname === '/api/aegis/config') {
      const state = hubGuard.updateGuardConfig(await readJsonBody(req));
      return sendJson(res, 200, { ok: true, aegis: state });
    }
    if (req.method === 'POST' && pathname === '/api/aegis/approve') {
      const { approvalId, approved } = await readJsonBody(req);
      const ok = hubGuard.resolveApproval(approvalId, Boolean(approved));
      return sendJson(res, 200, { ok, aegis: hubGuard.getDashboardState() });
    }
    if (req.method === 'POST' && pathname === '/api/aegis/inspect') {
      const { toolName, args, enableSemantic, waitApproval } = await readJsonBody(req);
      const result = await hubGuard.inspectAndGuard(toolName || 'shell.exec', args || '', {
        enableSemantic,
        forceSemantic: Boolean(enableSemantic),
        waitApproval: waitApproval !== false,
        captureSnapshot: false,
      });
      return sendJson(res, 200, { ok: true, result, aegis: hubGuard.getDashboardState() });
    }
    if (req.method === 'POST' && pathname === '/api/aegis/demo-snapshot') {
      const sandboxDir = path.join(ROOT_DIR, 'data', 'sandbox');
      fs.mkdirSync(sandboxDir, { recursive: true });
      const demoFile = path.join(sandboxDir, 'demo-config.json');
      if (!fs.existsSync(demoFile)) {
        fs.writeFileSync(demoFile, JSON.stringify({ env: 'production', safeMode: true, version: 1 }, null, 2), 'utf8');
      }
      const prevRoot = hubGuard.getWorkspaceRoot();
      hubGuard.updateGuardConfig({ snapshotRoot: sandboxDir });
      const snapId = hubGuard.snapshots.captureFile(sandboxDir, 'demo-config.json', 'aegis_guarded_write');
      fs.writeFileSync(demoFile, JSON.stringify({ env: 'MODIFIED_BY_AI_AGENT', safeMode: false, touchedAt: new Date().toISOString() }, null, 2), 'utf8');
      hubGuard.audit.write({ tool: 'aegis_guarded_write', decision: 'allow', snapshotId: snapId, file: 'demo-config.json' });
      if (prevRoot && prevRoot !== process.cwd()) {
        // 保留演练目录以便立即测试一键回滚
      }
      const currentContent = fs.readFileSync(demoFile, 'utf8');
      broadcast({ type: 'aegis:state', aegis: hubGuard.getDashboardState() });
      return sendJson(res, 200, { ok: true, snapshotId: snapId, demoFile, currentContent, aegis: hubGuard.getDashboardState() });
    }
    if (req.method === 'POST' && pathname === '/api/aegis/rollback') {
      const { snapshotId } = await readJsonBody(req);
      const restored = hubGuard.rollbackSnapshot(snapshotId);
      let preview = '';
      try { preview = fs.readFileSync(restored.restoredFile, 'utf8').slice(0, 500); } catch {}
      return sendJson(res, 200, { ok: true, restored, preview, aegis: hubGuard.getDashboardState() });
    }

    // ─── 用户设置接口 ────────────────────────────────────
    if (req.method === 'GET' && pathname === '/api/settings') {
      return sendJson(res, 200, { ok: true, settings: settingsStore.get(), apps: desktopManager.getApps() });
    }
    if (req.method === 'POST' && pathname === '/api/settings') {
      const updated = settingsStore.update(await readJsonBody(req));
      broadcast({ type: 'status:snapshot', snapshot: getStatusSnapshot() });
      return sendJson(res, 200, { ok: true, settings: updated, apps: desktopManager.getApps() });
    }

    // ─── 本地桌面软件控制接口 ────────────────────────────
    if (req.method === 'POST' && pathname === '/api/desktop/scan') {
      await desktopManager.scanAll();
      const snap = getStatusSnapshot();
      broadcast({ type: 'status:snapshot', snapshot: snap });
      return sendJson(res, 200, { ok: true, snapshot: snap });
    }

    if (req.method === 'POST' && pathname === '/api/desktop/focus') {
      const { providerId } = await readJsonBody(req);
      const ok = await desktopManager.focusWindow(providerId);
      if (!ok && isExtensionOnline() && detectedExtTabs[providerId]) {
        enqueueExtensionCommand({ type: 'focus_tab', providerId, tabId: detectedExtTabs[providerId].tabId });
        return sendJson(res, 200, { ok: true, via: 'extension' }, req);
      }
      return sendJson(res, 200, { ok, cdpCmd: desktopManager.getCdpLaunchCommand(providerId) }, req);
    }

    if (req.method === 'POST' && pathname === '/api/desktop/diagnose') {
      const { providerId } = await readJsonBody(req);
      const report = await desktopManager.diagnoseWindowTree(providerId || '');
      return sendJson(res, 200, { ok: true, report }, req);
    }

    // ─── 可选扩展通道接口 ────────────────────────────────
    if (req.method === 'POST' && pathname === '/api/ext/heartbeat') {
      const body = await readJsonBody(req);
      extensionLastSeen = Date.now();
      const next = {};
      for (const t of body.tabs || []) {
        if (t && t.providerId && PROVIDERS_META[t.providerId]) next[t.providerId] = { ...t, updatedAt: Date.now() };
      }
      detectedExtTabs = next;
      broadcast({ type: 'status:snapshot', snapshot: getStatusSnapshot() });
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/ext/poll') {
      extensionLastSeen = Date.now();
      if (commandQueue.length > 0) return sendJson(res, 200, { ok: true, commands: commandQueue.splice(0, commandQueue.length) });
      const waiter = { res, timer: null };
      waiter.timer = setTimeout(() => {
        pollWaiters.delete(waiter);
        sendJson(res, 200, { ok: true, commands: [] });
      }, 20000);
      pollWaiters.add(waiter);
      req.on('close', () => {
        clearTimeout(waiter.timer);
        pollWaiters.delete(waiter);
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/ext/stream') {
      const { jobId, content } = await readJsonBody(req);
      const job = activeExtJobs.get(jobId);
      if (job && job.onStream) job.onStream(String(content || ''));
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/ext/result') {
      const { jobId, ok, content, error, code } = await readJsonBody(req);
      const job = activeExtJobs.get(jobId);
      if (job) {
        clearTimeout(job.timer);
        activeExtJobs.delete(jobId);
        if (ok) job.resolve(String(content || '').trim());
        else {
          const err = new Error(error || '扩展执行失败');
          err.code = code || 'NEED_USER_ACTION';
          job.reject(err);
        }
      }
      return sendJson(res, 200, { ok: true });
    }

    // ─── Antigravity 本地桥接接口 ────────────────────────
    if (req.method === 'GET' && pathname === '/api/antigravity/pending') {
      return sendJson(res, 200, { ok: true, pending: agPendingTask, promptFile: PROMPT_MD_FILE, replyFile: REPLY_FILE });
    }
    if (req.method === 'POST' && pathname === '/api/antigravity/reply') {
      const body = await readJsonBody(req);
      const text = String(body.content || body.reply || '').trim();
      if (!text) return sendJson(res, 400, { ok: false, error: 'content 不能为空' });
      return sendJson(res, 200, { ok: submitAgReply(text) });
    }

    // ─── 协作控制接口 ────────────────────────────────────
    if (req.method === 'POST' && pathname === '/api/collab/start') {
      return sendJson(res, 200, { ok: true, discussion: await orchestrator.startSession(await readJsonBody(req)) });
    }
    if (req.method === 'POST' && pathname === '/api/collab/followup') {
      return sendJson(res, 200, { ok: true, discussion: await orchestrator.sendFollowUp(await readJsonBody(req)) });
    }
    if (req.method === 'POST' && pathname === '/api/collab/pause') {
      orchestrator.pause();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/collab/resume') {
      return sendJson(res, 200, { ok: orchestrator.resume(await readJsonBody(req)) });
    }
    if (req.method === 'POST' && pathname === '/api/collab/skip') {
      return sendJson(res, 200, { ok: orchestrator.skip() });
    }
    if (req.method === 'POST' && pathname === '/api/collab/stop') {
      orchestrator.stop();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/collab/step-mode') {
      const { stepByStep } = await readJsonBody(req);
      orchestrator.setStepMode(Boolean(stepByStep));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/collab/manual-reply') {
      return sendJson(res, 200, { ok: orchestrator.manualSubmitReply(await readJsonBody(req)) });
    }
    if (req.method === 'POST' && pathname === '/api/pin') {
      const updated = orchestrator.pinInsight(await readJsonBody(req));
      return sendJson(res, 200, { ok: Boolean(updated), discussion: updated });
    }

    // ─── 历史记录 ────────────────────────────────────────
    if (req.method === 'GET' && pathname === '/api/discussions') {
      return sendJson(res, 200, { discussions: store.list() });
    }
    if (req.method === 'DELETE' && pathname === '/api/discussions') {
      return sendJson(res, 200, { ok: true, deleted: store.clearAll() });
    }
    const discMatch = pathname.match(/^\/api\/discussions\/([a-zA-Z0-9_-]+)(\/export(?:-html)?)?$/);
    if (discMatch) {
      const id = discMatch[1];
      if (req.method === 'GET' && discMatch[2] === '/export') {
        const md = store.toMarkdown(id);
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${id}.md"`,
        });
        res.end(md);
        return;
      }
      if (req.method === 'GET' && discMatch[2] === '/export-html') {
        const html = store.toHtml(id);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="${id}.html"`,
        });
        res.end(html);
        return;
      }
      if (req.method === 'GET') {
        const d = store.get(id);
        return sendJson(res, d ? 200 : 404, d ? { ok: true, discussion: d } : { ok: false });
      }
      if (req.method === 'DELETE') {
        return sendJson(res, 200, { ok: store.delete(id) });
      }
    }

    sendJson(res, 404, { ok: false, error: 'Route not found' });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

// 启动时自动扫描一次本机桌面 AI 软件
server.listen(PORT, HOST, async () => {
  console.log('====================================================');
  console.log('🚀 多 AI 本地桌面协作中枢已启动（零信任鉴权 · 低内存版）');
  console.log(`🌐 控制台: http://${HOST}:${PORT}`);
  console.log(`🔐 本地鉴权密钥已就绪: ${TOKEN_FILE}`);
  await hubGuard.init();
  const summary = await desktopManager.scanAll();
  const winNames = Object.values(desktopManager.uiaWindows).map((w) => `${w.providerId}(${w.title})`).join(', ') || '无';
  console.log(`🖥️ 扫描完成: CLI=${summary.cliCount}, CDP=${summary.cdpCount}, 桌面窗口(UIA)=${summary.uiaCount}`);
  console.log(`🪟 识别到的桌面窗口: ${winNames}`);
  console.log('====================================================');
  broadcast({ type: 'status:snapshot', snapshot: getStatusSnapshot() });
});

// 保活 SSE，不高频扫描以节省 CPU 和内存
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 20000);
