#!/usr/bin/env node
'use strict';

/**
 * 单一事实源同步脚本 (Single Source of Truth Sync)
 * 自动从 ../aegis-mcp/cli/ 同步权威的 rules.json 与核心安全模块到 ai-hub-local/aegis/vendor/
 * 彻底消除双仓手工维护两份规则、预算、审计、快照与授权代码的分叉风险。
 */

const fs = require('fs');
const path = require('path');

const HUB_ROOT = path.resolve(__dirname, '..');
const AEGIS_CLI_DIR = process.env.AEGIS_MCP_CLI_DIR || path.resolve(HUB_ROOT, '..', 'aegis-mcp', 'cli');
const VENDOR_DIR = path.join(HUB_ROOT, 'aegis', 'vendor');

const FILES_TO_SYNC = [
  { src: 'rules.json', dest: path.join(HUB_ROOT, 'aegis', 'rules.json') },
  { src: path.join('lib', 'rules.js'), dest: path.join(VENDOR_DIR, 'rules.js') },
  { src: path.join('lib', 'budget.js'), dest: path.join(VENDOR_DIR, 'budget.js') },
  { src: path.join('lib', 'audit.js'), dest: path.join(VENDOR_DIR, 'audit.js') },
  { src: path.join('lib', 'snapshots.js'), dest: path.join(VENDOR_DIR, 'snapshots.js') },
  { src: path.join('lib', 'license.js'), dest: path.join(VENDOR_DIR, 'license.js') },
];

if (!fs.existsSync(AEGIS_CLI_DIR)) {
  console.log(`[sync-aegis] 未在同级目录找到 aegis-mcp (${AEGIS_CLI_DIR})，使用当前已打包的 vendor 副本。`);
  process.exit(0);
}

fs.mkdirSync(VENDOR_DIR, { recursive: true });

let synced = 0;
for (const item of FILES_TO_SYNC) {
  const fullSrc = path.join(AEGIS_CLI_DIR, item.src);
  if (!fs.existsSync(fullSrc)) {
    throw new Error(`[sync-aegis] 缺失源文件: ${fullSrc}`);
  }
  let content = fs.readFileSync(fullSrc, 'utf8');
  // 修正 rules.js 默认读取上级 rules.json 的相对路径（vendor/rules.js -> ../rules.json 刚好匹配 aegis/rules.json）
  fs.mkdirSync(path.dirname(item.dest), { recursive: true });
  fs.writeFileSync(item.dest, content, 'utf8');
  synced++;
}

console.log(`[sync-aegis] 已从单一事实源 (${AEGIS_CLI_DIR}) 同步 ${synced} 个权威模块至 aegis/vendor/`);
