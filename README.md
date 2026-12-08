# 🤖🛡️ AI Hub Local × Aegis-MCP (v2.0 双核融合旗舰版)

> 🌐 **双核旗舰官网（Liquid Glass × Apple HIG）**：https://lianyingxue37-coder.github.io/ai-hub-local/  
> 🔑 **Aegis-MCP 安全网关与 Pro / 终身版授权中心**：https://lianyingxue37-coder.github.io/aegis-mcp/  
> ⬇️ **Windows 开箱版一键下载（零第三方依赖，< 100 KB）**：https://github.com/lianyingxue37-coder/ai-hub-local/releases/latest/download/AI-Hub-Local-Windows.zip  

将 **「多 AI 桌面免 API 协同参谋部 (AI Hub Local)」** 与 **「MCP 零信任安全护栏 & 原子快照时光机 (Aegis-MCP)」** 有机合体：
- **大脑层（AI Hub）**：零 API 费接管你电脑上已登录的 Claude、ChatGPT、Gemini、DeepSeek、Kimi、豆包、Grok 与 Antigravity，按「主笔 → 红队挑刺 → 拓展 → 终审裁判」输出最强方案；
- **执行与护栏层（Aegis-MCP 同源内核）**：与 `aegis-mcp-guard` CLI **100% 共享 `~/.aegis` 目录与同一套 `AEGIS_KEY` 激活码**，提供 12 条高危正则毫秒阻断、日预算熔断、Liquid Glass 桌面实时审批 Sheet、SHA-256 文件原子快照一键回滚，以及独创的 **「🧠 0 成本异构桌面 AI 交叉语义安审」**（用本机另一个 AI 审查可疑工具调用，彻底堵住字符串拼接绕过！）。

---

## ✨ 双核亮点一览

1. **🔌 零 API Key · 免重新登录 · 极低内存**：自动混合路由 `官方 CLI`（零窗口）→ `CDP 后台静默直连` → `Windows 原生 UIA 控件树`，纯 Node 标准库常驻 `< 30MB`。
2. **🛡️ 可视化 Aegis 安全护栏与快照时光机**：顶部液态透镜一键切至「🛡️ Aegis 护栏」，内置 4 项真枪实弹攻防演练、SHA-256 脱敏审计流、文件一键原子回滚、以及直连 `aegis-mcp-u7o1.onrender.com` 的激活码验证。
3. **🧠 0 元异构 AI 语义安审**：当遇到混淆/拼接的可疑命令时，自动唤醒本机在线的豆包 CLI 或其他桌面 AI 充当独立安全审计员。
4. **🧰 原生暴露受保护的标准 MCP Server**：任何支持 MCP 的客户端（Claude Desktop / Cursor / Windsurf / Antigravity）均可通过 `node mcp-stdio.js` 或 `http://127.0.0.1:18765/mcp` 直接调用：
   - `ask_ai_council`：召集本机多位桌面 AI 开圆桌会并返回综合结论
   - `aegis_security_scan`：正则 + 异构 AI 语义双引擎安审
   - `aegis_guarded_write`：自动拍下旧文件原子快照后受控写入
   - `aegis_rollback`：按快照 ID 秒级回滚恢复
5. **💎 Liquid Glass × Apple HIG 双档光学材质**：严格遵守“控制浮岛用玻璃、正文卡片纯实底”原则；控制台默认轻量档省内存，设置中可一键热切换 WebGL2 真折射旗舰档（画面静止 1.2 秒自动 0% GPU 停帧）。

---

## 🚀 30 秒快速上手

1. 下载最新 [AI-Hub-Local-Windows.zip](https://github.com/lianyingxue37-coder/ai-hub-local/releases/latest/download/AI-Hub-Local-Windows.zip) 并解压（需 Node.js 20+，无需 `npm install`）。
2. 双击 `start.bat`，浏览器打开 `http://127.0.0.1:18765`。
3. 在 **「💬 协作厅」** 扫描桌面 AI 开始圆桌讨论；切到 **「🛡️ Aegis 护栏」** 体验高危拦截、一键快照回滚、复制 MCP 挂载配置或绑定 `AEGIS_KEY`！

## 📄 License

[MIT License](./LICENSE)
