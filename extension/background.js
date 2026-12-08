/**
 * AI Hub 本地传话桥接器 — Background Service Worker
 * 职责：
 * 1. 自动扫描当前浏览器中所有已打开的 AI 标签页，上报给本地中枢 (127.0.0.1:18765)
 * 2. 通过长轮询接收本地中枢派发的指令（send_prompt / focus_tab / new_chat_all / cancel_job）
 * 3. 将 content.js 的实时流式文本与最终结果回传给本地中枢
 */

const HUB_BASE = 'http://127.0.0.1:18765';

async function getAuthHeaders(extra = {}) {
  try {
    const data = await chrome.storage.local.get(['hubToken']);
    const token = String(data.hubToken || '').trim();
    return token ? { ...extra, Authorization: `Bearer ${token}` } : { ...extra };
  } catch {
    return { ...extra };
  }
}

const URL_MATCHERS = [
  { id: 'chatgpt', match: (u) => u.includes('chatgpt.com') || u.includes('chat.openai.com'), newUrl: 'https://chatgpt.com/' },
  { id: 'claude', match: (u) => u.includes('claude.ai'), newUrl: 'https://claude.ai/new' },
  { id: 'gemini', match: (u) => u.includes('gemini.google.com'), newUrl: 'https://gemini.google.com/app' },
  { id: 'deepseek', match: (u) => u.includes('chat.deepseek.com'), newUrl: 'https://chat.deepseek.com/' },
  { id: 'kimi', match: (u) => u.includes('kimi.moonshot.cn'), newUrl: 'https://kimi.moonshot.cn/' },
  { id: 'doubao', match: (u) => u.includes('doubao.com'), newUrl: 'https://www.doubao.com/chat/' },
];

function detectProviderFromUrl(url = '') {
  for (const item of URL_MATCHERS) {
    if (item.match(url)) return item.id;
  }
  return null;
}

async function ensureContentScript(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'ping' });
    if (res && res.ok) return true;
  } catch {
    // 标签页在装扩展前就打开了，动态补注 content.js
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function scanAndReportTabs() {
  try {
    const allTabs = await chrome.tabs.query({});
    const foundByProvider = {};

    for (const tab of allTabs) {
      const pid = detectProviderFromUrl(tab.url || '');
      if (!pid) continue;
      // 同一 AI 若开多个标签页，优先保留最近激活的或第一个
      if (foundByProvider[pid] && !tab.active) continue;

      let status = 'ready';
      let detail = tab.title || '已打开';
      const alive = await ensureContentScript(tab.id);
      if (alive) {
        try {
          const st = await chrome.tabs.sendMessage(tab.id, { type: 'check_status', providerId: pid });
          if (st) {
            status = st.status || 'ready';
            detail = st.detail || detail;
          }
        } catch {
          status = 'loading';
          detail = '页面加载中';
        }
      } else {
        status = 'loading';
        detail = '等待页面就绪';
      }

      foundByProvider[pid] = {
        providerId: pid,
        tabId: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        status,
        detail,
      };
    }

    await fetch(`${HUB_BASE}/api/ext/heartbeat`, {
      method: 'POST',
      headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ tabs: Object.values(foundByProvider) }),
    });
  } catch {
    // 本地服务尚未启动时静默忽略
  }
}

async function handleCommand(cmd) {
  if (!cmd || !cmd.type) return;

  if (cmd.type === 'focus_tab') {
    if (cmd.tabId) {
      try {
        const tab = await chrome.tabs.update(cmd.tabId, { active: true });
        if (tab && tab.windowId) {
          await chrome.windows.update(tab.windowId, { focused: true });
        }
        return;
      } catch {}
    }
    if (cmd.url) {
      await chrome.tabs.create({ url: cmd.url, active: true });
    }
    return;
  }

  if (cmd.type === 'new_chat_all') {
    const allTabs = await chrome.tabs.query({});
    for (const tab of allTabs) {
      const matcher = URL_MATCHERS.find((m) => m.match(tab.url || ''));
      if (matcher) {
        chrome.tabs.update(tab.id, { url: matcher.newUrl }).catch(() => {});
      }
    }
    return;
  }

  if (cmd.type === 'cancel_job') {
    if (cmd.tabId) {
      chrome.tabs.sendMessage(cmd.tabId, { type: 'cancel_job', jobId: cmd.jobId }).catch(() => {});
    }
    return;
  }

  if (cmd.type === 'send_prompt') {
    const { jobId, providerId, tabId, prompt } = cmd;
    const alive = await ensureContentScript(tabId);
    if (!alive) {
      await fetch(`${HUB_BASE}/api/ext/result`, {
        method: 'POST',
        headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          jobId,
          ok: false,
          code: 'NEED_USER_ACTION',
          error: `无法连接 ${providerId} 标签页脚本，请刷新该标签页后重试。`,
        }),
      });
      return;
    }

    try {
      await chrome.tabs.sendMessage(tabId, {
        type: 'run_prompt',
        jobId,
        providerId,
        prompt,
      });
    } catch (err) {
      await fetch(`${HUB_BASE}/api/ext/result`, {
        method: 'POST',
        headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          jobId,
          ok: false,
          code: 'NEED_USER_ACTION',
          error: `向 ${providerId} 发送指令失败：${err.message}`,
        }),
      });
    }
  }
}

// 接收 content.js 传回的流式文本和完成结果，转发给本地中枢
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'job_stream') {
    getAuthHeaders({ 'Content-Type': 'application/json' }).then((headers) =>
      fetch(`${HUB_BASE}/api/ext/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jobId: msg.jobId, content: msg.content }),
      }).catch(() => {})
    );
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'job_result') {
    getAuthHeaders({ 'Content-Type': 'application/json' }).then((headers) =>
      fetch(`${HUB_BASE}/api/ext/result`, {
        method: 'POST',
        headers,
        body: JSON.stringify(msg),
      }).catch(() => {})
    );
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'popup_scan') {
    scanAndReportTabs().then(() => sendResponse({ ok: true }));
    return true;
  }
});

// 长轮询循环（保持与本地中枢的实时指令通道）
let polling = false;
async function pollLoop() {
  if (polling) return;
  polling = true;
  while (true) {
    try {
      const headers = await getAuthHeaders();
      if (!headers.Authorization) {
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }
      const res = await fetch(`${HUB_BASE}/api/ext/poll`, { headers });
      if (res.ok) {
        const data = await res.json();
        for (const cmd of data.commands || []) {
          handleCommand(cmd);
        }
      } else {
        await new Promise((r) => setTimeout(r, 3000));
      }
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

// 定时心跳 & 唤醒保活
chrome.alarms.create('aihub-heartbeat', { periodInMinutes: 0.15 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'aihub-heartbeat') {
    scanAndReportTabs();
    pollLoop();
  }
});

chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.status === 'complete') scanAndReportTabs();
});
chrome.tabs.onRemoved.addListener(() => scanAndReportTabs());

// 启动即刻运行
scanAndReportTabs();
pollLoop();
