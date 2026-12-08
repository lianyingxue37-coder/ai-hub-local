/**
 * 本地多 AI 协作 Prompt 与模型元数据
 */

const PROVIDERS_META = {
  claude: { id: 'claude', name: 'Claude', icon: '🟠', color: '#d97706', type: 'extension', url: 'https://claude.ai/new' },
  chatgpt: { id: 'chatgpt', name: 'ChatGPT', icon: '🟢', color: '#10a37f', type: 'extension', url: 'https://chatgpt.com/' },
  gemini: { id: 'gemini', name: 'Gemini', icon: '🔵', color: '#4285f4', type: 'extension', url: 'https://gemini.google.com/app' },
  antigravity: { id: 'antigravity', name: 'Antigravity', icon: '🟣', color: '#a855f7', type: 'bridge', url: null },
  deepseek: { id: 'deepseek', name: 'DeepSeek', icon: '🐋', color: '#0ea5e9', type: 'extension', url: 'https://chat.deepseek.com/' },
  kimi: { id: 'kimi', name: 'Kimi', icon: '🌙', color: '#f59e0b', type: 'desktop', url: 'https://kimi.moonshot.cn/' },
  doubao: { id: 'doubao', name: '豆包', icon: '🫘', color: '#ec4899', type: 'desktop', url: 'https://www.doubao.com/chat/' },
  ollama: { id: 'ollama', name: 'Ollama', icon: '🦙', color: '#22c55e', type: 'cli', url: 'http://127.0.0.1:11434' },
  grok: { id: 'grok', name: 'Grok', icon: '⚡', color: '#e2e8f0', type: 'desktop', url: 'https://grok.com/' },
};

const ROLE_INSTRUCTIONS = [
  {
    roleTitle: '主笔方案师',
    guide:
      '你是本轮协作的【主笔方案师】。请针对用户的原始任务，给出结构清晰、可直接落地的完整首版方案（包含核心思路、关键步骤和潜在取舍）。避免空话，直接给干货。',
  },
  {
    roleTitle: '红队挑刺官',
    guide:
      '你是本轮协作的【红队挑刺官】。不要客套夸奖！请严格审视前面 AI 的回答，重点指出：1) 逻辑漏洞、错误假设或隐性风险；2) 遗漏的边界情况；3) 如何做得更简洁更强。只输出高价值批评与修正建议。',
  },
  {
    roleTitle: '拓展创新官',
    guide:
      '你是本轮协作的【拓展创新官】。请结合前面 AI 的方案与挑刺，不要重复已说过的内容，重点补充：1) 被忽略的替代路线或更优工具/方法；2) 实操细节与提效技巧；3) 跨领域启发。',
  },
  {
    roleTitle: '工程落地官',
    guide:
      '你是本轮协作的【工程落地官】。请从实际执行和验证角度审视前面所有意见：明确哪些建议最值得优先落地、哪些过于理想化，并补全具体执行清单、验收标准或代码/操作步骤。',
  },
];

function clipText(text, maxChars = 3200) {
  if (!text) return '';
  const s = String(text).trim();
  return s.length <= maxChars ? s : `${s.slice(0, maxChars)}\n\n...[前文过长已节选核心部分]...`;
}

function formatHistory(messages, pinnedInsights = []) {
  const parts = [];
  if (pinnedInsights && pinnedInsights.length > 0) {
    parts.push('【用户已钉选的核心共识/约束】');
    pinnedInsights.forEach((p, idx) => parts.push(`${idx + 1}. ${p.text}`));
    parts.push('');
  }
  const aiMsgs = (messages || []).filter((m) => m.role === 'assistant' && !m.isSynthesis);
  if (aiMsgs.length > 0) {
    parts.push('【此前各位 AI 的发言记录】');
    for (const m of aiMsgs) {
      const tag = m.roleLabel ? `${m.providerName}（${m.roleLabel} · 第${m.round}轮）` : `${m.providerName}（第${m.round}轮）`;
      parts.push(`\n--- ${tag} ---\n${clipText(m.content, 2800)}`);
    }
  }
  return parts.join('\n');
}

function buildRoleChainPrompt({ task, stepIndex, messages, pinnedInsights }) {
  const role = ROLE_INSTRUCTIONS[stepIndex % ROLE_INSTRUCTIONS.length];
  const history = formatHistory(messages, pinnedInsights);
  if (stepIndex === 0 && !history) {
    return `【多 AI 协作任务】\n${task}\n\n【你的角色与要求】\n${role.guide}\n请使用简体中文回答。`;
  }
  return `【用户原始任务】\n${task}\n\n${history}\n\n【你的角色与要求】\n${role.guide}\n请使用简体中文回答，直接进入重点。`;
}

function buildFreeChainPrompt({ task, round, isFirstOverall, providerName, messages, pinnedInsights }) {
  if (isFirstOverall) {
    return `【多 AI 协作任务】\n${task}\n\n你是首位发言的 ${providerName}。请用简体中文给出清晰、有深度的首轮解答。`;
  }
  const history = formatHistory(messages, pinnedInsights);
  const hint =
    round === 1
      ? '请阅读前面 AI 的回答：认同正确部分，直接补充遗漏要点，对不准确或片面的地方提出反驳与改进。'
      : `现在是第 ${round} 轮讨论。请聚焦未解决的分歧进行交锋或收敛，避免重复已说过的内容。`;
  return `【用户原始任务】\n${task}\n\n${history}\n\n【轮到你（${providerName}）发言】\n${hint}\n请使用简体中文，保持简洁犀利。`;
}

function buildParallelPrompt({ task, providerName, pinnedInsights }) {
  const extra =
    pinnedInsights && pinnedInsights.length > 0
      ? `\n\n【补充要求】\n${pinnedInsights.map((i, n) => `${n + 1}. ${i.text}`).join('\n')}`
      : '';
  return `${task}${extra}\n\n（请以 ${providerName} 的最佳水准，用简体中文给出结构化、可直接落地的回答。）`;
}

function buildSynthesisPrompt({ task, judgeName, messages, pinnedInsights }) {
  const history = formatHistory(messages, pinnedInsights);
  return [
    `【多 AI 协作 · 最终综合裁判任务】`,
    `你是本次协作的终审裁判（${judgeName}）。请把多位 AI 的智慧融合成一份明显强于单一回答的最终方案。`,
    '',
    `【用户原始任务】`,
    task,
    '',
    history,
    '',
    `【请按以下结构输出（简体中文）】`,
    '## 🎯 最终综合方案',
    '（吸收各方优点、修正漏洞后的唯一可执行结论）',
    '',
    '## 🤝 核心共识',
    '（各位 AI 一致认同的要点）',
    '',
    '## ⚔️ 关键分歧与裁决',
    '（说明意见冲突点及你最终采纳哪一方的理由）',
    '',
    '## ✨ 独到亮点补充',
    '（保留某个 AI 单独提出的高价值细节）',
  ].join('\n');
}

module.exports = {
  PROVIDERS_META,
  ROLE_INSTRUCTIONS,
  buildRoleChainPrompt,
  buildFreeChainPrompt,
  buildParallelPrompt,
  buildSynthesisPrompt,
};
