# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

SonicNoteGeek is a **Zotero 7 plugin** that adds audio transcription and AI-powered summarization directly inside the Zotero reference manager. It discovers audio files from Zotero item attachments or Markdown notes (via `audio_url: "https://..."` fields), transcribes them via 8 ASR providers, labels speakers, and generates structured summaries via 16+ LLM providers with domain-specific templates.

- **Addon ID**: `sonicnotegeek@zotero.org`
- **Plugin namespace**: `sonicnotegeek`
- **Target**: Firefox 115 (Zotero 7 runtime)
- **Min Zotero version**: 6.999, max 9.99.99

## Commands

```bash
npm run build      # Build the .xpi plugin package
npm start          # Dev server with hot-reload (zotero-plugin serve)
npm run deploy     # Build + copy .xpi to local Zotero profile for testing
npm run lint       # TypeScript type-check (tsc --noEmit)
```

**Deploy target** (hardcoded in `deploy` script): `$HOME/Library/Application Support/Zotero/Profiles/e170vght.default/extensions/sonicnotegeek@zotero.org.xpi`

After deploy, restart Zotero to load the updated plugin. Check Zotero's error console (Cmd+J) for plugin logs prefixed with `SNCG:` or `[SonicNoteGeek]`.

## Architecture

### Build pipeline

`zotero-plugin-scaffold` reads `zotero-plugin.config.ts` and orchestrates esbuild. Two entry points are bundled:

| Entry | Output | Purpose |
|-------|--------|---------|
| `src/index.ts` | `build/addon/content/scripts/sonicnotegeek.js` | Main plugin logic |
| `src/prefs.ts` | `build/addon/content/scripts/sonicnotegeek-prefs.js` | Preferences window (unused — settings are in-panel modals) |

Build-time defines from `package.json` `config` block are injected: `addonName`, `addonID`, `addonRef`, `addonInstance`, `prefsPrefix`. The `__env__` variable is set from `NODE_ENV` for dev/prod logging.

### Plugin lifecycle (Firefox addon pattern)

`addon/bootstrap.js` is the standard Zotero/Firefox bootstrap entry. On `startup`:
1. Registers chrome manifest for `chrome://sonicnotegeek/content/`
2. Loads the bundled `sonicnotegeek.js` script
3. Calls `hooks.onStartup()` which waits for Zotero initialization, then registers the ItemPane section and Tools menu

`src/index.ts` creates a singleton `Addon` instance exposed as `Zotero.sonicnotegeek` and `_globalThis.addon`. It also defines a `showPanel()` helper that programmatically switches Zotero's item pane to the plugin's section.

### ItemPane section (primary UI)

`src/modules/paneSection.ts` (~2800 lines) is the heart of the plugin. It:
- Registers via `Zotero.ItemPaneManager.registerSection()` with paneID `sonicnotegeek-pane`
- Renders on `onRender` — calls `buildPanelUI()` which constructs the full UI using vanilla DOM APIs (no React/Vue)
- The UI includes: audio source list with checkboxes, 4-stage progress indicator (download → ASR → summarize → write), template picker (2×2 grid + category modal), settings modals (ASR, LLM, hotwords, voiceprint), and an "AI小录" chat panel
- All inline CSS is scoped with the `.sncg-*` prefix
- Menu system (`src/modules/menu.ts`) is currently stubbed out — no right-click or Tools menu items

### Processing pipeline

`src/core/processor.ts` (`AudioProcessor` class) implements the full pipeline:

1. **Audio download** — HTTP URLs fetched via `Zotero.HTTP.request` to local temp files (cloud ASR can use remote URLs directly)
2. **ASR transcription** — dispatched by protocol to 8 provider implementations:
   - `openai-whisper` — OpenAI Whisper API
   - `volcengine` — 火山引擎 BigModel (submit/poll pattern)
   - `aliyun-dashscope` — Aliyun Fun-ASR (async task)
   - `xunfei` — 讯飞语音听写 (upload → poll, HMAC-SHA1 auth)
   - `tencent` — 腾讯云 ASR (TC3-HMAC-SHA256 auth)
   - `baidu` — 百度语音识别 (OAuth token + poll)
   - `huawei` — 华为云 SIS (SDK-HMAC-SHA256 auth)
   - `local-openai` — OpenAI-compatible local server (XMLHttpRequest with multipart/form-data)
3. **Speaker diarization** — ASR-provided speakers mapped to `speaker_N` → builtin heuristic (text/gap-based turn detection) → optional voiceprint service (CAM++)
4. **LLM summarization** — two code paths: Anthropic Messages API (`callAnthropic`) and OpenAI-compatible chat completions (`callOpenAICompatible`); all HTTP goes through `Zotero.HTTP.request` to bypass browser CORS
5. **Output generation** — `src/utils/output.ts` produces Markdown with summary, keywords, action items, metadata, and full speaker-labeled transcript; written as a child note via `Zotero.Item.note.setNote()` + `save()`

