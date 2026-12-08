/**
 * 本地官方 CLI / 本地引擎驱动（★ 主力推荐零窗口通道）
 * 1. 字节官方 豆包 CLI: doubao -p -
 * 2. 本地 Ollama 引擎: http://127.0.0.1:11434/api/chat 流式直连
 * 完全后台静默管道/本地回环通信，不抢鼠标键盘、零窗口切换、支持流式输出
 */
const { spawn } = require('child_process');
const fs = require('fs');

function stripAnsi(str) {
  return String(str || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

/**
 * 检查 doubao CLI 是否存在并已登录
 */
function checkDoubaoCli(cliPath) {
  return new Promise((resolve) => {
    if (!cliPath || !fs.existsSync(cliPath)) {
      return resolve({ available: false, detail: '未安装豆包 CLI' });
    }
    const child = spawn('cmd.exe', ['/c', cliPath, 'auth', 'status'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({ available: false, detail: '豆包 CLI 状态检测超时' });
    }, 4500);

    child.stdout.on('data', (d) => (out += d.toString('utf8')));
    child.stderr.on('data', (d) => (out += d.toString('utf8')));
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = stripAnsi(out).trim();
      const loggedIn = code === 0 && !/未登录|not logged|login required|expired/i.test(text);
      resolve({
        available: loggedIn,
        installed: true,
        detail: loggedIn ? '★ 主力 · 豆包 CLI 已登录（后台零窗口）' : '豆包 CLI 未登录（可运行 doubao login）',
      });
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ available: false, detail: '无法执行豆包 CLI' });
    });
  });
}

/**
 * 通过 `doubao -p -` 管道传入完整提示词并流式回收回复
 */
function sendViaDoubaoCli(cliPath, promptText, { onStream, signal, timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('cmd.exe', ['/c', cliPath, '-p', '-'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('豆包 CLI 响应超时'));
    }, timeoutMs);

    const onAbort = () => {
      clearTimeout(timer);
      try { child.kill(); } catch {}
      const e = new Error('已取消豆包 CLI 调用');
      e.code = 'ABORTED';
      reject(e);
    };

    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      if (onStream) onStream(stripAnsi(stdoutBuf).trim());
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const cleanOut = stripAnsi(stdoutBuf).trim();
      const cleanErr = stripAnsi(stderrBuf).trim();
      if (code === 0 && cleanOut) {
        resolve(cleanOut);
      } else {
        const err = new Error(cleanErr || cleanOut || `豆包 CLI 退出码 ${code}`);
        err.code = 'NEED_USER_ACTION';
        reject(err);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.stdin.write(String(promptText || ''));
    child.stdin.end();
  });
}

/**
 * 探测本机 Ollama (http://127.0.0.1:11434) 服务与已安装模型
 */
async function checkOllama(endpoint = 'http://127.0.0.1:11434', cliPath = '') {
  const base = String(endpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const res = await fetch(`${base}/api/tags`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return { available: false, detail: 'Ollama 服务未就绪' };
    const data = await res.json();
    const models = Array.isArray(data.models) ? data.models.map((m) => m.name).filter(Boolean) : [];
    if (models.length === 0) {
      return {
        available: false,
        installed: true,
        detail: 'Ollama 已启动，但尚未拉取模型（可运行 ollama pull qwen2.5:7b）',
      };
    }
    return {
      available: true,
      installed: true,
      model: models[0],
      models,
      endpoint: base,
      detail: `★ 主力 · Ollama 本地直连 (${models[0]})`,
    };
  } catch {
    const binExists = Boolean(cliPath && fs.existsSync(cliPath));
    return {
      available: false,
      installed: binExists,
      detail: binExists ? '已安装 Ollama（运行 ollama serve 并 pull 模型即刻零窗口接管）' : '未启动本地 Ollama (127.0.0.1:11434)',
    };
  }
}

/**
 * 通过 Ollama 本地 HTTP 流式接口调用模型（零窗口、零网络外发）
 */
async function sendViaOllama(ollamaStatus, promptText, { onStream, signal, timeoutMs = 180000 } = {}) {
  const base = ollamaStatus?.endpoint || 'http://127.0.0.1:11434';
  const model = ollamaStatus?.model;
  if (!model) {
    const err = new Error('Ollama 当前无可用本地模型，请先执行 ollama pull 拉取模型');
    err.code = 'NEED_USER_ACTION';
    throw err;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: true,
        messages: [{ role: 'user', content: String(promptText || '') }],
      }),
      signal: ctrl.signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`Ollama HTTP ${res.status}`);
    }

    const decoder = new TextDecoder('utf-8');
    let fullText = '';
    let lineBuf = '';

    for await (const chunk of res.body) {
      lineBuf += decoder.decode(chunk, { stream: true });
      const lines = lineBuf.split('\n');
      lineBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed);
          if (obj.message && obj.message.content) {
            fullText += obj.message.content;
            if (onStream) onStream(fullText.trim());
          }
        } catch {}
      }
    }

    if (lineBuf.trim()) {
      try {
        const obj = JSON.parse(lineBuf.trim());
        if (obj.message && obj.message.content) fullText += obj.message.content;
      } catch {}
    }

    const out = fullText.trim();
    if (!out) throw new Error('Ollama 返回空回复');
    return out;
  } catch (err) {
    if (signal && signal.aborted) {
      const e = new Error('已取消 Ollama 调用');
      e.code = 'ABORTED';
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

module.exports = { checkDoubaoCli, sendViaDoubaoCli, checkOllama, sendViaOllama };
