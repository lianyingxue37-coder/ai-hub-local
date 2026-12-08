'use strict';

/**
 * Aegis-MCP 薄适配层（直接委托给 scripts/sync-aegis-core.js 同步的 ./vendor/* 单一事实源模块）
 * 确保与 aegis-mcp-guard CLI 行为、正则、原子写入逻辑 100% 一致，零双仓代码分叉。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { RuleEngine: VendorRuleEngine, digest: digestShort, safeStringify } = require('./vendor/rules');
const { Budget: VendorBudget } = require('./vendor/budget');
const { Audit: VendorAudit } = require('./vendor/audit');
const { SnapshotStore } = require('./vendor/snapshots');
const { resolveLicense: vendorResolveLicense } = require('./vendor/license');

const AEGIS_HOME = process.env.AEGIS_HOME || path.join(os.homedir(), '.aegis');
const DEFAULT_API_BASE = process.env.AEGIS_API_BASE || 'https://aegis-mcp-u7o1.onrender.com';
const PRICING_SITE_URL = 'https://lianyingxue37-coder.github.io/aegis-mcp/';
const DEFAULT_RULES_FILE = path.join(__dirname, 'rules.json');

class RuleEngine extends VendorRuleEngine {
  constructor(options = {}) {
    super({ ...options, rulesFile: options.rulesFile || DEFAULT_RULES_FILE });
  }

  listRules() {
    return this.rules.map((r) => ({
      id: r.id,
      name: r.name,
      severity: r.severity,
      action: r.action,
      disabled: this.disabled.has(r.id),
    }));
  }

  toggleRule(ruleId, enabled) {
    if (enabled) this.disabled.delete(ruleId);
    else this.disabled.add(ruleId);
  }
}

class Budget extends VendorBudget {
  setLimits(limits = {}) {
    this.limits = {
      dailyCalls: Number(limits.dailyCalls ?? this.limits?.dailyCalls ?? 1000),
      dailyCostUsd: Number(limits.dailyCostUsd ?? this.limits?.dailyCostUsd ?? 0),
      costPerCallUsd: Number(limits.costPerCallUsd ?? this.limits?.costPerCallUsd ?? 0.002),
    };
  }
}

class Audit extends VendorAudit {
  tailNewestFirst(n = 30) {
    return this.tail(n).reverse();
  }
}

class SnapshotManager {
  constructor() {
    this.storeDir = path.resolve(AEGIS_HOME, 'snapshots');
    fs.mkdirSync(this.storeDir, { recursive: true, mode: 0o700 });
  }

  _storeForRoot(rootDir) {
    return new SnapshotStore(rootDir, AEGIS_HOME);
  }

  list() {
    if (!fs.existsSync(this.storeDir)) return [];
    const entries = fs
      .readdirSync(this.storeDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d{13}-[0-9a-f-]{36}$/.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse();

    const out = [];
    for (const id of entries) {
      try {
        const mf = JSON.parse(fs.readFileSync(path.join(this.storeDir, id, 'manifest.json'), 'utf8'));
        const ts = Number(id.split('-')[0]) || Date.now();
        const dataStat = fs.statSync(path.join(this.storeDir, id, 'data'));
        out.push({
          id,
          createdAt: ts,
          root: mf.root,
          file: mf.file,
          sha256: String(mf.sha256 || '').slice(0, 16),
          sizeBytes: dataStat.size,
        });
      } catch {}
    }
    return out;
  }

  captureFile(rootDir, requestedPath, toolName = 'write_file') {
    if (!rootDir || !fs.existsSync(rootDir)) return null;
    const mappedTool = toolName === 'aegis_guarded_write' ? 'write_file' : toolName;
    const store = this._storeForRoot(rootDir);
    return store.capture(mappedTool, { path: requestedPath });
  }

  restore(id) {
    const mfPath = path.join(this.storeDir, String(id || ''), 'manifest.json');
    if (!fs.existsSync(mfPath)) throw new Error('快照不存在或已被清理');
    const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    const store = this._storeForRoot(mf.root);
    const restoredFile = store.restore(id);
    return { restoredFile, relativeFile: mf.file };
  }
}

const TIER_LABELS = {
  community: 'Community 社区免费版',
  pro: 'Pro 专业版',
  team: 'Lifetime / Team 买断版',
};

async function resolveLicense({ key, apiBase, forceRefresh = false } = {}) {
  const cacheFile = path.join(AEGIS_HOME, 'license.json');
  let cachedKey = '';
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    cachedKey = raw?.key || '';
    if (forceRefresh && raw) {
      // 强制刷新：将 checkedAt 置 0 后走 vendor 原子写逻辑重新向服务端核验
      raw.checkedAt = 0;
      const tmp = `${cacheFile}.${process.pid}.refresh.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, cacheFile);
    }
  } catch {}

  const effectiveKey = key !== undefined ? String(key).trim() : cachedKey;
  const base = String(apiBase || DEFAULT_API_BASE).replace(/\/$/, '');
  const res = await vendorResolveLicense({ key: effectiveKey, apiBase: base });
  return {
    ...res,
    label: TIER_LABELS[res.tier] || TIER_LABELS.community,
    dailyCalls: Number.isFinite(res.dailyCalls) ? res.dailyCalls : 999999,
    apiBase: base,
    pricingUrl: PRICING_SITE_URL,
  };
}

module.exports = {
  AEGIS_HOME,
  DEFAULT_API_BASE,
  PRICING_SITE_URL,
  RuleEngine,
  Budget,
  Audit,
  SnapshotManager,
  resolveLicense,
  digestShort,
  safeStringify,
};
