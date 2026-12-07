/**
 * 本地官方 CLI 驱动（如字节官方 豆包 CLI: doubao -p -）
 * 完全后台静默管道通信，不抢鼠标键盘、零窗口切换、支持流式输出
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
        detail: loggedIn ? '豆包 CLI 已登录（后台直连）' : '豆包 CLI 未登录（可先运行 doubao login 或改用桌面窗口）',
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

    // 通过 stdin 写入完整多行 Prompt，避免命令行转义问题
    child.stdin.write(String(promptText || ''));
    child.stdin.end();
  });
}

module.exports = { checkDoubaoCli, sendViaDoubaoCli };
