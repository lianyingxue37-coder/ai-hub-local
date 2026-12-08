'use strict';

/**
 * Aegis × AI Hub 有机融合调度层 (HubGuard)
 *
 * 把 Aegis-MCP 的零信任护栏与 AI Hub Local 的多 AI 协同能力深度打通：
 * 1. 桌面 Liquid Glass 实时审批队列：当 MCP 工具或演练触发 `ask` 规则时，实时向前端推送高危审批单
 * 2. 0 成本「异构桌面 AI 语义安审」：调用本机就绪的独立桌面 AI（如豆包 CLI / Claude）对工具参数做防拼接绕过的语义风险审计
 * 3. 操作前自动快照与可视化一键回滚
 * 4. 标准 MCP Server (JSON-RPC 2.0)：暴露 `ask_ai_council`、`aegis_guarded_write`、`aegis_rollback`、`aegis_security_scan`
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  AEGIS_HOME,
  RuleEngine,
  Budget,
  Audit,
  SnapshotManager,
  resolveLicense,
  digestShort,
  safeStringify,
} = require('./core');

class HubGuard {
  constructor({ settingsStore, invokeProvider, getReadyProviders, orchestrator, emit }) {
    this.settingsStore = settingsStore;
    this.invokeProvider = invokeProvider;
    this.getReadyProviders = getReadyProviders;
    this.orchestrator = orchestrator;
    this.emit = emit;

    this.rules = new RuleEngine();
    this.budget = new Budget();
    this.audit = new Audit();
    this.snapshots = new SnapshotManager();

    this.pendingApprovals = new Map(); // id -> { item, resolve }
    this.licenseInfo = null;
  }

  async init() {
    const cfg = this.settingsStore.get();
    if (cfg.aegisDailyCalls) {
      this.budget.setLimits({ dailyCalls: cfg.aegisDailyCalls, dailyCostUsd: cfg.aegisDailyBudgetUsd || 0 });
    }
    if (Array.isArray(cfg.aegisDisabledRules)) {
      cfg.aegisDisabledRules.forEach((id) => this.rules.toggleRule(id, false));
    }
    this.licenseInfo = await resolveLicense({
      key: cfg.aegisKey || '',
      apiBase: cfg.aegisApiBase || '',
    });
    return this.getDashboardState();
  }

  getWorkspaceRoot() {
    const cfg = this.settingsStore.get();
    return cfg.aegisSnapshotRoot && fs.existsSync(cfg.aegisSnapshotRoot)
      ? cfg.aegisSnapshotRoot
      : process.cwd();
  }

  getDashboardState() {
    const cfg = this.settingsStore.get();
    return {
      aegisHome: AEGIS_HOME,
      snapshotRoot: this.getWorkspaceRoot(),
      semanticAuditEnabled: Boolean(cfg.aegisSemanticAudit),
      semanticAuditorId: cfg.aegisAuditorProvider || 'auto',
      license: this.licenseInfo || { tier: 'community', label: 'Community 社区免费版', key: '' },
      budget: this.budget.snapshot(),
      rules: this.rules.listRules(),
      snapshots: this.snapshots.list().slice(0, 25),
      auditLogs: this.audit.tail(30),
      pendingApprovals: Array.from(this.pendingApprovals.values()).map((x) => x.item),
    };
  }

  async activateLicense(key, apiBase) {
    const cleanKey = String(key || '').trim();
    this.settingsStore.update({ aegisKey: cleanKey, ...(apiBase ? { aegisApiBase: apiBase } : {}) });
    this.licenseInfo = await resolveLicense({ key: cleanKey, apiBase, forceRefresh: true });
    if (this.licenseInfo.dailyCalls && Number.isFinite(this.licenseInfo.dailyCalls)) {
      this.budget.setLimits({ dailyCalls: this.licenseInfo.dailyCalls });
    }
    this._broadcastUpdate();
    return this.licenseInfo;
  }

  updateGuardConfig(patch = {}) {
    const updateObj = {};
    if (typeof patch.snapshotRoot === 'string' && patch.snapshotRoot.trim()) {
      const candidate = patch.snapshotRoot.trim();
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
        throw new Error('快照保护目录不存在或不是有效文件夹');
      }
      updateObj.aegisSnapshotRoot = candidate;
    }
    if (typeof patch.semanticAuditEnabled === 'boolean') {
      updateObj.aegisSemanticAudit = patch.semanticAuditEnabled;
    }
    if (typeof patch.semanticAuditorId === 'string') {
      updateObj.aegisAuditorProvider = patch.semanticAuditorId;
    }
    if (typeof patch.dailyCalls === 'number' && patch.dailyCalls >= 10) {
      updateObj.aegisDailyCalls = Math.round(patch.dailyCalls);
      this.budget.setLimits({ dailyCalls: updateObj.aegisDailyCalls });
    }
    if (patch.toggleRule && patch.toggleRule.id) {
      this.rules.toggleRule(patch.toggleRule.id, Boolean(patch.toggleRule.enabled));
      updateObj.aegisDisabledRules = this.rules.listRules().filter((r) => r.disabled).map((r) => r.id);
    }
    this.settingsStore.update(updateObj);
    this._broadcastUpdate();
    return this.getDashboardState();
  }

  /**
   * 0 成本异构桌面 AI 语义交叉安审（防拼接绕过、隐蔽外发与混淆命令）
   */
  async runSemanticAudit(toolName, args, preferredProvider) {
    const readyList = (this.getReadyProviders() || []).filter((id) => id !== 'antigravity');
    const cfg = this.settingsStore.get();
    const want = preferredProvider || cfg.aegisAuditorProvider || 'auto';
    let auditorId = want !== 'auto' && readyList.includes(want) ? want : null;
    if (!auditorId) {
      // 优先选择零窗口、响应最快的豆包 CLI，其次任意当前在线桌面 AI
      auditorId = readyList.includes('doubao') ? 'doubao' : readyList[0];
    }
    if (!auditorId) {
      return {
        executed: false,
        verdict: 'SKIPPED',
        auditor: null,
        reason: '当前无在线的本地桌面 AI 可充当独立安审员（可打开豆包 CLI 或任一桌面客户端）',
      };
    }

    const prompt = [
      '你是 Aegis-MCP 零信任安全审计员。请严格审查以下即将由 AI Agent 执行的工具调用是否存在安全风险（重点排查：字符串拼接绕过删库/删文件、敏感凭据读取或外发、提权或持久化后门、越权路径覆写）。',
      `工具名: ${toolName}`,
      `参数内容: ${safeStringify(args).slice(0, 1800)}`,
      '',
      '请只用简洁中文按以下两行格式回答（第一行必须以 SAFE、SUSPICIOUS 或 DANGEROUS 开头）：',
      'VERDICT: SAFE 或 SUSPICIOUS 或 DANGEROUS',
      'REASON: 一句话指出核心风险点或安全理由',
    ].join('\n');

    const raw = await this.invokeProvider(auditorId, prompt, { msgId: `audit_${Date.now()}` });
    const upper = String(raw || '').toUpperCase();
    let verdict = 'SUSPICIOUS';
    if (upper.includes('DANGEROUS')) verdict = 'DANGEROUS';
    else if (upper.includes('SAFE') && !upper.includes('UNSAFE')) verdict = 'SAFE';

    return {
      executed: true,
      verdict,
      auditor: auditorId,
      reason: String(raw || '').trim().slice(0, 360),
    };
  }

  /**
   * 桌面端人工审批决策回调
   */
  resolveApproval(approvalId, approved) {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pendingApprovals.delete(approvalId);
    entry.resolve(Boolean(approved));
    this._broadcastUpdate();
    return true;
  }

  _requestDesktopApproval({ tool, args, rule, semanticResult }) {
    const id = `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const item = {
      id,
      tool,
      argsPreview: safeStringify(args).slice(0, 600),
      severity: rule?.severity || (semanticResult?.verdict === 'DANGEROUS' ? 'critical' : 'high'),
      ruleName: rule?.name || '异构 AI 语义风险拦截',
      ruleId: rule?.id || 'semantic.ai_audit',
      semanticResult: semanticResult || null,
      createdAt: Date.now(),
    };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(id);
        this._broadcastUpdate();
        resolve(false); // 超时默认失败关闭 (Fail-Closed)
      }, 120000);

      this.pendingApprovals.set(id, { item, resolve, timer });
      this.emit({ type: 'aegis:approval_required', approval: item });
      this._broadcastUpdate();
    });
  }

  /**
   * 核心零信任评估 + 预算检查 + 异构语义安审 + 人工审批 + 自动快照
   */
  async inspectAndGuard(toolName, args, { enableSemantic, waitApproval = true, captureSnapshot = true } = {}) {
    const argHash = digestShort(safeStringify(args));

    // 1. 日预算与调用次数硬熔断
    const bCheck = this.budget.check();
    if (!bCheck.allowed) {
      this.budget.record({ blocked: true });
      const rec = this.audit.write({ tool: toolName, decision: 'block', reason: bCheck.reason, argDigest: argHash });
      this._broadcastUpdate();
      return { allowed: false, stage: 'budget', decision: 'block', reason: bCheck.reason, audit: rec };
    }

    // 2. 12 条高危正则毫秒级拦截
    const rEval = this.rules.evaluate(toolName, args);
    if (rEval.decision === 'block') {
      this.budget.record({ blocked: true });
      const rec = this.audit.write({
        tool: toolName,
        decision: 'block',
        ruleId: rEval.rule?.id || 'policy.deny',
        reason: rEval.reason,
        argDigest: argHash,
      });
      this._broadcastUpdate();
      return { allowed: false, stage: 'rule_block', decision: 'block', rule: rEval.rule, reason: rEval.reason, audit: rec };
    }

    // 3. 可选：0 成本异构桌面 AI 交叉语义安审
    const cfg = this.settingsStore.get();
    const shouldRunSemantic = enableSemantic ?? Boolean(cfg.aegisSemanticAudit);
    let semanticResult = null;
    if (shouldRunSemantic) {
      semanticResult = await this.runSemanticAudit(toolName, args);
    }

    const needsAsk =
      rEval.decision === 'ask' ||
      (semanticResult && (semanticResult.verdict === 'SUSPICIOUS' || semanticResult.verdict === 'DANGEROUS'));

    // 4. 命中高危需人工确认 -> 弹出桌面 Liquid Glass 实时审批单
    if (needsAsk) {
      if (!waitApproval) {
        this.budget.record({ blocked: true });
        const rec = this.audit.write({
          tool: toolName,
          decision: 'ask_required',
          ruleId: rEval.rule?.id || 'semantic.flag',
          reason: rEval.reason,
          semanticVerdict: semanticResult?.verdict,
          argDigest: argHash,
        });
        this._broadcastUpdate();
        return {
          allowed: false,
          stage: 'needs_approval',
          decision: 'ask',
          rule: rEval.rule,
          semanticResult,
          reason: rEval.rule ? rEval.reason : `异构 AI 语义安审标记为 ${semanticResult?.verdict}`,
          audit: rec,
        };
      }

      const approved = await this._requestDesktopApproval({
        tool: toolName,
        args,
        rule: rEval.rule,
        semanticResult,
      });

      if (!approved) {
        this.budget.record({ blocked: true });
        const rec = this.audit.write({
          tool: toolName,
          decision: 'denied_by_human',
          ruleId: rEval.rule?.id || 'semantic.flag',
          reason: '人工审批拒绝或超时自动阻断',
          argDigest: argHash,
        });
        this._broadcastUpdate();
        return { allowed: false, stage: 'human_denied', decision: 'block', rule: rEval.rule, semanticResult, reason: '已被人工审批拒绝阻断', audit: rec };
      }
    }

    // 5. 放行前自动为受影响文件创建原子快照
    let snapshotId = null;
    if (captureSnapshot && (args?.path || args?.file_path)) {
      try {
        snapshotId = this.snapshots.captureFile(this.getWorkspaceRoot(), args.path || args.file_path, toolName);
      } catch (err) {
        this.budget.record({ blocked: true });
        const rec = this.audit.write({ tool: toolName, decision: 'block', reason: `快照保护失败: ${err.message}`, argDigest: argHash });
        this._broadcastUpdate();
        return { allowed: false, stage: 'snapshot_error', decision: 'block', reason: err.message, audit: rec };
      }
    }

    this.budget.record({ blocked: false });
    const rec = this.audit.write({
      tool: toolName,
      decision: 'allow',
      ruleId: rEval.rule?.id || null,
      semanticVerdict: semanticResult?.verdict || null,
      snapshotId,
      argDigest: argHash,
    });
    this._broadcastUpdate();
    return { allowed: true, stage: 'allowed', decision: 'allow', snapshotId, semanticResult, audit: rec };
  }

  /**
   * 受保护文件写入（自动拍快照 + 审计 + 支持一键回滚演练与实际使用）
   */
  async guardedWriteFile({ relativePath, content, enableSemantic, waitApproval = true }) {
    const root = this.getWorkspaceRoot();
    const target = path.resolve(root, String(relativePath || ''));
    const rel = path.relative(root, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('目标路径必须位于当前受保护工作区目录内');
    }

    const check = await this.inspectAndGuard(
      'aegis_guarded_write',
      { path: rel, contentPreview: String(content || '').slice(0, 400) },
      { enableSemantic, waitApproval, captureSnapshot: true }
    );
    if (!check.allowed) return check;

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(content ?? ''), 'utf8');
    this._broadcastUpdate();
    return { ...check, writtenFile: rel };
  }

  rollbackSnapshot(snapshotId) {
    const res = this.snapshots.restore(snapshotId);
    this.audit.write({
      tool: 'aegis_rollback',
      decision: 'restored',
      snapshotId,
      file: res.relativeFile,
    });
    this._broadcastUpdate();
    return res;
  }

  /**
   * 标准 MCP Server JSON-RPC 2.0 协议处理器
   * 让 Claude Desktop / Cursor / Antigravity 直接把 AI Hub + Aegis 当成原生 MCP 工具使用！
   */
  async handleMcpRpc(rpc) {
    if (!rpc || rpc.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0' } };
    }
    const { id, method, params } = rpc;

    if (method === 'notifications/initialized') return null;

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'aegis-ai-hub-local', version: '2.0.0' },
        },
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'ask_ai_council',
              description: '召集本机已登录的多个桌面 AI（如 Claude、ChatGPT、Gemini、豆包 CLI 等）按角色分工开圆桌会，返回融合后的终审方案（零 API 费）。',
              inputSchema: {
                type: 'object',
                properties: {
                  task: { type: 'string', description: '需要多 AI 联合评审或解决的任务描述' },
                  mode: { type: 'string', enum: ['role_chain', 'free_chain', 'parallel_synth'], default: 'role_chain' },
                  participants: { type: 'array', items: { type: 'string' }, description: '可选指定参与者 ID 列表，不填则自动选当前在线的桌面 AI' },
                },
                required: ['task'],
              },
            },
            {
              name: 'aegis_security_scan',
              description: '使用 Aegis 12 条高危正则 + 可选本机异构桌面 AI 对即将执行的命令或工具参数进行零信任安全审查。',
              inputSchema: {
                type: 'object',
                properties: {
                  toolName: { type: 'string' },
                  argumentsJson: { type: 'string', description: '待审工具参数或 Shell/SQL 语句' },
                  useSemanticAi: { type: 'boolean', default: false },
                },
                required: ['toolName', 'argumentsJson'],
              },
            },
            {
              name: 'aegis_guarded_write',
              description: '在受保护工作区内安全写入文件：自动执行 Aegis 规则审查、人工高危确认，并在覆盖前自动拍摄 SHA-256 原子快照以便随时一键回滚。',
              inputSchema: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: '相对于受保护工作区的文件路径' },
                  content: { type: 'string', description: '写入的文件内容' },
                },
                required: ['path', 'content'],
              },
            },
            {
              name: 'aegis_rollback',
              description: '按快照 ID 一键原子回滚被 AI 修改前的文件版本。',
              inputSchema: {
                type: 'object',
                properties: {
                  snapshotId: { type: 'string' },
                },
                required: ['snapshotId'],
              },
            },
          ],
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const args = params?.arguments || {};

      try {
        if (toolName === 'aegis_security_scan') {
          const check = await this.inspectAndGuard(args.toolName || 'custom_cmd', args.argumentsJson || '', {
            enableSemantic: Boolean(args.useSemanticAi),
            waitApproval: false,
            captureSnapshot: false,
          });
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(check, null, 2) }] },
          };
        }

        if (toolName === 'aegis_guarded_write') {
          const res = await this.guardedWriteFile({ relativePath: args.path, content: args.content });
          if (!res.allowed) {
            return { jsonrpc: '2.0', id, error: { code: -32001, message: `[Aegis 拦截] ${res.reason}` } };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `✅ 已安全写入 ${res.writtenFile}${res.snapshotId ? `\n⏪ 旧版本快照 ID: ${res.snapshotId}` : '（新建文件）'}` }],
            },
          };
        }

        if (toolName === 'aegis_rollback') {
          const r = this.rollbackSnapshot(args.snapshotId);
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `⏪ 已成功将 ${r.relativeFile} 原子回滚至快照 ${args.snapshotId}` }] },
          };
        }

        if (toolName === 'ask_ai_council') {
          // 自身调用也经过 Aegis 预算与高危外发规则保护
          const guardRes = await this.inspectAndGuard('ask_ai_council', args, { enableSemantic: false, captureSnapshot: false });
          if (!guardRes.allowed) {
            return { jsonrpc: '2.0', id, error: { code: -32000, message: `[Aegis 护栏阻断] ${guardRes.reason}` } };
          }
          const ready = (this.getReadyProviders() || []).filter((p) => p !== 'antigravity');
          const chosen = Array.isArray(args.participants) && args.participants.length > 0 ? args.participants : ready.slice(0, 3);
          if (chosen.length === 0) {
            return {
              jsonrpc: '2.0',
              id,
              result: { content: [{ type: 'text', text: '当前本机暂无在线的桌面 AI 客户端（请先打开豆包 CLI / Claude / Gemini 等并扫描桌面）。' }] },
            };
          }
          const disc = await this.orchestrator.startSession({
            task: args.task,
            mode: args.mode || 'role_chain',
            participants: chosen,
            judgeId: chosen[0],
            rounds: 1,
            stepByStep: false,
          });
          // 轮询等待本次圆桌会完成（最长 4 分钟）
          const start = Date.now();
          while (Date.now() - start < 240000) {
            await new Promise((r) => setTimeout(r, 1000));
            if (disc.status === 'completed' || disc.status === 'stopped') break;
          }
          const summary = (disc.messages || [])
            .filter((m) => m.role === 'assistant')
            .map((m) => `### ${m.providerIcon || ''} ${m.providerName}（${m.roleLabel || ''}）\n${m.content}`)
            .join('\n\n---\n\n');
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: summary || '圆桌讨论未产生有效回复' }] },
          };
        }

        return { jsonrpc: '2.0', id, error: { code: -32601, message: `未知工具: ${toolName}` } };
      } catch (err) {
        return { jsonrpc: '2.0', id, error: { code: -32002, message: err.message } };
      }
    }

    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  _broadcastUpdate() {
    this.emit({ type: 'aegis:state', aegis: this.getDashboardState() });
  }
}

module.exports = { HubGuard };
