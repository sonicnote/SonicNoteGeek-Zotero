# SonicNoteGeek for Zotero

Zotero 7 插件 — 音频转写与 AI 智能总结。在 Zotero 中直接对文献附带的录音文件进行语音识别、说话人分离、LLM 结构化总结，输出为子笔记。

## 视频演示

[B站视频教程](https://www.bilibili.com/video/BV1XmJ36BEYb/)

## 文档

官方使用文档：[https://ainote.easylinkin.com/#/resources/docs](https://ainote.easylinkin.com/#/resources/docs)

## 功能

- **音频发现** — 自动扫描 Zotero 条目的文件附件 (MP3/WAV/M4A/FLAC/OGG) 及 Markdown 笔记中的 `audio_url` 字段
- **8 路 ASR 引擎** — OpenAI Whisper、火山引擎、阿里云、讯飞、腾讯云、百度、华为云、本地 OpenAI 兼容服务
- **说话人分离** — 内置启发式算法 + 可选 CAM++ 声纹识别
- **16+ LLM 提供商** — Anthropic Claude、OpenAI、DeepSeek、智谱、通义、豆包、文心等
- **18 个内置模板** — 商务会议、学术交流、课堂总结、访谈记录、产品评审等 6 大分类
- **妙记同步** — 与 SonicNote 妙记 App 账号同步，将录音转写结果拉取到 Zotero
- **自定义模板** — 用户可创建任意 system prompt 的总结模板

## 安装

### 从 .xpi 文件安装

1. 下载 `release/SonicNoteGeek-zotero-1.0.0.xpi`
2. Zotero → 工具 → 插件 → 齿轮图标 → Install Add-on From File
3. 选择 .xpi 文件，重启 Zotero

### 开发者安装

```bash
git clone <repo-url>
cd SonicNoteGeek-Zotero
npm install
npm run deploy   # 构建并部署到本地 Zotero profile
```

部署后重启 Zotero。查看错误控制台 (Cmd+J / Ctrl+Shift+J)，过滤 `SNCG:` 查看插件日志。

## 使用

1. 在 Zotero 中选择包含音频附件或笔记（含 `audio_url: "https://..."` 字段）的条目
2. 点击右侧信息面板的 **SonicNoteGeek** 标签页
3. 配置 ASR 引擎和 LLM 模型（首次使用需在设置中添加 API Key）
4. 选择总结模板，点击 **开始转写**
5. 等待 4 阶段处理完成（下载 → 转写 → 总结 → 写入），结果自动生成子笔记

### 妙记同步

Zotero 工具菜单 → SonicNote Settings → 同步设置，登录妙记账号后可自动拉取录音转写结果。

## 目录结构

```
SonicNoteGeek-Zotero/
├── addon/                    # Firefox 插件文件（打包进 .xpi）
│   ├── bootstrap.js          # 插件入口
│   ├── manifest.json         # 扩展清单
│   ├── prefs.js              # 默认偏好设置
│   └── content/              # 面板内容
│       ├── sonicnotegeek.ftl # 主 Fluent 本地化
│       ├── sync-preferences.xhtml  # 同步设置窗口
│       ├── sync-prefs-window.js    # 同步设置控制器
│       └── icons/            # 插件图标 (20/48/96px)
├── src/                      # TypeScript 源码
│   ├── index.ts              # 插件入口，创建 Addon 单例
│   ├── hooks.ts              # 生命周期钩子（启动/窗口加载/关闭）
│   ├── addon.ts              # Addon 类
│   ├── prefs.ts              # 偏好设置页面
│   ├── types.ts              # 类型定义
│   ├── core/
│   │   ├── processor.ts      # AudioProcessor — 完整处理管线
│   │   └── templates.ts      # 18 个内置总结模板
│   ├── modules/
│   │   ├── paneSection.ts    # ItemPane 主界面（~2800 行）
│   │   ├── menu.ts           # 工具菜单
│   │   └── sync/             # 妙记同步模块
│   ├── ui/
│   │   ├── asrConfig.ts      # ASR 配置 UI
│   │   ├── llmConfig.ts      # LLM 配置 UI
│   │   ├── templatePicker.ts # 模板选择器
│   │   ├── progressPanel.ts  # 进度面板
│   │   ├── mainDialog.ts     # 对话框模式（备用）
│   │   ├── hotwordsManager.ts
│   │   └── voiceprintManager.ts
│   └── utils/
│       ├── attachment.ts     # 音频来源发现
│       ├── output.ts         # Markdown 输出生成
│       ├── storage.ts        # 持久化存储
│       └── ztoolkit.ts       # Zotero 工具初始化
├── typings/                  # 自动生成的类型（i10n、prefs）
├── release/                  # 发布包
├── zotero-plugin.config.ts   # esbuild 构建配置
├── tsconfig.json
├── package.json
└── CLAUDE.md                 # AI 辅助开发指引
```

## 开发

```bash
npm start          # 开发模式（热重载）
npm run build      # 生产构建
npm run deploy     # 构建并部署到本地 Zotero
npm run lint       # TypeScript 类型检查
npm run release    # 打包发布 .xpi
```

### 技术栈

- TypeScript + esbuild（Firefox 115 目标）
- Zotero Plugin Toolkit（`ztoolkit`）
- 无运行时依赖，仅使用 Zotero 内置 API（`Zotero.HTTP`、`Zotero.Prefs`、`Zotero.ItemPaneManager` 等）
- 全部 UI 为原生 DOM 操作（无 React/Vue）

### 约束

- Firefox 115 ESR 兼容
- 跨域 HTTP 请求必须使用 `Zotero.HTTP.request`（非 `fetch`）
- 文件 I/O 通过 `Zotero.File` API
- 笔记不能作为其他笔记的父节点

## 许可

MIT
