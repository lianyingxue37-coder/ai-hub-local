/**
 * 本地 JSON 讨论记录存储 + Markdown / 独立 HTML 精美战报导出
 */
const fs = require('fs');
const path = require('path');

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class DiscussionStore {
  constructor(baseDir) {
    this.dir = path.join(baseDir, 'data', 'discussions');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _filePath(id) {
    const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.dir, `${safe}.json`);
  }

  save(disc) {
    if (!disc || !disc.id) return;
    disc.updatedAt = Date.now();
    fs.writeFileSync(this._filePath(disc.id), JSON.stringify(disc, null, 2), 'utf-8');
  }

  get(id) {
    const fp = this._filePath(id);
    if (!fs.existsSync(fp)) return null;
    try {
      return JSON.parse(fs.readFileSync(fp, 'utf-8'));
    } catch {
      return null;
    }
  }

  delete(id) {
    const fp = this._filePath(id);
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp);
      return true;
    }
    return false;
  }

  clearAll() {
    if (!fs.existsSync(this.dir)) return 0;
    let count = 0;
    for (const file of fs.readdirSync(this.dir)) {
      if (file.endsWith('.json')) {
        fs.unlinkSync(path.join(this.dir, file));
        count++;
      }
    }
    return count;
  }

  list() {
    if (!fs.existsSync(this.dir)) return [];
    const items = [];
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const d = JSON.parse(fs.readFileSync(path.join(this.dir, file), 'utf-8'));
        items.push({
          id: d.id,
          task: d.task,
          mode: d.mode,
          participants: d.participants,
          status: d.status,
          messageCount: (d.messages || []).length,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt || d.createdAt,
        });
      } catch {}
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return items;
  }

  toMarkdown(id) {
    const d = this.get(id);
    if (!d) return '';
    const lines = [
      `# 多 AI 本地协作报告`,
      '',
      `- **任务**：${d.task}`,
      `- **模式**：${d.mode}`,
      `- **参与者**：${(d.participants || []).join(', ')}`,
      `- **时间**：${new Date(d.createdAt).toLocaleString('zh-CN')}`,
      '',
    ];
    if (d.pinnedInsights && d.pinnedInsights.length > 0) {
      lines.push('## 📌 共享共识');
      d.pinnedInsights.forEach((p, idx) => lines.push(`${idx + 1}. ${p.text}`));
      lines.push('');
    }
    lines.push('---', '');
    for (const m of d.messages || []) {
      if (m.role === 'user') {
        lines.push(`## 👤 用户\n\n${m.content}\n\n---\n`);
      } else {
        const role = m.roleLabel ? `（${m.roleLabel}）` : '';
        lines.push(`## ${m.providerIcon || '🤖'} ${m.providerName}${role} · 第 ${m.round} 轮\n\n${m.content}\n\n---\n`);
      }
    }
    return lines.join('\n');
  }

  toHtml(id) {
    const d = this.get(id);
    if (!d) return '';
    const cards = (d.messages || [])
      .map((m) => {
        const isUser = m.role === 'user';
        const title = isUser
          ? '👤 用户任务'
          : `${m.providerIcon || '🤖'} ${esc(m.providerName)}${m.roleLabel ? ` · ${esc(m.roleLabel)}` : ''}（第 ${m.round || 0} 轮）`;
        const cls = isUser ? 'card user' : m.isSynthesis ? 'card synth' : 'card';
        const body = esc(m.content).replace(/\n/g, '<br>');
        return `<article class="${cls}"><header>${title}</header><div class="body">${body}</div></article>`;
      })
      .join('\n');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>AI Hub Local 协作报告 — ${esc(d.task).slice(0, 40)}</title>
<style>
  body { margin:0; padding:32px 18px; background:#0b0f19; color:#edf2ff; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; line-height:1.7; }
  .wrap { max-width:900px; margin:0 auto; }
  h1 { font-size:24px; margin:0 0 8px; background:linear-gradient(90deg,#c7d2fe,#d8b4fe); -webkit-background-clip:text; -webkit-text-fill-color:transparent; }
  .meta { color:#94a3b8; font-size:13px; margin-bottom:24px; }
  .card { background:#141b2d; border:1px solid rgba(255,255,255,0.1); border-radius:14px; padding:18px 20px; margin-bottom:16px; }
  .card.user { border-color:rgba(99,102,241,0.45); background:rgba(99,102,241,0.12); }
  .card.synth { border-color:rgba(168,85,247,0.55); background:rgba(168,85,247,0.12); }
  .card header { font-weight:700; margin-bottom:10px; font-size:14.5px; }
  .body { font-size:14px; color:#e2e8f0; word-break:break-word; }
  footer { text-align:center; color:#64748b; font-size:12px; margin-top:32px; }
</style>
</head>
<body>
  <div class="wrap">
    <h1>AI Hub Local · 多 AI 协作战报</h1>
    <div class="meta">模式：${esc(d.mode)} ｜ 参与者：${esc((d.participants || []).join(', '))} ｜ 生成时间：${esc(new Date(d.createdAt).toLocaleString('zh-CN'))}</div>
    ${cards}
    <footer>由 AI Hub Local 生成 · 本地零 API 多 AI 协作工作台</footer>
  </div>
</body>
</html>`;
  }
}

module.exports = { DiscussionStore };
