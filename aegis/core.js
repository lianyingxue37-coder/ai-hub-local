'use strict';

/**
 * Aegis-MCP 同源零信任安全内核（与 aegis-mcp-guard CLI 100% 共享 ~/.aegis 状态目录）
 * 包含：
 * - RuleEngine (12 条高危正则拦截 + 工具黑白名单)
 * - Budget (日调用上限 & 成本硬熔断，读写 ~/.aegis/state.json)
 * - Audit (SHA-256 参数脱敏摘要审计，读写 ~/.aegis/audit.jsonl)
 * - SnapshotStore (文件修改前原子快照与 SHA-256 校验一键回滚，读写 ~/.aegis/snapshots/)
 * - resolveLicense (直连 Render 生产后端 aegis-mcp-u7o1.onrender.com，支持 24h 缓存 + 7 天离线宽限)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const AEGIS_HOME = process.env.AEGIS_HOME || path.join(os.homedir(), '.aegis');
const DEFAULT_API_BASE = process.env.AEGIS_API_BASE || 'https://aegis-mcp-u7o1.onrender.com';
const PRICING_SITE_URL = 'https://lianyingxue37-coder.github.io/aegis-mcp/';
const DEFAULT_RULES_FILE = path.join(__dirname, 'rules.json');

function ensureHome() {
  fs.mkdirSync(AEGIS_HOME, { recursive: true });
}

function safeStringify(value) {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value ?? '');
  } catch {
    return String(value);
  }
}

function digestShort(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16);
}

// ─── 1. 规则引擎 ──────────────────────────────────────────
class RuleEngine {
  constructor(options = {}) {
    this.rules = [];
    this.allowTools = new Set(options.allowTools || []);
    this.denyTools = new Set(options.denyTools || []);
    this.disabled = new Set(options.disabledRules || []);
    this.reload(options.rulesFile || DEFAULT_RULES_FILE);
  }

  reload(file = DEFAULT_RULES_FILE) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    this.rules = (raw.rules || []).map((r) => ({
      ...r,
      re: new RegExp(String(r.argRegex).replace(/^\(\?i\)/, ''), 'i'),
    }));
    return this.rules.length;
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

  evaluate(toolName, args) {
    const name = String(toolName || '');
    const payload = safeStringify(args);

    if (this.denyTools.has(name)) {
      return { decision: 'block', rule: null, reason: `工具 "${name}" 已被策略显式禁止` };
    }
    if (this.allowTools.has(name)) {
      return { decision: 'allow', rule: null, reason: `工具 "${name}" 已在白名单` };
    }

    let worst = null;
    const rank = { allow: 0, ask: 1, block: 2 };
    for (const rule of this.rules) {
      if (this.disabled.has(rule.id)) continue;
      rule.re.lastIndex = 0;
      if (!rule.re.test(payload)) continue;
      if (!worst || rank[rule.action] > rank[worst.action]) worst = rule;
    }
    if (!worst) return { decision: 'allow', rule: null, reason: '未命中高危规则' };
    return {
      decision: worst.action,
      rule: { id: worst.id, name: worst.name, severity: worst.severity, action: worst.action },
      reason: `命中规则 ${worst.id}（${worst.name}）`,
    };
  }
}

// ─── 2. 日预算与调用硬熔断 ────────────────────────────────
class Budget {
  constructor(limits = {}) {
    this.stateFile = path.join(AEGIS_HOME, 'state.json');
    this.setLimits(limits);
  }

  setLimits(limits = {}) {
    this.limits = {
      dailyCalls: Number(limits.dailyCalls ?? 1000),
      dailyCostUsd: Number(limits.dailyCostUsd ?? 0),
      costPerCallUsd: Number(limits.costPerCallUsd ?? 0.002),
    };
  }

  _today() {
    return new Date().toISOString().slice(0, 10);
  }

  _load() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return { days: {} };
    }
  }

  _save(st) {
    ensureHome();
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, this.stateFile);
  }

  snapshot() {
    const st = this._load();
    const d = st.days[this._today()] || { calls: 0, blocked: 0, costUsd: 0 };
    return {
      date: this._today(),
      calls: d.calls || 0,
      blocked: d.blocked || 0,
      costUsd: Number((d.costUsd || 0).toFixed(4)),
      limits: this.limits,
    };
  }

  check() {
    const snap = this.snapshot();
    if (this.limits.dailyCalls > 0 && snap.calls >= this.limits.dailyCalls) {
      return { allowed: false, reason: `已达今日调用熔断上限 (${snap.calls}/${this.limits.dailyCalls})`, snapshot: snap };
    }
    if (this.limits.dailyCostUsd > 0 && snap.costUsd >= this.limits.dailyCostUsd) {
      return { allowed: false, reason: `已达今日成本熔断上限 ($${snap.costUsd}/$${this.limits.dailyCostUsd})`, snapshot: snap };
    }
    return { allowed: true, reason: 'ok', snapshot: snap };
  }

  record({ blocked = false } = {}) {
    const st = this._load();
    const day = this._today();
    st.days[day] = st.days[day] || { calls: 0, blocked: 0, costUsd: 0 };
    st.days[day].calls += 1;
    if (blocked) st.days[day].blocked += 1;
    else st.days[day].costUsd += this.limits.costPerCallUsd;
    const keys = Object.keys(st.days).sort();
    while (keys.length > 30) delete st.days[keys.shift()];
    this._save(st);
    return this.snapshot();
  }
}

// ─── 3. 脱敏审计日志 (audit.jsonl) ────────────────────────
class Audit {
  constructor() {
    this.file = path.join(AEGIS_HOME, 'audit.jsonl');
    ensureHome();
  }

  write(entry) {
    const rec = { ts: new Date().toISOString(), ...entry };
    fs.appendFileSync(this.file, `${JSON.stringify(rec)}\n`, 'utf8');
    return rec;
  }

  tail(n = 30) {
    try {
      if (!fs.existsSync(this.file)) return [];
      const lines = fs.readFileSync(this.file, 'utf8').trim().split('\n').filter(Boolean);
      return lines
        .slice(-n)
        .reverse()
        .map((l) => {
          try { return JSON.parse(l); } catch { return null; }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }
}

// ─── 4. 文件原子快照与一键回滚 (兼容 ~/.aegis/snapshots) ──
const FILE_TOOLS = new Set(['write_file', 'edit_file', 'delete_file', 'remove_file', 'aegis_guarded_write']);
const MAX_SNAP_BYTES = 10 * 1024 * 1024;
const MAX_SNAPSHOTS = 50;
const SNAP_ID_RE = /^\d{13}-[0-9a-f-]{36}$/;

function isInside(root, target) {
  const rel = path.relative(root, target);
  return Boolean(rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

class SnapshotManager {
  constructor() {
    this.storeDir = path.resolve(AEGIS_HOME, 'snapshots');
    fs.mkdirSync(this.storeDir, { recursive: true });
  }

  list() {
    if (!fs.existsSync(this.storeDir)) return [];
    const entries = fs.readdirSync(this.storeDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && SNAP_ID_RE.test(e.name))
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

  captureFile(rootDir, requestedPath, toolName = 'aegis_guarded_write') {
    if (!FILE_TOOLS.has(toolName)) return null;
    if (!rootDir || !fs.existsSync(rootDir)) return null;
    const realRoot = fs.realpathSync(rootDir);
    const fullFile = path.resolve(realRoot, requestedPath);
    if (!isInside(realRoot, fullFile)) throw new Error('目标文件路径超出受保护工作区目录');
    if (!fs.existsSync(fullFile)) return null; // 全新创建的文件无旧版本可拍快照

    const stat = fs.lstatSync(fullFile);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (stat.size > MAX_SNAP_BYTES) throw new Error('文件超过 10MB 快照上限');

    const bytes = fs.readFileSync(fullFile);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const id = `${Date.now()}-${crypto.randomUUID()}`;
    const dir = path.join(this.storeDir, id);
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'data'), bytes, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        root: realRoot,
        file: path.relative(realRoot, fullFile),
        mode: stat.mode & 0o777,
        sha256,
      }),
      { flag: 'wx', mode: 0o600 }
    );

    // 自动清理超出 50 份的最旧快照
    const allIds = fs.readdirSync(this.storeDir).filter((n) => SNAP_ID_RE.test(n)).sort();
    while (allIds.length > MAX_SNAPSHOTS) {
      const oldest = allIds.shift();
      this._removeDir(path.join(this.storeDir, oldest));
    }
    return id;
  }

  restore(id) {
    if (!SNAP_ID_RE.test(String(id || ''))) throw new Error('无效的快照 ID');
    const dir = path.join(this.storeDir, id);
    if (!fs.existsSync(dir)) throw new Error('快照不存在或已被清理');
    const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const realRoot = fs.realpathSync(mf.root);
    const targetFile = path.resolve(realRoot, mf.file);
    if (!isInside(realRoot, targetFile)) throw new Error('快照恢复路径越界，已拒绝');

    const bytes = fs.readFileSync(path.join(dir, 'data'));
    const actualHash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== mf.sha256) throw new Error('快照 SHA-256 完整性校验失败');

    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    const tmp = path.join(path.dirname(targetFile), `.aegis-restore-${crypto.randomUUID()}`);
    try {
      fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: (mf.mode || 0o666) & 0o777 });
      fs.renameSync(tmp, targetFile);
    } finally {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    }
    return { restoredFile: targetFile, relativeFile: mf.file };
  }

  _removeDir(dir) {
    for (const f of ['manifest.json', 'data']) {
      try { fs.unlinkSync(path.join(dir, f)); } catch {}
    }
    try { fs.rmdirSync(dir); } catch {}
  }
}

// ─── 5. License 商业授权校验 (直连 Render 计费后端) ───────
const TIERS = {
  community: { tier: 'community', label: 'Community 社区免费版', dailyCalls: 1000, approval: true, semanticAudit: true, snapshot: true },
  pro: { tier: 'pro', label: 'Pro 专业版', dailyCalls: 50000, approval: true, semanticAudit: true, snapshot: true },
  team: { tier: 'team', label: 'Lifetime / Team 买断版', dailyCalls: 999999, approval: true, semanticAudit: true, snapshot: true },
};

function requestJson(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { timeout: 10000 }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: data ? JSON.parse(data) : null }); }
        catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('授权服务器连接超时（可能处于冷启动，请稍后重试）')));
    req.on('error', reject);
  });
}

async function resolveLicense({ key, apiBase, forceRefresh = false } = {}) {
  const cacheFile = path.join(AEGIS_HOME, 'license.json');
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}

  const licenseKey = String(key ?? cached?.key ?? process.env.AEGIS_KEY ?? '').trim();
  const base = String(apiBase || DEFAULT_API_BASE).replace(/\/$/, '');

  if (!licenseKey) {
    return { ...TIERS.community, source: 'no-key', key: '', apiBase: base, pricingUrl: PRICING_SITE_URL };
  }

  const cacheValid = cached && cached.key === licenseKey && (!cached.expiresAt || Date.parse(cached.expiresAt) > Date.now());
  if (!forceRefresh && cacheValid && Date.now() - (cached.checkedAt || 0) < 24 * 3600 * 1000 && !cached.invalid) {
    const t = TIERS[cached.tier] || TIERS.community;
    return { ...t, source: 'cache', key: licenseKey, expiresAt: cached.expiresAt || null, apiBase: base, pricingUrl: PRICING_SITE_URL };
  }

  try {
    const res = await requestJson(`${base}/api/license/verify?key=${encodeURIComponent(licenseKey)}`);
    if (res.status === 200 && res.json?.valid) {
      const tierKey = TIERS[res.json.tier] ? res.json.tier : 'pro';
      const record = {
        key: licenseKey,
        tier: tierKey,
        checkedAt: Date.now(),
        expiresAt: res.json.expiresAt || null,
        autoRollback: res.json.autoRollback === true,
      };
      ensureHome();
      fs.writeFileSync(cacheFile, JSON.stringify(record, null, 2));
      return { ...TIERS[tierKey], source: 'server', key: licenseKey, expiresAt: record.expiresAt, apiBase: base, pricingUrl: PRICING_SITE_URL };
    }
    if (res.status === 200 && res.json?.valid === false) {
      ensureHome();
      fs.writeFileSync(cacheFile, JSON.stringify({ key: licenseKey, tier: 'community', checkedAt: Date.now(), invalid: true }, null, 2));
      return { ...TIERS.community, source: 'invalid', key: licenseKey, apiBase: base, pricingUrl: PRICING_SITE_URL };
    }
  } catch {
    if (cacheValid && Date.now() - (cached.checkedAt || 0) < 7 * 24 * 3600 * 1000 && !cached.invalid) {
      const t = TIERS[cached.tier] || TIERS.community;
      return { ...t, source: 'offline-grace', key: licenseKey, expiresAt: cached.expiresAt || null, apiBase: base, pricingUrl: PRICING_SITE_URL };
    }
  }

  return { ...TIERS.community, source: 'unverified', key: licenseKey, apiBase: base, pricingUrl: PRICING_SITE_URL };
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
