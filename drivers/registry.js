/**
 * 通用 Windows 桌面 AI 软件注册表（无硬编码个人路径，自动适配任意 Windows 电脑）
 * 支持动态合并用户通过前端「设置」页面配置的自定义路径与 CDP 端口
 */
const path = require('path');
const fs = require('fs');

const USER_HOME = process.env.USERPROFILE || process.env.HOME || '';
const LOCAL_APP = process.env.LOCALAPPDATA || path.join(USER_HOME, 'AppData', 'Local');
const ROAMING_APP = process.env.APPDATA || path.join(USER_HOME, 'AppData', 'Roaming');

function pickExisting(candidates = []) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return candidates[0] || null;
}

const BASE_APPS = {
  claude: {
    id: 'claude',
    name: 'Claude',
    icon: '🟠',
    color: '#d97706',
    url: 'https://claude.ai/new',
    cdpPort: 9234,
    candidateExes: [
      path.join(LOCAL_APP, 'AnthropicClaude', 'claude.exe'),
      path.join(LOCAL_APP, 'Programs', 'claude-desktop', 'Claude.exe'),
    ],
    processNames: ['claude'],
    titlePatterns: ['claude'],
    domAdapter: 'claude',
  },
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    icon: '🟢',
    color: '#10a37f',
    url: 'https://chatgpt.com/',
    cdpPort: 9235,
    candidateExes: [
      path.join(LOCAL_APP, 'Programs', 'ChatGPT', 'ChatGPT.exe'),
    ],
    processNames: ['chatgpt', 'codex'],
    titlePatterns: ['chatgpt', 'codex'],
    domAdapter: 'chatgpt',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    icon: '🔵',
    color: '#4285f4',
    url: 'https://gemini.google.com/app',
    cdpPort: 9233,
    candidateExes: [
      path.join(LOCAL_APP, 'Google', 'Gemini', 'Gemini.exe'),
    ],
    processNames: ['gemini'],
    titlePatterns: ['gemini'],
    domAdapter: 'gemini',
  },
  doubao: {
    id: 'doubao',
    name: '豆包',
    icon: '🫘',
    color: '#ec4899',
    url: 'https://www.doubao.com/chat/',
    cdpPort: 9237,
    candidateExes: [
      path.join(LOCAL_APP, 'Doubao', 'Application', 'Doubao.exe'),
    ],
    cliPath: path.join(ROAMING_APP, 'npm', 'doubao.cmd'),
    processNames: ['doubao'],
    titlePatterns: ['豆包', 'doubao'],
    domAdapter: 'doubao',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    icon: '🐋',
    color: '#0ea5e9',
    url: 'https://chat.deepseek.com/',
    cdpPort: 9232,
    candidateExes: [
      path.join(LOCAL_APP, 'Programs', 'DeepSeek', 'DeepSeek.exe'),
      'D:\\deepseek\\DeepSeek Harness.exe',
      'C:\\deepseek\\DeepSeek Harness.exe',
    ],
    processNames: ['deepseek harness', 'deepseek'],
    titlePatterns: ['deepseek'],
    domAdapter: 'deepseek',
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi',
    icon: '🌙',
    color: '#f59e0b',
    url: 'https://kimi.moonshot.cn/',
    cdpPort: 9231,
    candidateExes: [
      path.join(USER_HOME, 'Kimi', 'Kimi.exe'),
      path.join(LOCAL_APP, 'Programs', 'Kimi', 'Kimi.exe'),
    ],
    processNames: ['kimi'],
    titlePatterns: ['kimi'],
    domAdapter: 'kimi',
  },
  grok: {
    id: 'grok',
    name: 'Grok',
    icon: '⚡',
    color: '#e2e8f0',
    url: 'https://grok.com/',
    cdpPort: 9236,
    candidateExes: [
      path.join(LOCAL_APP, 'Grok', 'grok-app.exe'),
    ],
    processNames: ['grok-app', 'grok'],
    titlePatterns: ['grok'],
    domAdapter: 'grok',
  },
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity',
    icon: '🟣',
    color: '#a855f7',
    url: null,
    type: 'bridge',
  },
};

function getResolvedApps(customApps = {}) {
  const result = {};
  for (const [id, base] of Object.entries(BASE_APPS)) {
    const custom = (customApps && customApps[id]) || {};
    const exePath = custom.exePath ? String(custom.exePath).trim() : pickExisting(base.candidateExes || []);
    const cdpPort = custom.cdpPort ? Number(custom.cdpPort) : base.cdpPort;
    result[id] = {
      ...base,
      exePath,
      cdpPort,
    };
  }
  return result;
}

const DESKTOP_APPS = getResolvedApps();

function hasExecutable(appCfg) {
  return Boolean(appCfg && appCfg.exePath && fs.existsSync(appCfg.exePath));
}

function hasCli(appCfg) {
  return Boolean(appCfg && appCfg.cliPath && fs.existsSync(appCfg.cliPath));
}

module.exports = { DESKTOP_APPS, getResolvedApps, hasExecutable, hasCli };
