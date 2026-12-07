# 🤖 AI Hub Local — 本地多 AI 桌面协作工作台

> 🌐 **官网与在线演示**：https://lianyingxue37-coder.github.io/ai-hub-local/  
> ⬇️ **Windows 开箱版下载**：https://github.com/lianyingxue37-coder/ai-hub-local/releases/latest/download/AI-Hub-Local-Windows.zip  
> **零 API Key · 免重新登录 · 零第三方依赖 · 极低内存占用**  
> 直接接管你电脑上已登录的本地桌面 AI 软件（Claude、ChatGPT、Gemini、DeepSeek、Kimi、豆包、Grok 与 Antigravity），让它们在本机直接互传任务、按角色分工挑刺辩论、融合输出更强方案！

## ✨ 核心亮点

- **🔌 直连本地桌面软件，不花一分 API 费**：自动混合路由 `官方 CLI`（零窗口）→ `CDP 后台静默直连`（不抢鼠键、可并行）→ `Windows 原生 UIA 控件树`（直接接管已打开窗口）→ `浏览器扩展`（可选补充）。
- **🎭 角色分工链，彻底杜绝互相吹捧**：
  - `主笔方案师` 出初稿 → `红队挑刺官` 专门找漏洞与边界坑 → `拓展创新官` 补充替代路线 → `终审裁判` 融合输出唯一可执行方案。
- **⏸️ 自动流转 + 随时暂停改词介入**：运行中随时点「暂停介入」或开启「单步确认」，直接修改下一棒的 Prompt、更换目标 AI 或手动填入回复。
- **🪶 极低内存占用**：纯 Node.js 标准库编写（零 `node_modules`），核心进程 `< 30MB`；按需只开本次要聊的 2~3 个客户端，彻底告别网页爆内存。
- **📄 完整工作流工具**：明/暗主题切换、自定义 `.exe` 路径与端口弹窗、历史关键词搜索、代码块一键复制、共享共识钉选、一键导出 **Markdown** 与 **精美独立 HTML 战报**。

---

## 🚀 30 秒快速上手（Windows 10 / 11）

1. 在 [Releases](../../releases) 下载最新 **`AI-Hub-Local-Windows.zip`** 并解压（确保本机已安装 [Node.js 18+](https://nodejs.org/)）。
2. 双击 **`start.bat`** 启动本地中枢（不会额外弹新浏览器占内存）。
3. 浏览器打开 **`http://127.0.0.1:18765`**，打开你想参与协作的 2~3 个桌面 AI 软件，点左侧 **「🔄 扫描桌面」** 即可开聊！

> 💡 **进阶提示**：想让 `Kimi`、`DeepSeek`、`Gemini`、`Grok`、`豆包` 全程后台静默不抢鼠标键盘？双击附带的 `launch-cdp-apps.bat` 按编号启动即可启用 CDP 后台直连模式（保留原登录态，零重登）。

---

## 🌐 一键部署到 GitHub Pages 官网并开放下载

本项目已内置高颜值宣传官网（`docs/index.html`）与 GitHub Actions 自动发布流水线（`.github/workflows/deploy.yml`）：

1. 在 GitHub 创建一个公开仓库（例如 `ai-hub-local`），推送本项目代码到 `main` 分支：
   ```bash
   git remote add origin https://github.com/<你的用户名>/ai-hub-local.git
   git push -u origin main
   ```
2. 在 GitHub 仓库页面进入 **Settings → Pages → Source**，选择 **GitHub Actions** —— 约 1 分钟后你的官网 `https://<你的用户名>.github.io/ai-hub-local/` 自动上线！
3. 推送一个版本标签即可自动构建并发布下载包到 Releases（官网下载按钮会自动识别并直链最新 ZIP）：
   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

---

## 📁 目录结构

```text
ai-hub-local/
├── server.js                  # 零依赖本地中枢服务器 (HTTP + SSE)
├── start.bat                  # Windows 一键启动脚本
├── launch-cdp-apps.bat        # 按需以 CDP 静默模式启动桌面客户端
├── drivers/                   # CLI / CDP / Windows UIA 混合驱动层
├── engine/                    # 多 AI 协作编排引擎、Prompt 模板、历史与设置存储
├── web/                       # 本地协作控制台前端 (http://127.0.0.1:18765)
├── extension/                 # 可选 Chrome/Edge 浏览器接管扩展
├── docs/index.html            # GitHub Pages 宣传官网 + 在线交互演示
├── scripts/build-release.ps1  # 一键打包纯净版 Windows ZIP 发布包
└── .github/workflows/         # GitHub Actions 自动部署官网 + 发布 Release
```

## 📄 开源协议

[MIT License](./LICENSE)
