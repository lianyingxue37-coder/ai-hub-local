/**
 * 零依赖原生 CDP (Chrome DevTools Protocol) 桌面软件驱动
 * 使用 Node.js 内置 fetch + 全局 WebSocket，直接后台静默操控以 --remote-debugging-port 启动的 Electron 桌面 AI 客户端
 * 特点：
 * - 复用原客户端登录态（零重登）
 * - 使用 CDP Input.insertText 精准输入，不抢鼠标键盘、不碰剪贴板
 * - 支持多个桌面 .exe 软件真正后台并行生成
 */

const DOM_ADAPTERS = {
  chatgpt: {
    input: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'textarea[data-id="root"]', 'textarea'],
    sendButton: ['button[data-testid="send-button"]', 'button[aria-label="Send prompt"]', 'button[aria-label*="发送"]'],
    stopButton: ['button[data-testid="stop-button"]', 'button[aria-label="Stop streaming"]', 'button[aria-label*="停止"]'],
    assistantMessages: ['[data-message-author-role="assistant"] .markdown', '[data-message-author-role="assistant"]'],
  },
  claude: {
    input: ['div.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][data-placeholder]', 'textarea'],
    sendButton: ['button[aria-label="Send message"]', 'button[aria-label="Send Message"]', 'button[aria-label*="发送"]'],
    stopButton: ['button[aria-label="Stop response"]', 'button[aria-label="Stop Response"]', 'button[aria-label*="停止"]'],
    assistantMessages: ['[data-is-streaming] .font-claude-response', '.font-claude-response', '.font-claude-message'],
  },
  gemini: {
    input: ['rich-textarea div.ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'textarea'],
    sendButton: ['button.send-button', 'button[aria-label="Send message"]', 'button[aria-label*="发送"]'],
    stopButton: ['button[aria-label="Stop response"]', 'button[aria-label*="停止"]', 'button.stop-button'],
    assistantMessages: ['model-response message-content .markdown', 'model-response message-content', 'message-content'],
  },
  deepseek: {
    input: ['textarea#chat-input', 'textarea[placeholder]', 'div[contenteditable="true"]'],
    sendButton: ['div[role="button"][aria-disabled="false"]:has(svg)', 'button[type="submit"]', 'button[aria-label*="发送"]'],
    stopButton: ['div[role="button"]:has(rect)', 'button[aria-label*="停止"]'],
    assistantMessages: ['.ds-markdown', '.markdown-body', '[class*="markdown"]'],
  },
  kimi: {
    input: ['div.chat-input-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
    sendButton: ['button.send-button', 'div.send-button-container', 'button[type="submit"]'],
    stopButton: ['div.stop-button', 'button[aria-label*="停止"]'],
    assistantMessages: ['.markdown-container', '.segment-content-box', '[class*="markdown"]'],
  },
  doubao: {
    input: ['textarea[data-testid="chat_input_input"]', 'textarea', 'div[contenteditable="true"]'],
    sendButton: ['button[data-testid="chat_input_send_button"]', 'button[type="submit"]'],
    stopButton: ['button[data-testid="chat_input_local_break_button"]', 'button[aria-label*="停止"]'],
    assistantMessages: ['[data-testid="receive_message"] .markdown', '[data-testid="message_text_content"]', '[class*="markdown"]'],
  },
  grok: {
    input: ['textarea[aria-label]', 'div[contenteditable="true"]', 'textarea'],
    sendButton: ['button[type="submit"]', 'button[aria-label*="Send"]', 'button[aria-label*="发送"]'],
    stopButton: ['button[aria-label*="Stop"]', 'button[aria-label*="停止"]'],
    assistantMessages: ['.response-content-markdown', '.message-bubble', '[class*="markdown"]'],
  },
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 探测某端口是否已有 CDP 桌面应用在线
 */
async function probeCDP(port) {
  if (!port) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const targets = await res.json();
    const page = targets.find(
      (t) =>
        t.type === 'page' &&
        t.webSocketDebuggerUrl &&
        !String(t.url || '').startsWith('devtools://')
    );
    if (!page) return null;
    return {
      port,
      title: page.title || '',
      url: page.url || '',
      wsUrl: page.webSocketDebuggerUrl,
    };
  } catch {
    return null;
  }
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket 连接失败: ${e.message || 'error'}`)));
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
            else res(msg.result);
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        for (const [, p] of this.pending) p.reject(new Error('CDP 连接已关闭'));
        this.pending.clear();
      });
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('CDP 未连接'));
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalValue(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || '页面脚本执行异常');
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {}
  }
}

const HELPER_FN = `
(() => {
  if (window.__aiHubCDP) return;
  window.__aiHubCDP = {
    isVisible(el) {
      if (!el) return false;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    },
    qFirst(list) {
      for (const sel of list || []) {
        try {
          const el = document.querySelector(sel);
          if (el && this.isVisible(el)) return el;
        } catch {}
      }
      return null;
    },
    qAll(list) {
      for (const sel of list || []) {
        try {
          const arr = Array.from(document.querySelectorAll(sel)).filter((n) => this.isVisible(n));
          if (arr.length > 0) return arr;
        } catch {}
      }
      return [];
    },
    extract(root) {
      if (!root) return '';
      const clone = root.cloneNode(true);
      clone.querySelectorAll('button, svg, style, script, .sr-only').forEach((n) => n.remove());
      return (clone.innerText || clone.textContent || '').replace(/\\n{3,}/g, '\\n\\n').trim();
    },
  };
})();
`;

async function sendViaCDP(cdpInfo, adapterName, promptText, { onStream, signal, timeoutMs = 180000 } = {}) {
  const spec = DOM_ADAPTERS[adapterName] || DOM_ADAPTERS.chatgpt;
  const client = new CDPClient(cdpInfo.wsUrl);
  await client.connect();

  try {
    await client.evalValue(HELPER_FN);

    // 1. 发送前快照
    const before = await client.evalValue(`
      (() => {
        const H = window.__aiHubCDP;
        const nodes = H.qAll(${JSON.stringify(spec.assistantMessages)});
        const stop = H.qFirst(${JSON.stringify(spec.stopButton)});
        return { count: nodes.length, text: nodes.length ? H.extract(nodes[nodes.length - 1]) : '', isGen: Boolean(stop) };
      })()
    `);

    // 2. 聚焦并清空输入框
    const okFocus = await client.evalValue(`
      (() => {
        const H = window.__aiHubCDP;
        const el = H.qFirst(${JSON.stringify(spec.input)});
        if (!el) return false;
        el.focus();
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
          el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand('delete', false, null);
        }
        return true;
      })()
    `);

    if (!okFocus) {
      const err = new Error('未在该桌面软件界面找到输入框（请确认已登录并位于对话页）');
      err.code = 'NEED_USER_ACTION';
      throw err;
    }

    await sleep(120);

    // 3. 使用 CDP 底层 Input.insertText 静默写入（绝不抢键鼠、不碰剪贴板）
    await client.send('Input.insertText', { text: String(promptText || '').replace(/\r\n/g, '\n') });
    await sleep(280);

    // 4. 点击发送或派发 Enter
    const clicked = await client.evalValue(`
      (() => {
        const H = window.__aiHubCDP;
        const btn = H.qFirst(${JSON.stringify(spec.sendButton)});
        if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
          btn.click();
          return true;
        }
        return false;
      })()
    `);
    if (!clicked) {
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }

    // 5. 轮询流式回复
    const start = Date.now();
    let seen = false;
    let lastText = '';
    let lastChange = Date.now();
    let stopGoneAt = 0;

    while (Date.now() - start < timeoutMs) {
      if (signal && signal.aborted) {
        const e = new Error('已取消当前步骤');
        e.code = 'ABORTED';
        throw e;
      }
      await sleep(450);

      const snap = await client.evalValue(`
        (() => {
          const H = window.__aiHubCDP;
          const nodes = H.qAll(${JSON.stringify(spec.assistantMessages)});
          const stop = H.qFirst(${JSON.stringify(spec.stopButton)});
          return { count: nodes.length, text: nodes.length ? H.extract(nodes[nodes.length - 1]) : '', isGen: Boolean(stop) };
        })()
      `);

      const hasNew = snap.count > before.count || (snap.text && snap.text !== before.text);
      if (snap.isGen) {
        seen = true;
        stopGoneAt = 0;
      } else if (seen && !stopGoneAt) {
        stopGoneAt = Date.now();
      }

      if (hasNew && snap.text !== lastText) {
        seen = true;
        lastText = snap.text;
        lastChange = Date.now();
        if (onStream) onStream(lastText);
      }

      if (hasNew && lastText.trim() && !snap.isGen) {
        const stableMs = Date.now() - lastChange;
        const afterStop = stopGoneAt ? Date.now() - stopGoneAt : stableMs;
        if (stableMs >= 2000 && afterStop >= 1400) {
          return lastText.trim();
        }
      }

      if (!seen && Date.now() - start > 20000) {
        const err = new Error('桌面软件超过 20 秒未检测到回复开始，请检查软件界面状态。');
        err.code = 'NEED_USER_ACTION';
        throw err;
      }
    }

    if (lastText.trim()) return lastText.trim();
    throw new Error('CDP 等待回复超时');
  } finally {
    client.close();
  }
}

module.exports = { probeCDP, sendViaCDP };
