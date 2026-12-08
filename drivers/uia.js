/**
 * Windows 原生 UI Automation 驱动封装（调用 drivers/uia_helper.ps1）
 * 亮点：
 * - 精准定位底部 Edit 控件输入，不用盲点坐标
 * - 读取回复通过 UIA 控件树增量 diff（只抓发送后新增的文本块，彻底过滤历史记录与按钮文字）
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { getResolvedApps, getUiaDefaults } = require('./registry');

const HELPER_PS1 = path.join(__dirname, 'uia_helper.ps1');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function runPs(args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', HELPER_PS1, ...args],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('UIA 命令超时'));
    }, timeoutMs);

    child.stdout.on('data', (d) => (out += d.toString('utf8')));
    child.stderr.on('data', (d) => (err += d.toString('utf8')));
    child.on('close', () => {
      clearTimeout(timer);
      const trimmed = out.trim();
      const idx = trimmed.indexOf('{');
      if (idx === -1) return reject(new Error(err.trim() || 'UIA 无有效输出'));
      try {
        resolve(JSON.parse(trimmed.slice(idx)));
      } catch (e) {
        reject(new Error(`UIA JSON 解析失败: ${e.message}`));
      }
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/**
 * 扫描桌面上正在运行的已知 AI 软件窗口
 */
async function scanDesktopWindows() {
  try {
    const apps = getResolvedApps();
    const res = await runPs(['-Action', 'scan'], 8000);
    const matched = {};
    for (const win of res.windows || []) {
      const pname = String(win.processName || '').toLowerCase();
      const title = String(win.title || '').toLowerCase();
      for (const [id, cfg] of Object.entries(apps)) {
        if (id === 'antigravity' || id === 'ollama' || matched[id]) continue;
        const pHit = (cfg.processNames || []).some((p) => pname === p || pname.includes(p));
        const tHit = (cfg.titlePatterns || []).some((t) => title.includes(t));
        if (pHit || tHit) {
          matched[id] = {
            providerId: id,
            hwnd: win.hwnd,
            pid: win.pid,
            processName: win.processName,
            title: win.title,
          };
        }
      }
    }
    return matched;
  } catch {
    return {};
  }
}

/**
 * 导出当前已识别桌面窗口的 UIA 控件树诊断信息（便于客户端升级后零代码更新 adapters.json）
 */
async function dumpWindowControlTree(winInfo) {
  if (!winInfo || !winInfo.hwnd) {
    return { ok: false, error: '目标窗口未运行或无有效句柄' };
  }
  const uiaDefaults = getUiaDefaults();
  const maxNodes = Number(uiaDefaults.maxDiagnosticNodes || 350);
  return runPs(
    ['-Action', 'dump_tree', '-Hwnd', String(winInfo.hwnd), '-MaxNodes', String(maxNodes)],
    18000
  );
}

async function focusDesktopWindow(hwnd) {
  if (!hwnd) return false;
  try {
    await runPs(['-Action', 'focus', '-Hwnd', String(hwnd)], 5000);
    return true;
  } catch {
    return false;
  }
}

/**
 * 从前后两次 UIA 文本控件树快照中精准提取新增的 AI 回复文本
 */
function extractNewReply(beforeBlocks, afterBlocks, sentPrompt) {
  const beforeSet = new Set(beforeBlocks || []);
  const promptHead = String(sentPrompt || '').trim().slice(0, 60);
  const UI_NOISE = /^(复制|拷贝|重试|重新生成|点赞|踩|分享|编辑|发送|停止|新建对话|copy|retry|regenerate|edit|send|stop|share)$/i;

  const added = [];
  for (const b of afterBlocks || []) {
    if (beforeSet.has(b)) continue;
    const clean = String(b || '').trim();
    if (!clean || clean.length < 2) continue;
    if (UI_NOISE.test(clean)) continue;
    // 跳过刚发出去的用户自己这段 Prompt
    if (promptHead && clean.startsWith(promptHead)) continue;
    added.push(clean);
  }
  return added.join('\n\n').trim();
}

async function sendViaUIA(winInfo, promptText, { onStream, signal, timeoutMs = 150000 } = {}) {
  const hwndStr = String(winInfo.hwnd);

  // 1. 发送前控件树快照
  const beforeRes = await runPs(['-Action', 'snapshot', '-Hwnd', hwndStr], 12000);
  const beforeBlocks = beforeRes.blocks || [];

  // 2. 写入临时 prompt 文件并发送
  const tmpFile = path.join(os.tmpdir(), `aihub_prompt_${Date.now()}.txt`);
  fs.writeFileSync(tmpFile, String(promptText || ''), 'utf-8');
  try {
    const sendRes = await runPs(['-Action', 'send', '-Hwnd', hwndStr, '-PromptFile', tmpFile], 15000);
    if (!sendRes.ok) {
      const err = new Error(sendRes.error || 'UIA 定位输入框失败');
      err.code = 'NEED_USER_ACTION';
      throw err;
    }
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  // 3. 后台轮询 UIA 控件树增量（不需要再抢焦点！）
  const start = Date.now();
  let lastReply = '';
  let lastChange = Date.now();

  await sleep(1800);

  while (Date.now() - start < timeoutMs) {
    if (signal && signal.aborted) {
      const e = new Error('已跳过当前步骤');
      e.code = 'ABORTED';
      throw e;
    }

    let snap;
    try {
      snap = await runPs(['-Action', 'snapshot', '-Hwnd', hwndStr], 12000);
    } catch {
      await sleep(1200);
      continue;
    }

    const reply = extractNewReply(beforeBlocks, snap.blocks || [], promptText);
    if (reply && reply !== lastReply) {
      lastReply = reply;
      lastChange = Date.now();
      if (onStream) onStream(lastReply);
    }

    // 已有有效新增回复且连续稳定 3 秒视为说完
    if (lastReply.length >= 4 && Date.now() - lastChange >= 3000) {
      return lastReply;
    }

    if (!lastReply && Date.now() - start > 24000) {
      const err = new Error(`桌面窗口「${winInfo.title}」超过 24 秒未检测到新增回复（可能输入框未提交或未登录），请切到该软件查看。`);
      err.code = 'NEED_USER_ACTION';
      throw err;
    }

    await sleep(1100);
  }

  if (lastReply) return lastReply;
  throw new Error(`桌面窗口「${winInfo.title}」等待回复超时`);
}

module.exports = { scanDesktopWindows, focusDesktopWindow, dumpWindowControlTree, sendViaUIA };
