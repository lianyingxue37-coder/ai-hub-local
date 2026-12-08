const HUB_URL = 'http://127.0.0.1:18765';

async function getStoredToken() {
  const data = await chrome.storage.local.get(['hubToken']);
  return String(data.hubToken || '').trim();
}

async function refresh() {
  const token = await getStoredToken();
  const input = document.getElementById('tokenInput');
  if (token && !input.value) input.value = token;

  await chrome.runtime.sendMessage({ type: 'popup_scan' }).catch(() => {});
  const stateEl = document.getElementById('hubState');
  const listEl = document.getElementById('tabList');

  if (!token) {
    stateEl.className = 'badge off';
    stateEl.textContent = '🔐 请先粘贴本地 Hub Token';
    listEl.innerHTML = '';
    return;
  }

  try {
    const res = await fetch(`${HUB_URL}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401 || res.status === 403) {
      stateEl.className = 'badge off';
      stateEl.textContent = '⛔ Hub Token 无效，请重新复制粘贴';
      listEl.innerHTML = '';
      return;
    }
    const data = await res.json();
    stateEl.className = 'badge ok';
    stateEl.textContent = '● 已通过零信任鉴权连接中枢';

    const items = Object.values(data.providers || {}).filter((p) => p.status === 'ready' || p.status === 'generating' || p.status === 'need_login');
    if (items.length === 0) {
      listEl.innerHTML = '<div class="row">请先打开 ChatGPT / Claude / Gemini 标签页</div>';
    } else {
      listEl.innerHTML = items
        .map((p) => `<div class="row"><span>${p.icon} ${p.name}</span><span style="color:#94a3b8">${p.status === 'ready' ? '✅ 就绪' : p.detail}</span></div>`)
        .join('');
    }
  } catch {
    stateEl.className = 'badge off';
    stateEl.textContent = '○ 本地未启动（请运行 start.bat）';
    listEl.innerHTML = '';
  }
}

document.getElementById('btnSaveToken').addEventListener('click', async () => {
  const val = document.getElementById('tokenInput').value.trim();
  await chrome.storage.local.set({ hubToken: val });
  refresh();
});

document.getElementById('btnOpenHub').addEventListener('click', () => {
  chrome.tabs.create({ url: HUB_URL });
});

refresh();
