/**
 * 用户配置管理模块（持久化至 data/settings.json）
 * 统一管理：桌面客户端路径/CDP端口、Liquid Glass 视觉档位、以及 Aegis-MCP 安全护栏与激活码配置
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

const DEFAULT_SETTINGS = {
  theme: 'dark',
  visualTier: 'lite',
  timeoutSeconds: 180,
  customApps: {},
  customRoles: {},
  // Aegis-MCP 有机融合配置
  aegisKey: '',
  aegisApiBase: 'https://aegis-mcp-u7o1.onrender.com',
  aegisSnapshotRoot: '',
  aegisSemanticAudit: false,
  aegisAuditorProvider: 'auto',
  aegisDailyCalls: 1000,
  aegisDailyBudgetUsd: 0,
  aegisDisabledRules: [],
};

class SettingsStore {
  constructor(rootDir) {
    this.filePath = path.join(rootDir, 'data', 'settings.json');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.data = this._load();
  }

  _load() {
    if (!fs.existsSync(this.filePath)) {
      return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        customApps: { ...(parsed.customApps || {}) },
        customRoles: { ...(parsed.customRoles || {}) },
        aegisDisabledRules: Array.isArray(parsed.aegisDisabledRules) ? parsed.aegisDisabledRules : [],
      };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    }
  }

  get() {
    return this.data;
  }

  update(patch = {}) {
    if (patch.theme === 'light' || patch.theme === 'dark') this.data.theme = patch.theme;
    if (patch.visualTier === 'lite' || patch.visualTier === 'flagship') this.data.visualTier = patch.visualTier;
    if (typeof patch.timeoutSeconds === 'number' && patch.timeoutSeconds >= 30 && patch.timeoutSeconds <= 600) {
      this.data.timeoutSeconds = Math.round(patch.timeoutSeconds);
    }
    if (patch.customApps && typeof patch.customApps === 'object') {
      this.data.customApps = { ...this.data.customApps, ...patch.customApps };
    }
    if (patch.customRoles && typeof patch.customRoles === 'object') {
      this.data.customRoles = { ...this.data.customRoles, ...patch.customRoles };
    }
    if (typeof patch.aegisKey === 'string') this.data.aegisKey = patch.aegisKey.trim();
    if (typeof patch.aegisApiBase === 'string' && patch.aegisApiBase.trim()) this.data.aegisApiBase = patch.aegisApiBase.trim();
    if (typeof patch.aegisSnapshotRoot === 'string') this.data.aegisSnapshotRoot = patch.aegisSnapshotRoot.trim();
    if (typeof patch.aegisSemanticAudit === 'boolean') this.data.aegisSemanticAudit = patch.aegisSemanticAudit;
    if (typeof patch.aegisAuditorProvider === 'string') this.data.aegisAuditorProvider = patch.aegisAuditorProvider;
    if (typeof patch.aegisDailyCalls === 'number' && patch.aegisDailyCalls >= 10) this.data.aegisDailyCalls = Math.round(patch.aegisDailyCalls);
    if (Array.isArray(patch.aegisDisabledRules)) this.data.aegisDisabledRules = patch.aegisDisabledRules;

    writeJsonAtomic(this.filePath, this.data);
    return this.data;
  }
}

module.exports = { SettingsStore, DEFAULT_SETTINGS };
