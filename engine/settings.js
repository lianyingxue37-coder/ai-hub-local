/**
 * 用户配置管理模块（持久化至 data/settings.json）
 * 允许任意 Windows 用户在前端界面自定义各 AI 客户端路径、CDP 端口、超时和协作角色提示词
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  theme: 'dark',
  visualTier: 'lite', // 'lite' (默认低内存 CSS 光学玻璃) | 'flagship' (WebGL2 真折射透镜 + 空闲停帧)
  timeoutSeconds: 180,
  customApps: {
    // providerId: { exePath: "", cdpPort: 9231 }
  },
  customRoles: {
    // 0: "自定义主笔提示词..."
  },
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
      };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    }
  }

  get() {
    return this.data;
  }

  update(patch = {}) {
    if (patch.theme === 'light' || patch.theme === 'dark') {
      this.data.theme = patch.theme;
    }
    if (patch.visualTier === 'lite' || patch.visualTier === 'flagship') {
      this.data.visualTier = patch.visualTier;
    }
    if (typeof patch.timeoutSeconds === 'number' && patch.timeoutSeconds >= 30 && patch.timeoutSeconds <= 600) {
      this.data.timeoutSeconds = Math.round(patch.timeoutSeconds);
    }
    if (patch.customApps && typeof patch.customApps === 'object') {
      this.data.customApps = { ...this.data.customApps, ...patch.customApps };
    }
    if (patch.customRoles && typeof patch.customRoles === 'object') {
      this.data.customRoles = { ...this.data.customRoles, ...patch.customRoles };
    }
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    return this.data;
  }
}

module.exports = { SettingsStore, DEFAULT_SETTINGS };
