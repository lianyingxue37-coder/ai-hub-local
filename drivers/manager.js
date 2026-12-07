/**
 * 统一本地桌面软件驱动管理器（支持用户自定义路径、端口与超时）
 */
const { getResolvedApps, hasExecutable, hasCli } = require('./registry');
const { probeCDP, sendViaCDP } = require('./cdp');
const { checkDoubaoCli, sendViaDoubaoCli } = require('./cli');
const { scanDesktopWindows, focusDesktopWindow, sendViaUIA } = require('./uia');

class DesktopDriverManager {
  constructor(settingsStore) {
    this.settingsStore = settingsStore;
    this.cdpTargets = {};
    this.uiaWindows = {};
    this.cliStatuses = {};
    this.lastScanAt = 0;
    this._scanning = false;
  }

  getApps() {
    const cfg = this.settingsStore ? this.settingsStore.get() : {};
    return getResolvedApps(cfg.customApps || {});
  }

  getTimeoutMs() {
    const cfg = this.settingsStore ? this.settingsStore.get() : {};
    return Math.max(30, Number(cfg.timeoutSeconds || 180)) * 1000;
  }

  async scanAll() {
    if (this._scanning) return this.getSummary();
    this._scanning = true;
    try {
      const apps = this.getApps();
      const cdpEntries = await Promise.all(
        Object.values(apps)
          .filter((a) => a.cdpPort)
          .map(async (a) => [a.id, await probeCDP(a.cdpPort)])
      );
      this.cdpTargets = {};
      for (const [id, info] of cdpEntries) {
        if (info) this.cdpTargets[id] = info;
      }

      if (hasCli(apps.doubao)) {
        this.cliStatuses.doubao = await checkDoubaoCli(apps.doubao.cliPath);
      }

      this.uiaWindows = await scanDesktopWindows();
      this.lastScanAt = Date.now();
    } finally {
      this._scanning = false;
    }
    return this.getSummary();
  }

  resolveProviderState(providerId, extTab = null, extOnline = false, bridgeInfo = null) {
    const apps = this.getApps();
    const cfg = apps[providerId];
    if (!cfg) return null;

    if (providerId === 'antigravity') {
      return {
        ...cfg,
        channel: 'bridge',
        channelLabel: '本地桥接',
        status: 'ready',
        detail: `直连就绪 (127.0.0.1:${bridgeInfo?.port || 18765})`,
        canLaunchCdp: false,
      };
    }

    if (this.cliStatuses[providerId]?.available) {
      return {
        ...cfg,
        channel: 'cli',
        channelLabel: 'CLI 零窗口',
        status: 'ready',
        detail: this.cliStatuses[providerId].detail,
        canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
      };
    }

    if (this.cdpTargets[providerId]) {
      return {
        ...cfg,
        channel: 'cdp',
        channelLabel: `CDP:${cfg.cdpPort}`,
        status: 'ready',
        detail: `桌面软件后台直连 · ${this.cdpTargets[providerId].title || cfg.name}`,
        canLaunchCdp: false,
      };
    }

    if (this.uiaWindows[providerId]) {
      const w = this.uiaWindows[providerId];
      return {
        ...cfg,
        channel: 'uia',
        channelLabel: '桌面窗口 UIA',
        status: 'ready',
        detail: `已检测到桌面窗口：${w.title}`,
        hwnd: w.hwnd,
        canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
      };
    }

    if (extOnline && extTab) {
      return {
        ...cfg,
        channel: 'extension',
        channelLabel: '浏览器标签',
        status: extTab.status || 'ready',
        detail: extTab.detail || extTab.title || '浏览器标签已连',
        tabId: extTab.tabId,
        canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
      };
    }

    const hint = hasCli(cfg)
      ? '可运行 doubao login 启用零内存 CLI，或直接打开豆包客户端'
      : hasExecutable(cfg)
      ? '请打开此桌面软件（或在设置中查看 CDP 启动命令）'
      : '请打开此桌面软件，点「扫描桌面」自动接管';

    return {
      ...cfg,
      channel: 'none',
      channelLabel: '未运行',
      status: 'offline',
      detail: hint,
      canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
    };
  }

  getSummary() {
    return {
      cdpCount: Object.keys(this.cdpTargets).length,
      uiaCount: Object.keys(this.uiaWindows).length,
      cliCount: Object.values(this.cliStatuses).filter((s) => s.available).length,
      lastScanAt: this.lastScanAt,
    };
  }

  async focusWindow(providerId) {
    const win = this.uiaWindows[providerId];
    if (win && win.hwnd) return focusDesktopWindow(win.hwnd);
    return false;
  }

  getCdpLaunchCommand(providerId) {
    const cfg = this.getApps()[providerId];
    if (!cfg || !cfg.exePath || !cfg.cdpPort) return null;
    return `"${cfg.exePath}" --remote-debugging-port=${cfg.cdpPort}`;
  }

  async sendPrompt(providerId, promptText, { onStream, signal } = {}) {
    const cfg = this.getApps()[providerId];
    if (!cfg) throw new Error(`未知桌面 AI: ${providerId}`);
    const timeoutMs = this.getTimeoutMs();

    if (providerId === 'doubao' && this.cliStatuses.doubao?.available) {
      return sendViaDoubaoCli(cfg.cliPath, promptText, { onStream, signal, timeoutMs });
    }

    if (cfg.cdpPort) {
      const cdp = await probeCDP(cfg.cdpPort);
      if (cdp) {
        this.cdpTargets[providerId] = cdp;
        return sendViaCDP(cdp, cfg.domAdapter || providerId, promptText, { onStream, signal, timeoutMs });
      }
    }

    let win = this.uiaWindows[providerId];
    if (!win) {
      this.uiaWindows = await scanDesktopWindows();
      win = this.uiaWindows[providerId];
    }
    if (win) {
      return sendViaUIA(win, promptText, { onStream, signal, timeoutMs });
    }

    const err = new Error(
      `未检测到本地桌面软件「${cfg.name}」正在运行。请先在桌面打开 ${cfg.name} 客户端，点「扫描桌面」后再点击「继续」。`
    );
    err.code = 'NEED_USER_ACTION';
    throw err;
  }
}

module.exports = { DesktopDriverManager };
