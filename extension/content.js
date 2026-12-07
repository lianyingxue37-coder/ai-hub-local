/**
 * AI Hub 本地传话桥接器 — Content Script（运行在你已登录的 AI 标签页内）
 * 特点：
 * - 不抢鼠标、不碰系统剪贴板、支持后台标签静默收发
 * - 自动适配 ChatGPT / Claude / Gemini / DeepSeek / Kimi / 豆包
 * - DOM -> Markdown 保真提取（自动过滤复制按钮与图标）
 * - 遇到未登录或需人工确认时绝不盲试，立刻上报给中枢挂起等你手动处理
 */

if (!window.__aiHubContentLoaded) {
  window.__aiHubContentLoaded = true;

  const ADAPTERS = {
    chatgpt: {
      name: 'ChatGPT',
      input: [
        '#prompt-textarea',
        'div.ProseMirror[contenteditable="true"]',
        'textarea[data-id="root"]',
        'textarea[placeholder]',
      ],
      sendButton: [
        'button[data-testid="send-button"]',
        'button[aria-label="Send prompt"]',
        'button[aria-label*="发送"]',
        'form button[type="submit"]',
      ],
      stopButton: [
        'button[data-testid="stop-button"]',
        'button[aria-label="Stop streaming"]',
        'button[aria-label*="停止"]',
      ],
      assistantMessages: [
        '[data-message-author-role="assistant"] .markdown',
        '[data-message-author-role="assistant"]',
      ],
    },
    claude: {
      name: 'Claude',
      input: [
        'div.ProseMirror[contenteditable="true"]',
        'div[contenteditable="true"][data-placeholder]',
        'fieldset div[contenteditable="true"]',
        'textarea',
      ],
      sendButton: [
        'button[aria-label="Send message"]',
        'button[aria-label="Send Message"]',
        'button[aria-label*="发送"]',
      ],
      stopButton: [
        'button[aria-label="Stop response"]',
        'button[aria-label="Stop Response"]',
        'button[aria-label*="停止"]',
      ],
      assistantMessages: [
        '[data-is-streaming] .font-claude-response',
        '.font-claude-response',
        '.font-claude-message',
        '[data-testid="chat-message-content"]',
      ],
    },
    gemini: {
      name: 'Gemini',
      input: [
        'rich-textarea div.ql-editor[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea',
      ],
      sendButton: [
        'button.send-button',
        'button[aria-label="Send message"]',
        'button[aria-label*="发送"]',
        'button[mattooltip*="Send"]',
        'button[mattooltip*="发送"]',
      ],
      stopButton: [
        'button[aria-label="Stop response"]',
        'button[aria-label*="停止"]',
        'button.stop-button',
      ],
      assistantMessages: [
        'model-response message-content .markdown',
        'model-response message-content',
        'message-content .markdown',
      ],
    },
    deepseek: {
      name: 'DeepSeek',
      input: ['textarea#chat-input', 'textarea[placeholder]', 'div[contenteditable="true"]'],
      sendButton: ['div[role="button"][aria-disabled="false"]:has(svg)', 'button[type="submit"]'],
      stopButton: ['div[role="button"]:has(rect)', 'button[aria-label*="停止"]'],
      assistantMessages: ['.ds-markdown', '.markdown-body'],
    },
    kimi: {
      name: 'Kimi',
      input: ['div.chat-input-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
      sendButton: ['button.send-button', 'div.send-button-container', 'button[type="submit"]'],
      stopButton: ['div.stop-button', 'button[aria-label*="停止"]'],
      assistantMessages: ['.markdown-container', '.segment-content-box'],
    },
    doubao: {
      name: '豆包',
      input: ['textarea[data-testid="chat_input_input"]', 'textarea', 'div[contenteditable="true"]'],
      sendButton: ['button[data-testid="chat_input_send_button"]', 'button[type="submit"]'],
      stopButton: ['button[data-testid="chat_input_local_break_button"]', 'button[aria-label*="停止"]'],
      assistantMessages: ['[data-testid="receive_message"] .markdown', '[data-testid="message_text_content"]'],
    },
  };

  function isVisible(el) {
    if (!el) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function queryFirst(selectors) {
    for (const sel of selectors || []) {
      try {
        const el = document.querySelector(sel);
        if (el && isVisible(el)) return el;
      } catch {}
    }
    return null;
  }

  function queryAllVisible(selectors) {
    for (const sel of selectors || []) {
      try {
        const list = Array.from(document.querySelectorAll(sel)).filter(isVisible);
        if (list.length > 0) return list;
      } catch {}
    }
    return [];
  }

  function extractMarkdown(root) {
    if (!root) return '';
    const clone = root.cloneNode(true);
    clone.querySelectorAll('button, svg, style, script, .sr-only, [aria-hidden="true"]').forEach((n) => n.remove());

    const walk = (node) => {
      if (!node) return '';
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
      if (node.nodeType !== Node.ELEMENT_NODE) return '';

      const tag = node.tagName.toLowerCase();
      if (tag === 'br') return '\n';
      if (tag === 'pre') {
        const codeEl = node.querySelector('code');
        const m = (codeEl?.className || '').match(/language-([\w+-]+)/i);
        const lang = m ? m[1] : '';
        const text = (codeEl ? codeEl.textContent : node.textContent) || '';
        return `\n\`\`\`${lang}\n${text.replace(/^\n+|\n+$/g, '')}\n\`\`\`\n\n`;
      }
      if (tag === 'code') return `\`${node.textContent || ''}\``;

      const inner = Array.from(node.childNodes).map(walk).join('');
      if (/^h[1-6]$/.test(tag)) return `\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n\n`;
      if (tag === 'p') return inner.trim() ? `${inner.trim()}\n\n` : '';
      if (tag === 'li') return `- ${inner.trim().replace(/\n+/g, '\n  ')}\n`;
      if (tag === 'ul' || tag === 'ol') return `\n${inner}\n`;
      if (tag === 'blockquote') return `\n> ${inner.trim().replace(/\n/g, '\n> ')}\n\n`;
      if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner.trim()}**` : '';
      if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner.trim()}*` : '';
      if (tag === 'hr') return '\n---\n\n';
      return inner;
    };

    return walk(clone).replace(/\n{3,}/g, '\n\n').trim();
  }

  function setInputText(el, text) {
    el.focus();
    const normalized = String(text || '').replace(/\r\n/g, '\n');

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, normalized);
      else el.value = normalized;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: normalized }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // contenteditable / ProseMirror / Quill
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('delete', false, null);

    // 优先 execCommand('insertText')，完美触发 ProseMirror 与 Quill 状态同步
    const inserted = document.execCommand('insertText', false, normalized);
    if (!inserted || !el.textContent.trim()) {
      // 兜底：合成剪贴板粘贴事件（不触碰系统剪贴板）
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', normalized);
        el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
      } catch {
        el.textContent = normalized;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: normalized }));
      }
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function snapshot(adapter) {
    const nodes = queryAllVisible(adapter.assistantMessages);
    const stopBtn = queryFirst(adapter.stopButton);
    if (nodes.length === 0) return { count: 0, text: '', isGenerating: Boolean(stopBtn) };
    return {
      count: nodes.length,
      text: extractMarkdown(nodes[nodes.length - 1]),
      isGenerating: Boolean(stopBtn),
    };
  }

  const cancelledJobs = new Set();

  async function executePromptJob(jobId, providerId, prompt) {
    const adapter = ADAPTERS[providerId];
    if (!adapter) {
      chrome.runtime.sendMessage({ jobId, type: 'job_result', ok: false, error: `未知适配器: ${providerId}` });
      return;
    }

    const inputEl = queryFirst(adapter.input);
    if (!inputEl) {
      chrome.runtime.sendMessage({
        jobId,
        type: 'job_result',
        ok: false,
        code: 'NEED_USER_ACTION',
        error: `在 ${adapter.name} 标签页未找到输入框（可能未登录或需要页面确认），请切到该标签页检查。`,
      });
      return;
    }

    const before = snapshot(adapter);
    setInputText(inputEl, prompt);
    await sleep(320);

    // 点击发送按钮或派发 Enter
    const sendBtn = queryFirst(adapter.sendButton);
    if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
      sendBtn.click();
    } else {
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }

    const startTime = Date.now();
    let seenActivity = false;
    let lastText = '';
    let lastChangeAt = Date.now();
    let stopGoneAt = 0;

    while (Date.now() - startTime < 180000) {
      if (cancelledJobs.has(jobId)) {
        cancelledJobs.delete(jobId);
        return;
      }
      await sleep(450);

      const snap = snapshot(adapter);
      const hasNew = snap.count > before.count || (snap.text && snap.text !== before.text);

      if (snap.isGenerating) {
        seenActivity = true;
        stopGoneAt = 0;
      } else if (seenActivity && !stopGoneAt) {
        stopGoneAt = Date.now();
      }

      if (hasNew && snap.text !== lastText) {
        seenActivity = true;
        lastText = snap.text;
        lastChangeAt = Date.now();
        chrome.runtime.sendMessage({ type: 'job_stream', jobId, content: lastText });
      }

      if (hasNew && lastText.trim() && !snap.isGenerating) {
        const stableMs = Date.now() - lastChangeAt;
        const afterStopMs = stopGoneAt ? Date.now() - stopGoneAt : stableMs;
        if (stableMs >= 2000 && afterStopMs >= 1400) {
          chrome.runtime.sendMessage({ type: 'job_result', jobId, ok: true, content: lastText.trim() });
          return;
        }
      }

      if (!seenActivity && Date.now() - startTime > 20000) {
        chrome.runtime.sendMessage({
          jobId,
          type: 'job_result',
          ok: false,
          code: 'NEED_USER_ACTION',
          error: `${adapter.name} 标签页未检测到开始回复（可能需要手动点发送或处理弹窗），请切到该标签页确认。`,
        });
        return;
      }
    }

    if (lastText.trim()) {
      chrome.runtime.sendMessage({ type: 'job_result', jobId, ok: true, content: lastText.trim() });
    } else {
      chrome.runtime.sendMessage({ jobId, type: 'job_result', ok: false, error: `${adapter.name} 等待超时` });
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'ping') {
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'check_status') {
      const adapter = ADAPTERS[msg.providerId];
      if (!adapter) {
        sendResponse({ status: 'error', detail: '未知网站' });
        return;
      }
      const hasInput = Boolean(queryFirst(adapter.input));
      const isGen = Boolean(queryFirst(adapter.stopButton));
      if (isGen) sendResponse({ status: 'generating', detail: '正在生成中' });
      else if (hasInput) sendResponse({ status: 'ready', detail: '已登录就绪' });
      else sendResponse({ status: 'need_login', detail: '未检测到输入框（请确认已登录）' });
      return;
    }

    if (msg.type === 'cancel_job') {
      cancelledJobs.add(msg.jobId);
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'run_prompt') {
      sendResponse({ ok: true });
      executePromptJob(msg.jobId, msg.providerId, msg.prompt);
    }
  });
}
