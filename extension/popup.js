const HUB_URL = 'http://127.0.0.1:18765';

async function refresh() {
  await chrome.runtime.sendMessage({ type: 'popup_scan' }).catch(() => {});
  const stateEl = document.getElementById('hubState');
  const listEl = document.getElementById('tabList');

  try {
    const res = await fetch(`${HUB_URL}/api/status`);
    const data = await res.json();
    stateEl.className = 'badge ok';
    stateEl.textContent = '● 已连接本地中枢 (127.0.0.1:18765)';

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

document.getElementById('btnOpenHub').addEventListener('click', () => {
  chrome.tabs.create({ url: HUB_URL });
});

refresh();
