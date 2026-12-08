/**
 * 统一本地桌面软件驱动管理器（支持外置 adapters.json 热加载、通道分级与控件树一键诊断）
 *
 * 通道分级规范：
 * - ★ 主力推荐：CLI 零窗口（豆包 CLI / 本地 Ollama）与 CDP 后台静默直连（零抢焦点、可后台并行）
 * - ⚠️ 前台兜底模式：Windows 原生 UIA 窗口自动化（发送瞬间需置前窗口）
 */
const { ADAPTERS_PATH, getResolvedApps, hasExecutable, hasCli } = require('./registry');
const { probeCDP, sendViaCDP } = require('./cdp');
const { checkDoubaoCli, sendViaDoubaoCli, checkOllama, sendViaOllama } = require('./cli');
const { scanDesktopWindows, focusDesktopWindow, dumpWindowControlTree, sendViaUIA } = require('./uia');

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

      const cliChecks = [];
      if (apps.doubao && hasCli(apps.doubao)) {
        cliChecks.push(
          checkDoubaoCli(apps.doubao.cliPath).then((st) => {
            this.cliStatuses.doubao = st;
          })
        );
      }
      if (apps.ollama) {
        cliChecks.push(
          checkOllama(apps.ollama.ollamaEndpoint, apps.ollama.cliPath).then((st) => {
            this.cliStatuses.ollama = st;
          })
        );
      }
      await Promise.all(cliChecks);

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
        channelTier: 'primary',
        channelLabel: '★ 主力 · 本地桥接',
        status: 'ready',
        detail: `双向信箱直连就绪 (127.0.0.1:${bridgeInfo?.port || 18765})`,
        canLaunchCdp: false,
      };
    }

    if (this.cliStatuses[providerId]?.available) {
      return {
        ...cfg,
        channel: 'cli',
        channelTier: 'primary',
        channelLabel: '★ 主力 · CLI 零窗口',
        status: 'ready',
        detail: this.cliStatuses[providerId].detail,
        canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
      };
    }

    if (this.cdpTargets[providerId]) {
      return {
        ...cfg,
        channel: 'cdp',
        channelTier: 'primary',
        channelLabel: `★ 主力 · CDP:${cfg.cdpPort}`,
        status: 'ready',
        detail: `★ 主力静默直连 · ${this.cdpTargets[providerId].title || cfg.name}`,
        canLaunchCdp: false,
      };
    }

    if (this.uiaWindows[providerId]) {
      const w = this.uiaWindows[providerId];
      return {
        ...cfg,
        channel: 'uia',
        channelTier: 'fallback',
        channelLabel: '⚠️ 兜底 · UIA 前台',
        status: 'ready',
        detail: `前台兜底模式（建议用 CDP 静默启动）· ${w.title}`,
        hwnd: w.hwnd,
        canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
      };
    }

    if (extOnline && extTab) {
      return {
        ...cfg,
        channel: 'extension',
        channelTier: 'primary',
        channelLabel: '浏览器桥接',
        status: extTab.status || 'ready',
        detail: extTab.detail || extTab.title || '浏览器标签已连',
        tabId: extTab.tabId,
        canLaunchCdp: hasExecutable(cfg) && Boolean(cfg.cdpPort),
      };
    }

    const hint =
      providerId === 'ollama'
        ? this.cliStatuses.ollama?.detail || '运行 ollama serve 并拉取模型即可零窗口直连'
        : hasCli(cfg)
        ? '推荐运行 doubao login 启用零窗口主力 CLI，或打开客户端'
        : hasExecutable(cfg)
        ? '推荐通过 launch-cdp-apps.bat 开启 CDP 静默主力通道'
        : '请打开此桌面软件，点「扫描桌面」自动接管';

    return {
      ...cfg,
      channel: 'none',
      channelTier: 'offline',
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
      adaptersConfigPath: ADAPTERS_PATH,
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

  /**
   * 导出当前窗口 UIA 控件树与 CDP/CLI 状态诊断报告
   */
  async diagnoseWindowTree(targetProviderId = '') {
    this.uiaWindows = await scanDesktopWindows();
    const targetIds = targetProviderId
      ? [targetProviderId]
      : Object.keys(this.uiaWindows);

    const windowsReport = {};
    for (const pid of targetIds) {
      const win = this.uiaWindows[pid];
      if (!win) {
        windowsReport[pid] = {
          detected: false,
          note: '当前桌面未检测到该客户端可见顶层窗口',
        };
        continue;
      }
      try {
        const tree = await dumpWindowControlTree(win);
        windowsReport[pid] = {
          detected: true,
          window: win,
          controlTree: tree,
        };
      } catch (err) {
        windowsReport[pid] = {
          detected: true,
          window: win,
          error: err.message,
        };
      }
    }

    return {
      exportedAt: new Date().toISOString(),
      adaptersConfigFile: 'drivers/adapters.json',
      channelSummary: this.getSummary(),
      cdpTargets: this.cdpTargets,
      cliStatuses: this.cliStatuses,
      windowCount: Object.values(windowsReport).filter((w) => w.detected).length,
      windows: windowsReport,
    };
  }

  async sendPrompt(providerId, promptText, { onStream, signal } = {}) {
    const cfg = this.getApps()[providerId];
    if (!cfg) throw new Error(`未知桌面 AI: ${providerId}`);
    const timeoutMs = this.getTimeoutMs();

    // 1. ★ 主力推荐通道 A：CLI / 本地静默引擎（豆包 CLI / Ollama）
    if (providerId === 'doubao' && this.cliStatuses.doubao?.available) {
      return sendViaDoubaoCli(cfg.cliPath, promptText, { onStream, signal, timeoutMs });
    }
    if (providerId === 'ollama') {
      const st = this.cliStatuses.ollama?.available
        ? this.cliStatuses.ollama
        : await checkOllama(cfg.ollamaEndpoint, cfg.cliPath);
      this.cliStatuses.ollama = st;
      if (st.available) {
        return sendViaOllama(st, promptText, { onStream, signal, timeoutMs });
      }
    }

    // 2. ★ 主力推荐通道 B：Electron CDP 后台静默直连（选择器从 adapters.json 热读取）
    if (cfg.cdpPort) {
      const cdp = await probeCDP(cfg.cdpPort);
      if (cdp) {
        this.cdpTargets[providerId] = cdp;
        return sendViaCDP(cdp, cfg.domAdapter || providerId, promptText, { onStream, signal, timeoutMs });
      }
    }

    // 3. ⚠️ 前台兜底通道：Windows 原生 UIA 窗口控件树
    let win = this.uiaWindows[providerId];
    if (!win && providerId !== 'ollama') {
      this.uiaWindows = await scanDesktopWindows();
      win = this.uiaWindows[providerId];
    }
    if (win) {
      return sendViaUIA(win, promptText, { onStream, signal, timeoutMs });
    }

    const err = new Error(
      providerId === 'ollama'
        ? '未检测到本地 Ollama 正在运行或已安装模型（请先执行 ollama serve 并 ollama pull 模型）。'
        : `未检测到本地桌面软件「${cfg.name}」正在运行。推荐使用 launch-cdp-apps.bat 开启 CDP 静默主力模式，或在桌面打开 ${cfg.name} 客户端后点「扫描桌面」。`
    );
    err.code = 'NEED_USER_ACTION';
    throw err;
  }
}

module.exports = { DesktopDriverManager };