The processor also exposes `transcribeOnly()`, `summarizeOnly()`, `callLLM()`, and `matchVoiceprints()` for partial workflows.

### Template system

`src/core/templates.ts` defines 18 built-in templates across 6 categories:
- **General**: 通用, 商务会议
- **Education**: 课堂总结, 学术交流, 读书笔记, 论文研讨
- **Interview**: 访谈记录, 新闻采访, 用户调研
- **Sales**: 销售会议, 客户沟通, 商务谈判
- **Government**: 政务会议, 政策解读, 党建学习
- **Product/Dev**: 产品评审, 技术方案, 迭代回顾

Each template has a detailed `systemPrompt` and `outputFormat`. Users can create custom templates with arbitrary system prompts, stored in Zotero prefs.

### Configuration storage

`src/utils/storage.ts` — all persistent state stored as JSON strings in `Zotero.Prefs` under `extensions.zotero.sonicnotegeek.*`:

| Key | Type | Purpose |
|-----|------|---------|
| `asrModels` | `ASRModelEntry[]` | ASR provider configs (API keys, URLs, models) |
| `activeAsrModelId` | string | Currently selected ASR model |
| `llmModels` | `LLMModelEntry[]` | LLM provider configs |
| `activeLlmModelId` | string | Currently selected LLM model |
| `hotWords` | `HotWord[]` | ASR hotwords for accuracy |
| `voiceprintLibrary` | `VoiceprintEntry[]` | Registered speaker voiceprints |
| `customTemplates` | `SummaryTemplate[]` | User-created summary templates |
| `speakerDiarization` | `SpeakerDiarizationConfig` | Diarization settings |

Defaults are registered in `addon/prefs.js` using Mozilla `pref()` calls.

### Audio source discovery

`src/utils/attachment.ts` finds audio from multiple sources:
1. Direct Zotero file attachments with audio MIME types or extensions (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.wma`, `.aac`, `.webm`)
2. Markdown patterns in item notes: `audio_url: "..."`, bare HTTPS MP3 URLs, Markdown links, Obsidian embeds (`![[file.mp3]]`), HTML `<audio>` tags
3. Item's "extra" field

All sources are merged and deduplicated by URL.

### Type definitions

`src/types.ts` — all shared types: `ASRConfig`, `ASRModelEntry`, `LLMConfig`, `LLMModelEntry`, `SummaryTemplate`, `TranscriptionTask`, `TranscriptionResult`, `TranscriptSegment`, `SpeakerDiarizationConfig`, `VoiceprintEntry`, `HotWord`, `SonicNoteSettings`.

### Internationalization

Fluent (`.ftl`) files in `addon/locale/` for en-US and zh-CN. Only 3 UI strings are localized (pane header, start button tooltip, refresh button); the vast majority of UI text is hardcoded in Chinese within `paneSection.ts`.

### Dependencies

- **zotero-plugin-scaffold** — build system, dev server, `.xpi` packaging
- **zotero-plugin-toolkit** — `ZoteroToolkit`, `BasicTool` for Zotero API access
- **zotero-types** — TypeScript declarations for Zotero APIs

No runtime npm dependencies. The plugin uses only Zotero's built-in APIs (`Zotero.HTTP`, `Zotero.Prefs`, `Zotero.Items`, `Zotero.ItemPaneManager`, `Zotero.File`, `Zotero.getTempDirectory`, etc.).

## Key constraints

- **Firefox 115 compatibility** — esbuild target is `firefox115`; no modern JS features that Firefox 115 ESR doesn't support
- **No Node.js `fs`/`path`** — file I/O goes through `Zotero.File.getContents`/`putContentsAsync` and `Zotero.HTTP.request`
- **No `fetch` for cross-origin** — use `Zotero.HTTP.request` to bypass CORS; raw `XMLHttpRequest` is used only in a few local server cases
- **No framework** — all UI is vanilla DOM manipulation with inline styles (prefix `.sncg-`)
- **ItemPane only** — the plugin has no popup dialog; users interact through the right-side panel when an item or note is selected
- **Notes cannot parent notes** — `createNoteForItem` walks up the tree to find a regular item to attach the note to
- **Obsidian directory excluded** — the `obsidian/` folder at the repo root is an Obsidian plugin (separate project with its own build), excluded from this plugin's tsconfig

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. When in doubt, invoke the skill.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship or /land-and-deploy
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec
