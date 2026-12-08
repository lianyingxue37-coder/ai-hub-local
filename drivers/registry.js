/**
 * 通用 Windows 桌面 AI 软件注册表（基于外置 drivers/adapters.json 免重启热加载）
 * - 无任何硬编码个人路径，自动展开 %USERPROFILE% / %LOCALAPPDATA% / %APPDATA%
 * - 客户端版本升级改变窗口标题或 DOM 选择器时，直接编辑 drivers/adapters.json 保存即生效
 */
const path = require('path');
const fs = require('fs');

const USER_HOME = process.env.USERPROFILE || process.env.HOME || '';
const LOCAL_APP = process.env.LOCALAPPDATA || path.join(USER_HOME, 'AppData', 'Local');
const ROAMING_APP = process.env.APPDATA || path.join(USER_HOME, 'AppData', 'Roaming');

const ADAPTERS_PATH = path.join(__dirname, 'adapters.json');
let cachedMtimeMs = -1;
let cachedSpec = null;

function expandEnvPath(raw) {
  if (!raw) return null;
  const expanded = String(raw)
    .replace(/%USERPROFILE%/gi, USER_HOME)
    .replace(/%LOCALAPPDATA%/gi, LOCAL_APP)
    .replace(/%APPDATA%/gi, ROAMING_APP);
  return path.normalize(expanded);
}

function loadAdaptersSpec() {
  try {
    const st = fs.statSync(ADAPTERS_PATH);
    if (!cachedSpec || st.mtimeMs !== cachedMtimeMs) {
      cachedSpec = JSON.parse(fs.readFileSync(ADAPTERS_PATH, 'utf8'));
      cachedMtimeMs = st.mtimeMs;
    }
  } catch (err) {
    if (!cachedSpec) {
      throw new Error(`无法加载外置适配配置 drivers/adapters.json: ${err.message}`);
    }
  }
  return cachedSpec;
}

function pickExisting(candidates = []) {
  const expanded = candidates.map(expandEnvPath).filter(Boolean);
  for (const p of expanded) {
    if (fs.existsSync(p)) return p;
  }
  return expanded[0] || null;
}

function getResolvedApps(customApps = {}) {
  const spec = loadAdaptersSpec();
  const apps = spec.apps || {};
  const result = {};
  for (const [id, base] of Object.entries(apps)) {
    const custom = (customApps && customApps[id]) || {};
    const exePath = custom.exePath ? String(custom.exePath).trim() : pickExisting(base.candidateExes || []);
    const cliPath = base.cliPath ? expandEnvPath(base.cliPath) : null;
    const cdpPort = custom.cdpPort ? Number(custom.cdpPort) : base.cdpPort;
    result[id] = {
      ...base,
      domAdapter: id,
      exePath,
      cliPath,
      cdpPort,
    };
  }
  return result;
}

function getDomAdapter(adapterId) {
  const spec = loadAdaptersSpec();
  const app = (spec.apps && spec.apps[adapterId]) || (spec.apps && spec.apps.chatgpt) || {};
  return (
    app.dom || {
      input: ['textarea', 'div[contenteditable="true"]'],
      sendButton: ['button[type="submit"]'],
      stopButton: ['button[aria-label*="Stop"]', 'button[aria-label*="停止"]'],
      assistantMessages: ['[class*="markdown"]'],
    }
  );
}

function getUiaDefaults() {
  const spec = loadAdaptersSpec();
  return spec.uiaDefaults || { minEditWidth: 80, minEditHeight: 16, maxDiagnosticNodes: 350 };
}

const DESKTOP_APPS = getResolvedApps();

function hasExecutable(appCfg) {
  return Boolean(appCfg && appCfg.exePath && fs.existsSync(appCfg.exePath));
}

function hasCli(appCfg) {
  return Boolean(appCfg && appCfg.cliPath && fs.existsSync(appCfg.cliPath));
}

module.exports = {
  ADAPTERS_PATH,
  DESKTOP_APPS,
  loadAdaptersSpec,
  getResolvedApps,
  getDomAdapter,
  getUiaDefaults,
  hasExecutable,
  hasCli,
};
