import type Addon from "../addon";
import type { TemplateType, TranscriptionTask, TranscriptSegment, AudioAttachment as AudioAttType, LLMModelEntry } from "../types";
import { findAllAudioSources } from "../utils/attachment";
import { getActiveASRConfig } from "../ui/asrConfig";
import { getActiveLLMConfig } from "../ui/llmConfig";
import { createProgressPanel } from "../ui/progressPanel";
import { AudioProcessor } from "../core/processor";
import { createNoteForItem, findTranscriptStart, findSummaryStart, stripOldOutput, stripOldTranscript, insertAfterFirstHeading, htmlToParseableText, escapeHtml } from "../utils/output";
import { mdToHtml } from "../modules/sync/mdToHtml";
import { getSpeakerDiarizationConfig, setSpeakerDiarizationConfig, getHotWords, getVoiceprintLibrary, getASRModels, setASRModels, getActiveASRModelId, setActiveASRModelId, getLLMModels, setLLMModels, getActiveLLMModelId, setActiveLLMModelId, setHotWords, setVoiceprintLibrary, getCustomTemplates, setCustomTemplates } from "../utils/storage";
import { FEATURED_TEMPLATES, BUILTIN_TEMPLATES, TEMPLATE_CATEGORIES, getTemplate } from "../core/templates";
import type { SummaryTemplate } from "../types";

let processor: AudioProcessor | null = null;
let currentTemplate: TemplateType = "general";
let currentCustomIndex: number = 0;

// Document state (set by refresh)
let hasTranscript: boolean = false;
let hasSummary: boolean = false;
let hasAudioFiles: boolean = false;
let transcriptionDone: boolean = false;
let currentAudio: AudioAttachment | null = null;
let selectedAudioUrls: string[] = [];
let detectedDownloadPaths: string[] = [];

// Five stages
const STAGES = ["音频下载", "语音转写", "分析总结", "文档写入"];

export function initPaneSection(_addon: Addon): void {
  try {
    Zotero.ItemPaneManager.registerSection({
      paneID: "sonicnotegeek-pane",
      pluginID: "sonicnotegeek@zotero.org",
      header: {
        l10nID: "sonicnotegeek-pane-header",
        icon: "chrome://sonicnotegeek/content/icons/icon-20.png",
      },
      sidenav: {
        l10nID: "sonicnotegeek-pane-sidenav",
        icon: "chrome://sonicnotegeek/content/icons/icon-20.png",
      },
      bodyXHTML: `
        <link rel="localization" href="chrome://sonicnotegeek/content/sonicnotegeek.ftl"/>
        <div id="sncg-root"></div>
      `,
      sectionButtons: [
        {
          type: "refresh",
          icon: "chrome://zotero/skin/16/universal/reload.svg",
          l10nID: "sonicnotegeek-refresh-btn",
          onClick: (props: { doc: Document; body: HTMLElement; item: Zotero.Item }) => {
            handleRefresh(props.doc, props.body, props.item);
          },
        },
      ],
      onInit: ({ doc, body, setEnabled }) => {
        // Set header label — FLT loaded in bodyXHTML doesn't reach the header.
        // body is inside <collapsible-section>, set its label attribute directly.
        let parent = (body as any).parentNode;
        while (parent && parent.tagName !== 'collapsible-section') {
          parent = parent.parentNode;
        }
        if (parent?.setAttribute) {
          parent.setAttribute("label", "SonicNoteGeek");
        }
        setEnabled(true);
      },
      onItemChange: ({ setEnabled, setSectionSummary, item }) => {
        setEnabled(true);
        if (!item || (!item.isRegularItem() && !item.isNote())) {
          setSectionSummary("选择一个条目以开始");
        }
      },
      onRender: ({ doc, body, item }) => { handleRefresh(doc, body, item, true); },
      onToggle: () => {},
    });
    Zotero.logError("SNCG: pane section registered OK");
  } catch (e) {
    Zotero.logError(`SNCG: pane section FAILED - ${String(e)}`);
    (Services as any).prompt.showAlert(null, "SNCG", `注册面板失败: ${String(e)}`);
  }
}

// =============================================================================
// Main UI Builder
// =============================================================================

function buildPanelUI(doc: Document, body: HTMLElement, item?: Zotero.Item): void {
  body.textContent = "";

  // ---- Styles ----
  const style = doc.createElement("style");
  style.textContent = `
    .sncg-panel { font-size:13px; color:var(--fill-primary); }
    .sncg-section { margin-bottom:12px; }
    .sncg-section-title { font-size:11px; font-weight:600; color:var(--fill-secondary); margin:0 0 4px 0; text-transform:uppercase; letter-spacing:0.5px; }
    .sncg-doc-name { font-size:14px; font-weight:600; margin:0 0 12px 0; color:var(--fill-primary); }
    .sncg-link-item { display:flex; align-items:flex-start; gap:4px; padding:3px 0; font-size:12px; }
    .sncg-link-item input { margin-top:2px; flex-shrink:0; }
    .sncg-link-item label { word-break:break-all; cursor:pointer; color:var(--fill-primary); }
    .sncg-progress { margin:12px 0; }
    .sncg-progress-dots-row { display:flex; align-items:center; gap:0; margin:8px 0; position:relative; }
    .sncg-progress-item { display:flex; flex-direction:column; align-items:center; gap:3px; flex:1; position:relative; }
    .sncg-progress-line { position:absolute; left:-50%; right:50%; top:5px; height:2px; background:var(--fill-secondary); opacity:0.3; z-index:0; }
    .sncg-progress-line.active { opacity:1; background:#4caf50; }
    .sncg-progress-dot { width:10px; height:10px; border-radius:50%; background:var(--fill-secondary); opacity:0.3; border:2px solid var(--fill-secondary); z-index:1; position:relative; }
    .sncg-progress-dot.active { opacity:1; background:#4caf50; border-color:#4caf50; }
    .sncg-progress-dot.current { opacity:1; background:#f44336; border-color:#f44336; animation:sncg-pulse 1.2s infinite; }
    @keyframes sncg-pulse { 0%,100%{box-shadow:0 0 0 0 rgba(244,67,54,0.5);} 50%{box-shadow:0 0 0 6px rgba(244,67,54,0);} }
    .sncg-progress-label { font-size:10px; color:var(--fill-secondary); text-align:center; }
    .sncg-progress-label.active { color:#4caf50; font-weight:600; }
    .sncg-download-paths { padding:6px 10px; background:var(--fill-secondary); border-radius:4px; font-size:0.75em; margin-bottom:8px; }
    .sncg-dl-heading { font-weight:600; text-transform:uppercase; color:var(--fill-secondary); margin-bottom:4px; }
    .sncg-dl-url { display:block; font-family:var(--font-monospace,"SF Mono",monospace); color:#268BD2; word-break:break-all; }
    .sncg-dl-error { color:#f44336; }
    .sncg-dl-label { color:var(--fill-secondary); }
    .sncg-template-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
    .sncg-template-card { padding:8px; border:1px solid var(--fill-secondary); border-radius:6px; cursor:pointer; font-size:12px; text-align:center; }
    .sncg-template-card.selected { border-color:#268BD2; background:rgba(38,139,210,0.1); }
    .sncg-template-card:hover { border-color:var(--fill-primary); }
    .sncg-more-link { font-size:11px; color:#268BD2; cursor:pointer; text-align:center; margin-top:4px; }
    .sncg-model-line { font-size:11px; color:var(--fill-secondary); margin:8px 0; }
    .sncg-btn-secondary { padding:6px 12px; border:1px solid var(--fill-secondary); border-radius:4px; background:transparent; color:var(--fill-primary); cursor:pointer; font-size:12px; }
    .sncg-btn-secondary:hover { border-color:var(--fill-primary); }
    .sncg-btn-icon { width:28px; height:28px; padding:0; border:1px solid var(--fill-secondary); border-radius:4px; background:transparent; color:var(--fill-primary); cursor:pointer; font-size:14px; display:inline-flex; align-items:center; justify-content:center; line-height:1; }
    .sncg-btn-icon:hover { border-color:var(--fill-primary); background:var(--fill-secondary); }

    .sncg-btn-primary { width:100%; padding:12px 10px; background:#268BD2; color:white; border:none; border-radius:10px; font-size:14px; font-weight:600; cursor:pointer; height:48px; display:flex; align-items:center; justify-content:center; line-height:1; }
    .sncg-btn-primary:hover { background:#1e6fa8; }
    .sncg-btn-primary:disabled { opacity:0.5; cursor:default; }

    .sncg-action-row { display:flex; gap:8px; margin-top:10px; }
    .sncg-action-btn { flex:1; display:flex; align-items:center; justify-content:center; gap:4px; height:36px; padding:0 8px; border:1px solid var(--fill-secondary); border-radius:4px; background:transparent; color:var(--fill-primary); cursor:pointer; font-size:12px; white-space:nowrap; }
    .sncg-action-btn:hover { border-color:var(--fill-primary); background:rgba(38,139,210,0.05); }
    .sncg-action-btn:disabled { opacity:0.35; cursor:default; }
    .sncg-action-btn:disabled:hover { background:transparent; border-color:var(--fill-secondary); }
    .sncg-chat-toggle { font-size:12px; color:#268BD2; cursor:pointer; margin-top:12px; }
    .sncg-chat-area { margin-top:8px; }
    .sncg-chat-messages { max-height:200px; overflow-y:auto; padding:8px; border:1px solid var(--fill-secondary); border-radius:6px; margin-bottom:6px; font-size:12px; }
    .sncg-chat-input-row { display:flex; gap:4px; }
    .sncg-chat-input { flex:1; padding:6px; border:1px solid var(--fill-secondary); border-radius:4px; font-size:12px; background:var(--fill-primary-alt); color:var(--fill-primary); }
    .sncg-chat-send { padding:6px 12px; background:#268BD2; color:white; border:none; border-radius:4px; cursor:pointer; font-size:12px; }
    .sncg-toolbar { display:flex; gap:4px; margin-bottom:8px; }
    .sncg-toolbar-btn { padding:2px 6px; border:1px solid var(--fill-secondary); border-radius:4px; background:transparent; cursor:pointer; font-size:14px; color:var(--fill-primary); }
    .sncg-toolbar-btn:hover { background:var(--fill-secondary); }
    .sncg-hidden { display:none !important; }
  `;
  body.appendChild(style);

  const root = doc.createElement("div");
  root.id = "sncg-root";
  root.className = "sncg-panel";
  root.style.position = "relative";
  body.appendChild(root);

  if (!item || (!item.isRegularItem() && !item.isNote())) {
    root.innerHTML = '<p style="color:var(--fill-secondary);">请选择一个条目或打开一篇笔记</p>';
    return;
  }

  const title = item.getField("title") || "无标题";
  const audioAttachments = findAllAudioSources(item);
  if (audioAttachments.length > 0 && !currentAudio) {
    currentAudio = audioAttachments[0];
    selectedAudioUrls = audioAttachments.map(a => a.url || a.localPath).filter(Boolean);
  }

  // ---- Toolbar ----
  const toolbar = doc.createElement("div");
  toolbar.style.cssText = "display:flex;align-items:center;gap:4px;margin-bottom:8px;justify-content:space-between;";

  const toolbarLeft = doc.createElement("div");
  toolbarLeft.style.cssText = "display:flex;gap:4px;align-items:center;";

  // ---- Settings gear icon + dropdown menu ----
  const gearBtn = makeIconBtn(doc, "⚙", "设置");

  const dropdownMenu = doc.createElement("div");
  dropdownMenu.style.cssText = "position:absolute;top:100%;left:0;background:white;border:1px solid #ccc;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,0.15);z-index:9999;min-width:140px;display:none;";

  const menuItems: [string, string, () => void][] = [
    ["ASR 配置", "🎤", () => openPrefs(doc, "asr")],
    ["LLM 配置", "🧠", () => openPrefs(doc, "llm")],
    ["热词管理", "🔥", () => openPrefs(doc, "hotwords")],
    ["声纹识别", "👤", () => openPrefs(doc, "voiceprint")],
  ];
  menuItems.forEach(([label, icon, handler]) => {
    const mi = doc.createElement("div");
    mi.textContent = `${icon} ${label}`;
    mi.style.cssText = "padding:8px 14px;cursor:pointer;font-size:12px;white-space:nowrap;color:var(--fill-primary);";
    mi.addEventListener("mouseenter", () => { mi.style.background = "var(--fill-secondary)"; });
    mi.addEventListener("mouseleave", () => { mi.style.background = "transparent"; });
    mi.addEventListener("click", (e) => {
      e.stopPropagation();
      dropdownMenu.style.display = "none";
      handler();
    });
    dropdownMenu.appendChild(mi);
  });

  // Click gear → toggle dropdown
  gearBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    dropdownMenu.style.display = dropdownMenu.style.display === "none" ? "block" : "none";
  });

  // Click outside → close dropdown
  doc.addEventListener("click", () => { dropdownMenu.style.display = "none"; });

  const gearWrapper = doc.createElement("div");
  gearWrapper.style.cssText = "position:relative;display:inline-block;";
  gearWrapper.appendChild(gearBtn);
  gearWrapper.appendChild(dropdownMenu);
  toolbarLeft.appendChild(gearWrapper);

  toolbarLeft.appendChild(makeIconBtn(doc, "↻", "刷新", () => handleRefresh(doc, body, item)));

  toolbar.appendChild(toolbarLeft);

  root.appendChild(toolbar);

  // ---- Document name ----
  const docName = doc.createElement("p");
  docName.className = "sncg-doc-name";
  docName.textContent = `📄 ${title}`;
  root.appendChild(docName);

  // ---- Audio Links ----
  const audioSection = doc.createElement("div");
  audioSection.className = "sncg-section";
  const audioTitle = doc.createElement("p");
  audioTitle.className = "sncg-section-title";
  audioTitle.textContent = "音频链接";
  audioSection.appendChild(audioTitle);

  if (audioAttachments.length === 0) {
    audioSection.innerHTML += '<p style="font-size:11px;color:var(--fill-secondary);">未检测到音频来源。请确保笔记中含有 <code>audio_url: "https://...mp3"</code> 字段。</p>';
  } else {
    // Show label with count info
    const infoP = doc.createElement("p");
    infoP.style.cssText = "font-size:10px;color:var(--fill-secondary);margin:0 0 4px 0;";
    infoP.textContent = `共 ${audioAttachments.length} 个音频源（勾选后开始转写）`;
    audioSection.appendChild(infoP);

    audioAttachments.forEach((a, idx) => {
      const row = doc.createElement("div");
      row.className = "sncg-link-item";
      row.style.cssText = "padding:2px 0;";
      const cb = doc.createElement("input");
      cb.type = "checkbox";
      const url = a.url || a.localPath;
      cb.checked = selectedAudioUrls.includes(url);
      cb.id = `sncg-audio-cb-${idx}`;
      cb.style.cssText = "margin:0 4px 0 0;";
      cb.addEventListener("change", () => {
        if (cb.checked) selectedAudioUrls.push(url);
        else selectedAudioUrls = selectedAudioUrls.filter(u => u !== url);
      });
      const label = doc.createElement("label");
      label.htmlFor = `sncg-audio-cb-${idx}`;
      // Show filename and source info
      const displayName = a.filename || a.title || url.split("/").pop() || "音频文件";
      const sourceTag = a.sourceNote ? "[笔记]" : "";
      const sizeTag = a.fileSize ? `(${(a.fileSize/1024/1024).toFixed(1)}MB)` : "";
      label.textContent = `${sourceTag} ${displayName} ${sizeTag}`;
      label.title = url;
      label.style.cssText = "font-size:11px;cursor:pointer;word-break:break-all;";
      row.appendChild(cb);
      row.appendChild(label);
      audioSection.appendChild(row);
    });
  }
  root.appendChild(audioSection);

  // ---- Progress indicator (4 dots + labels + lines) ----
  const progressWrap = doc.createElement("div");
  progressWrap.className = "sncg-progress";
  const progressLabel = doc.createElement("p");
  progressLabel.className = "sncg-section-title";
  progressLabel.textContent = "处理进度";
  progressWrap.appendChild(progressLabel);

  // Download paths area (above progress dots, hidden by default)
  const downloadPaths = doc.createElement("div");
  downloadPaths.className = "sncg-download-paths";
  downloadPaths.id = "sncg-download-paths";
  downloadPaths.style.display = "none";
  progressWrap.appendChild(downloadPaths);

  const dotsRow = doc.createElement("div");
  dotsRow.className = "sncg-progress-dots-row";
  dotsRow.id = "sncg-progress-row";
  STAGES.forEach((label, i) => {
    const item = doc.createElement("div");
    item.className = "sncg-progress-item";

    // Connection line (not for first item)
    if (i > 0) {
      const line = doc.createElement("div");
      line.className = "sncg-progress-line";
      line.id = `sncg-line-${i}`;
      item.appendChild(line);
    }

    // Dot
    const dot = doc.createElement("div");
    dot.className = "sncg-progress-dot";
    dot.id = `sncg-dot-${i}`;
    item.appendChild(dot);

    // Label
    const lbl = doc.createElement("span");
    lbl.className = "sncg-progress-label";
    lbl.id = `sncg-label-${i}`;
    lbl.textContent = label;
    item.appendChild(lbl);

    dotsRow.appendChild(item);
  });
  progressWrap.appendChild(dotsRow);

  root.appendChild(progressWrap);

  // ---- Model status ----
  const modelLine = doc.createElement("p");
  modelLine.className = "sncg-model-line";
  const asr = getActiveASRConfig();
  const llm = getActiveLLMConfig();
  modelLine.textContent = `ASR: ${asr?.model || "未配置"}  |  LLM: ${llm?.model || "未配置"}`;
  root.appendChild(modelLine);

  // Render download paths from saved data
  renderDownloadPaths(doc, item);

  // ---- Template Picker (renderTemplateSection) ----
  renderTemplateSection(doc, root);

  // ---- Start button ----
  const startBtn = doc.createElement("button");
  startBtn.className = "sncg-btn-primary";
  startBtn.textContent = "▶ 开始转写总结";
  startBtn.addEventListener("click", () => handleStartClick(doc, item, startBtn));
  root.appendChild(startBtn);

  // ---- Action buttons row (4 columns) ----
  const actionRow = doc.createElement("div");
  actionRow.className = "sncg-action-row";

  // Helper: icon + label button
  const createActionBtn = (icon: string, label: string, onClick: () => void): HTMLButtonElement => {
    const btn = doc.createElement("button");
    btn.className = "sncg-action-btn";
    btn.innerHTML = `<span>${icon}</span><span>${label}</span>`;
    btn.addEventListener("click", onClick);
    return btn;
  };

  // Track action buttons so we can lock/unlock them during async ops
  const actionButtons: HTMLButtonElement[] = [];

  function updateActionButtons() {
    const busy = startBtn.disabled;
    const active = !busy && hasTranscript;
    actionButtons[0].disabled = !active;
    actionButtons[1].disabled = !active;
    actionButtons[2].disabled = !active;
    actionButtons[3].disabled = !active;
  }

  const btnRetranscribe = createActionBtn("🔄", "重新转写", () => {
    if (startBtn.disabled) return;
    updateActionButtons();
    handleReTranscribe(doc, item, startBtn, updateActionButtons);
  });

  const btnResummarize = createActionBtn("📝", "重新总结", () => {
    Zotero.logError("SNCG: btnResummarize clicked, startBtn.disabled=" + startBtn.disabled);
    if (startBtn.disabled) return;
    updateActionButtons();
    handleReSummarize(doc, item, startBtn, updateActionButtons);
  });

  const btnVoiceCorrect = createActionBtn("🎤", "人声勘正", () => {
    if (startBtn.disabled) return;
    updateActionButtons();
    handleVoiceCorrect(doc, item, startBtn, updateActionButtons);
  });

  const btnVoiceprint = createActionBtn("🔊", "声纹采样", () => {
    if (startBtn.disabled) return;
    updateActionButtons();
    handleVoiceprintSample(doc, item, startBtn, updateActionButtons);
  });

  actionButtons.push(btnRetranscribe, btnResummarize, btnVoiceCorrect, btnVoiceprint);
  updateActionButtons();

  actionRow.appendChild(btnRetranscribe);
  actionRow.appendChild(btnResummarize);
  actionRow.appendChild(btnVoiceCorrect);
  actionRow.appendChild(btnVoiceprint);
  root.appendChild(actionRow);

  // ---- AI小录 (always visible, resizable) ----
  let chatHeight = 200; // default height in px

  const chatArea = doc.createElement("div");
  chatArea.style.cssText = "display:flex;flex-direction:column;overflow:hidden;margin-top:12px;";

  // Drag handle
  const dragHandle = doc.createElement("div");
  dragHandle.style.cssText = "height:6px;background:var(--fill-secondary);border-radius:3px;cursor:ns-resize;margin-bottom:4px;text-align:center;line-height:6px;font-size:8px;user-select:none;";
  dragHandle.textContent = "═══";
  dragHandle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = chatArea.offsetHeight || chatHeight;
    const onMove = (me: MouseEvent) => {
      const newH = Math.max(120, Math.min(800, startH + (startY - me.clientY)));
      chatHeight = newH;
      chatArea.style.maxHeight = `${newH}px`;
    };
    const onUp = () => { doc.removeEventListener("mousemove", onMove); doc.removeEventListener("mouseup", onUp); };
    doc.addEventListener("mousemove", onMove);
    doc.addEventListener("mouseup", onUp);
  });
  chatArea.appendChild(dragHandle);

  // Chat label
  const chatLabel = doc.createElement("div");
  chatLabel.style.cssText = "font-size:11px;font-weight:600;color:var(--fill-secondary);margin-bottom:4px;";
  chatLabel.textContent = "AI小录";
  chatArea.appendChild(chatLabel);

  // Messages area
  const chatMessages = doc.createElement("div");
  chatMessages.id = "sncg-chat-messages";
  chatMessages.style.cssText = "max-height:300px;overflow-y:auto;padding:6px;border:1px solid var(--fill-secondary);border-radius:6px;margin-bottom:6px;font-size:12px;min-height:60px;";
  chatMessages.innerHTML = '<p style="color:var(--fill-secondary);font-size:11px;text-align:center;">基于当前条目内容进行 AI 问答。</p>';
  chatArea.appendChild(chatMessages);

  // Input area — use textarea for multiline
  const chatInputRow = doc.createElement("div");
  chatInputRow.style.cssText = "display:flex;gap:4px;";
  const chatInput = doc.createElement("textarea");
  chatInput.id = "sncg-chat-input";
  chatInput.placeholder = "输入问题... (Enter 发送, Shift+Enter 换行)";
  chatInput.style.cssText = "flex:1;padding:6px;border:1px solid var(--fill-secondary);border-radius:4px;font-size:12px;background:var(--fill-primary-alt);color:var(--fill-primary);resize:none;height:48px;";
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleChatSend(doc, item, chatInput, chatMessages);
    }
  });
  chatInputRow.appendChild(chatInput);
  // No send button — Enter sends directly
  chatArea.appendChild(chatInputRow);

  // Set initial height
  chatArea.style.maxHeight = `${chatHeight}px`;

  root.appendChild(chatArea);
}

// =============================================================================
// Helpers
// =============================================================================

function makeBtn(doc: Document, text: string, title?: string, onClick?: () => void, fontSize?: string): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.className = "sncg-btn-secondary";
  btn.textContent = text;
  if (title) btn.title = title;
  if (onClick) btn.addEventListener("click", onClick);
  if (fontSize) btn.style.fontSize = fontSize;
  return btn;
}

function makeIconBtn(doc: Document, text: string, title?: string, onClick?: () => void): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.className = "sncg-btn-icon";
  btn.textContent = text;
  if (title) btn.title = title;
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

function openPrefs(doc: Document, section: string): void {
  try {
  // Remove existing overlay
  try { doc.getElementById("sncg-settings-overlay")?.remove(); } catch { /* */ }

  const titles: Record<string, string> = { asr: "ASR 引擎配置", llm: "LLM 模型配置", hotwords: "热词管理", voiceprint: "声纹识别" };

  // Backdrop
  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-settings-overlay";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10000;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  // Modal
  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:0;width:480px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  // Titlebar
  const titleBar = doc.createElement("div");
  titleBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd;flex-shrink:0;";
  const h2 = doc.createElement("h2");
  h2.style.cssText = "margin:0;font-size:15px;font-weight:600;";
  h2.textContent = titles[section] || "设置";
  titleBar.appendChild(h2);
  const closeBtn = doc.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText = "background:none;border:none;font-size:18px;cursor:pointer;color:#666;padding:0 4px;";
  closeBtn.addEventListener("click", () => backdrop.remove());
  titleBar.appendChild(closeBtn);
  modal.appendChild(titleBar);

  // Content
  const content = doc.createElement("div");
  content.style.cssText = "flex:1;overflow-y:auto;padding:12px 16px;";
  modal.appendChild(content);

  if (section === "asr") buildASRSettings(doc, content);
  else if (section === "llm") buildLLMSettings(doc, content);
  else if (section === "hotwords") buildHotwordsSettings(doc, content);
  else if (section === "voiceprint") buildVoiceprintSettings(doc, content);

  backdrop.appendChild(modal);
  const root = doc.getElementById("sncg-root");
  if (root) root.appendChild(backdrop);
  } catch(e) {
    showAlert("openPrefs error: " + String(e));
  }
}

// =============================================================================
// Template System (3-level: Featured cards → PickerModal → CustomEditor)
// =============================================================================

const FEATURED_CARD_LABELS: Record<string, string> = {
  "business-meeting": "详细纪要",
  "general": "通用模版",
  "class-summary": "学习笔记",
  "interview": "访谈记录",
};

function renderTemplateSection(doc: Document, root: HTMLElement): void {
  // Remove existing section if rebuilding
  const old = root.querySelector(".sncg-section[data-section='template']");
  if (old) old.remove();

  const section = doc.createElement("div");
  section.className = "sncg-section";
  section.setAttribute("data-section", "template");

  const title = doc.createElement("p");
  title.className = "sncg-section-title";
  title.textContent = "选择模版";
  section.appendChild(title);

  // 2x2 grid of featured cards
  const grid = doc.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:6px;";

  FEATURED_TEMPLATES.forEach((type) => {
    const tmpl = BUILTIN_TEMPLATES[type as keyof typeof BUILTIN_TEMPLATES];
    if (!tmpl) return;
    const label = FEATURED_CARD_LABELS[type] || tmpl.name;

    const card = doc.createElement("div");
    card.style.cssText = "padding:8px;border:1px solid var(--fill-secondary);border-radius:6px;cursor:pointer;font-size:12px;text-align:center;";
    if (tmpl.type === currentTemplate && currentCustomIndex === 0) {
      card.style.borderColor = "#268BD2";
      card.style.background = "rgba(38,139,210,0.1)";
    }

    const cardLabel = doc.createElement("div");
    cardLabel.style.cssText = "font-weight:600;font-size:13px;";
    cardLabel.textContent = label;

    const cardDesc = doc.createElement("div");
    cardDesc.style.cssText = "font-size:10px;color:var(--fill-secondary);margin-top:2px;";
    cardDesc.textContent = tmpl.description;

    card.appendChild(cardLabel);
    card.appendChild(cardDesc);

    card.addEventListener("click", () => {
      currentTemplate = type as TemplateType;
      currentCustomIndex = 0;
      renderTemplateSection(doc, root);
    });
    card.addEventListener("mouseenter", () => { card.style.borderColor = "var(--fill-primary)"; });
    card.addEventListener("mouseleave", () => {
      const isSel = type === currentTemplate && currentCustomIndex === 0;
      card.style.borderColor = isSel ? "#268BD2" : "var(--fill-secondary)";
    });

    grid.appendChild(card);
  });
  section.appendChild(grid);

  // "more templates..." link
  const moreLink = doc.createElement("p");
  moreLink.style.cssText = "font-size:11px;color:#268BD2;cursor:pointer;text-align:center;margin-top:4px;";
  const totalCount = Object.keys(BUILTIN_TEMPLATES).length + getCustomTemplates().length;
  moreLink.textContent = `更多模版... (共${totalCount}个)`;
  moreLink.addEventListener("click", () => showTemplatePickerModal(doc, root));
  section.appendChild(moreLink);

  // Insert before start button — use .sncg-btn-primary as anchor
  const anchor = root.querySelector(".sncg-btn-primary");
  if (anchor) {
    root.insertBefore(section, anchor);
  } else {
    root.appendChild(section);
  }
}

// =============================================================================
// TemplatePickerModal: category tabs + template cards
// =============================================================================

function showTemplatePickerModal(doc: Document, root: HTMLElement): void {
  doc.getElementById("sncg-tmpl-picker-overlay")?.remove();

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-tmpl-picker-overlay";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10000;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:16px;width:460px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  // Track selection within this modal
  let selectedType: string = currentTemplate;
  let selectedCustomIndex: number = currentCustomIndex;

  const renderContent = (activeCategory: string | null): void => {
    // Clear body
    while (modal.children.length > 1) {
      const last = modal.lastChild;
      if (last) { try { modal.removeChild(last); } catch { /* */ } }
    }

    // Category bar (top)
    const catBar = doc.createElement("div");
    catBar.style.cssText = "display:flex;gap:4px;flex-wrap:wrap;margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid #eee;";

    // "自定义" first
    const customCat = doc.createElement("button");
    customCat.textContent = "自定义";
    customCat.style.cssText = `padding:4px 10px;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:11px;background:${activeCategory === "custom" ? "#268BD2" : "transparent"};color:${activeCategory === "custom" ? "white" : "#333"};`;
    customCat.addEventListener("click", () => renderContent("custom"));
    catBar.appendChild(customCat);

    TEMPLATE_CATEGORIES.forEach((cat) => {
      const btn = doc.createElement("button");
      btn.textContent = cat.label;
      btn.style.cssText = `padding:4px 10px;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:11px;background:${activeCategory === cat.key ? "#268BD2" : "transparent"};color:${activeCategory === cat.key ? "white" : "#333"};`;
      btn.addEventListener("click", () => renderContent(cat.key));
      catBar.appendChild(btn);
    });
    modal.appendChild(catBar);

    // Card grid
    const cards = doc.createElement("div");
    cards.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:6px;overflow-y:auto;flex:1;min-height:0;padding:2px;";

    if (activeCategory === "custom") {
      // "+ create" card
      const createCard = doc.createElement("div");
      createCard.style.cssText = "padding:10px;border:1px dashed #268BD2;border-radius:6px;cursor:pointer;font-size:12px;text-align:center;color:#268BD2;";
      createCard.textContent = "+ 创建自定义模版";
      createCard.addEventListener("click", () => {
        showCustomTemplateModal(doc, null, (savedIndex) => {
          selectedType = "custom";
          selectedCustomIndex = savedIndex;
          renderContent("custom");
        });
      });
      cards.appendChild(createCard);

      const customList = getCustomTemplates();
      customList.forEach((tmpl, i) => {
        const card = makeTemplateCard(doc, tmpl, i, selectedType === "custom" && selectedCustomIndex === i, () => {
          selectedType = "custom";
          selectedCustomIndex = i;
          renderContent("custom");
        });
        // Double-click to edit
        card.addEventListener("dblclick", () => {
          showCustomTemplateModal(doc, i, (savedIndex) => {
            selectedType = "custom";
            selectedCustomIndex = savedIndex;
            renderContent("custom");
          });
        });
        // Delete button
        const delBtn = doc.createElement("span");
        delBtn.textContent = "🗑";
        delBtn.style.cssText = "position:absolute;bottom:4px;right:6px;font-size:12px;cursor:pointer;opacity:0.5;";
        delBtn.title = "删除";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const cfm = doc.createElement("div");
          cfm.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.3);z-index:10001;display:flex;align-items:center;justify-content:center;";
          const cfmBox = doc.createElement("div");
          cfmBox.style.cssText = "background:white;border-radius:6px;padding:16px;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,0.2);";
          cfmBox.innerHTML = `<p style="margin:0 0 12px 0;font-size:13px;">确定删除"${tmpl.name}"？</p>`;
          const cfmBtns = doc.createElement("div");
          cfmBtns.style.cssText = "display:flex;gap:8px;justify-content:center;";
          const yesBtn = doc.createElement("button");
          yesBtn.textContent = "确认删除";
          yesBtn.style.cssText = "padding:6px 14px;background:#e74c3c;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;";
          yesBtn.addEventListener("click", () => {
            const arr = getCustomTemplates();
            arr.splice(i, 1);
            setCustomTemplates(arr);
            if (selectedType === "custom" && selectedCustomIndex === i) {
              selectedType = "business-meeting";
              selectedCustomIndex = 0;
            }
            cfm.remove();
            renderContent("custom");
          });
          cfmBtns.appendChild(yesBtn);
          const noBtn = doc.createElement("button");
          noBtn.textContent = "取消";
          noBtn.style.cssText = "padding:6px 14px;background:#eee;border:none;border-radius:4px;cursor:pointer;font-size:12px;";
          noBtn.addEventListener("click", () => cfm.remove());
          cfmBtns.appendChild(noBtn);
          cfmBox.appendChild(cfmBtns);
          cfm.appendChild(cfmBox);
          const r = doc.getElementById("sncg-tmpl-picker-overlay");
          if (r) r.appendChild(cfm);
        });
        card.style.position = "relative";
        card.appendChild(delBtn);
        cards.appendChild(card);
      });
    } else {
      // Show built-in templates for the selected category
      const cat = TEMPLATE_CATEGORIES.find((c) => c.key === activeCategory);
      const types = cat ? cat.types : Object.keys(BUILTIN_TEMPLATES);
      types.forEach((type) => {
        const tmpl = BUILTIN_TEMPLATES[type as keyof typeof BUILTIN_TEMPLATES];
        if (!tmpl) return;
        const card = makeTemplateCard(doc, tmpl, -1, selectedType === type && selectedCustomIndex === 0, () => {
          selectedType = type;
          selectedCustomIndex = 0;
          renderContent(activeCategory);
        });
        cards.appendChild(card);
      });
    }
    modal.appendChild(cards);

    // Bottom buttons
    const bottom = doc.createElement("div");
    bottom.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:12px;padding-top:8px;border-top:1px solid #eee;";
    const cancelBtn = doc.createElement("button");
    cancelBtn.textContent = "取消";
    cancelBtn.style.cssText = "padding:6px 14px;background:#eee;border:none;border-radius:4px;cursor:pointer;font-size:12px;";
    cancelBtn.addEventListener("click", () => backdrop.remove());
    bottom.appendChild(cancelBtn);
    const confirmBtn = doc.createElement("button");
    confirmBtn.textContent = "确认";
    confirmBtn.style.cssText = "padding:6px 20px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:600;";
    confirmBtn.addEventListener("click", () => {
      currentTemplate = selectedType as TemplateType;
      currentCustomIndex = selectedCustomIndex;
      backdrop.remove();
      renderTemplateSection(doc, root);
    });
    bottom.appendChild(confirmBtn);
    modal.appendChild(bottom);
  };

  // Title bar
  const titleBar = doc.createElement("div");
  titleBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;";
  const h3 = doc.createElement("h3");
  h3.textContent = "选择模版";
  h3.style.margin = "0";
  titleBar.appendChild(h3);
  const closeX = doc.createElement("span");
  closeX.textContent = "✕";
  closeX.style.cssText = "font-size:18px;cursor:pointer;color:#999;";
  closeX.addEventListener("click", () => backdrop.remove());
  titleBar.appendChild(closeX);
  modal.appendChild(titleBar);

  // Initial render with first category
  renderContent("custom");

  backdrop.appendChild(modal);
  const rootEl = doc.getElementById("sncg-root");
  if (rootEl) rootEl.appendChild(backdrop);
}

// Helper: make a selectable template card
function makeTemplateCard(
  doc: Document,
  tmpl: SummaryTemplate,
  customIdx: number,
  isSelected: boolean,
  onClick: () => void,
): HTMLElement {
  const card = doc.createElement("div");
  card.style.cssText = `padding:8px;border:1px solid ${isSelected ? "#268BD2" : "#ddd"};border-radius:6px;cursor:pointer;font-size:12px;text-align:center;background:${isSelected ? "rgba(38,139,210,0.1)" : "transparent"};`;
  card.addEventListener("click", onClick);
  card.addEventListener("mouseenter", () => {
    if (!isSelected) card.style.borderColor = "#268BD2";
  });
  card.addEventListener("mouseleave", () => {
    if (!isSelected) card.style.borderColor = "#ddd";
  });

  const nameEl = doc.createElement("div");
  nameEl.style.cssText = "font-weight:600;font-size:12px;";
  nameEl.textContent = tmpl.name;

  const descEl = doc.createElement("div");
  descEl.style.cssText = "font-size:10px;color:#888;margin-top:2px;";
  descEl.textContent = tmpl.description;

  card.appendChild(nameEl);
  card.appendChild(descEl);
  return card;
}

// =============================================================================
// CustomTemplateModal: create / edit custom template
// =============================================================================

function showCustomTemplateModal(doc: Document, editingIndex: number | null, onSave: (savedIndex: number) => void): void {
  doc.getElementById("sncg-custom-tmpl-overlay")?.remove();

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-custom-tmpl-overlay";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10001;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:16px;width:420px;max-width:95vw;box-shadow:0 8px 32px rgba(0,0,0,0.25);";

  const h3 = doc.createElement("h3");
  h3.textContent = "我的自定义模版";
  h3.style.margin = "0 0 12px 0";
  modal.appendChild(h3);

  const existing = editingIndex !== null && editingIndex !== undefined ? getCustomTemplates()[editingIndex] : null;

  // Name field
  const nameRow = mkFieldRow("模版名称", doc);
  const nameInput = doc.createElement("input");
  nameInput.style.cssText = "width:100%;padding:6px;border:1px solid #ccc;border-radius:4px;font-size:12px;box-sizing:border-box;";
  nameInput.placeholder = "如：我的会议模板";
  if (existing) nameInput.value = existing.name;
  nameRow.appendChild(nameInput);
  modal.appendChild(nameRow);

  // System prompt field
  const promptRow = mkFieldRow("提示词", doc);
  const promptInput = doc.createElement("textarea");
  promptInput.style.cssText = "width:100%;height:200px;padding:6px;border:1px solid #ccc;border-radius:4px;font-size:12px;box-sizing:border-box;resize:vertical;";
  promptInput.placeholder = "输入 System Prompt 指导 LLM 总结...";
  if (existing) promptInput.value = existing.systemPrompt;
  promptRow.appendChild(promptInput);
  modal.appendChild(promptRow);

  // Submit button
  const submitBtn = doc.createElement("button");
  submitBtn.textContent = "提交";
  submitBtn.style.cssText = "width:100%;padding:8px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:600;margin-top:8px;";
  submitBtn.addEventListener("click", () => {
    const name = nameInput.value.trim();
    const prompt = promptInput.value.trim();
    if (!name || !prompt) {
      try { (Services as any).prompt.alert(null, "SonicNoteGeek", "模版名称和提示词不能为空"); } catch { /* */ }
      return;
    }
    const newTmpl: SummaryTemplate = {
      type: "custom",
      name,
      description: "",
      systemPrompt: prompt,
      outputFormat: "",
    };
    const arr = getCustomTemplates();
    let savedIndex: number;
    if (editingIndex !== null && editingIndex !== undefined) {
      arr[editingIndex] = newTmpl;
      savedIndex = editingIndex;
    } else {
      arr.push(newTmpl);
      savedIndex = arr.length - 1;
    }
    setCustomTemplates(arr);
    backdrop.remove();
    onSave(savedIndex);
  });
  modal.appendChild(submitBtn);

  backdrop.appendChild(modal);
  const rootEl = doc.getElementById("sncg-root");
  if (rootEl) rootEl.appendChild(backdrop);
}

// =============================================================================
// Refresh / Document State Detection
// =============================================================================

function handleRefresh(doc: Document, body: HTMLElement, item?: Zotero.Item, silent?: boolean): void {
  if (!item || (!item.isRegularItem() && !item.isNote())) {
    if (!silent) showAlert("请先选择一个条目或打开一篇笔记");
    return;
  }

  // Step 1: Rescan audio sources
  currentAudio = null;
  selectedAudioUrls = [];
  const audioAttachments = findAllAudioSources(item);
  if (audioAttachments.length > 0) {
    currentAudio = audioAttachments[0];
    selectedAudioUrls = audioAttachments.map(a => a.url || a.localPath).filter(Boolean);
  }
  hasAudioFiles = audioAttachments.length > 0;

  // Step 2: Detect document state — check if notes with transcript/summary exist
  hasTranscript = false;
  hasSummary = false;
  transcriptionDone = false;

  function checkNoteText(text: string): void {
    if (hasTranscriptMarker(text)) {
      hasTranscript = true;
    }
    if (text.includes(">总结<") || text.includes(">内容概要<")
        || text.includes(">核心观点<") || text.includes(">讨论议题<")
        || text.includes("## 总结") || text.includes("## 内容概要")
        || text.includes("## 核心观点") || text.includes("## 讨论议题")) {
      hasSummary = true;
    }
  }

  // Check current item if it's a note
  if (item.isNote()) {
    try { checkNoteText(item.getNote()); } catch { /* */ }
  }

  // Check child notes
  try {
    const noteIds = item.getNotes?.() || [];
    for (const noteId of noteIds) {
      try {
        const note = Zotero.Items.get(noteId);
        if (!note || !note.isNote()) continue;
        checkNoteText(note.getNote());
      } catch { /* skip inaccessible notes */ }
    }
  } catch { /* getNotes may not exist */ }

  transcriptionDone = hasTranscript && hasSummary;

  // Step 2.5: Scan for previously downloaded audio files
  detectedDownloadPaths = [];
  const sourceTitle = String(item.getField("title") || "无标题");
  try {
    const tempDir = Zotero.getTempDirectory();
    const dirPath = `${tempDir.path}/${sourceTitle}`;
    // Check if we have a subdirectory named after the item title
    if (Zotero.File.pathExists && Zotero.File.pathExists(dirPath)) {
      // Zotero doesn't expose directory listing API, so we rely on processor records
    }
  } catch { /* */ }

  // Also collect from processor's cached paths (real files only)
  if (processor && processor.lastDownloadedPaths.length > 0) {
    for (const p of processor.lastDownloadedPaths) {
      if (!p.startsWith("http://") && !p.startsWith("https://")) {
        // Check file exists
        try {
          if (Zotero.File.pathExists && Zotero.File.pathExists(p)) {
            detectedDownloadPaths.push(p);
          }
        } catch {
          // If can't verify, still include it
          detectedDownloadPaths.push(p);
        }
      }
    }
  }

  // Step 3: Rebuild UI
  buildPanelUI(doc, body, item);

  // Step 4: Show status notice (skip on silent/initial render)
  if (!silent) {
    const parts: string[] = [];
    parts.push(`已刷新: ${item.getField("title") || "无标题"}`);
    parts.push(`检测到 ${audioAttachments.length} 个音频`);
    if (hasTranscript) parts.push("已有转录原文");
    if (hasSummary) parts.push("已有总结");
    if (transcriptionDone) parts.push("（完整处理已完成）");
    showAlert(parts.join(" | "));
  }
}

// =============================================================================
// Download Paths Display
// =============================================================================

function renderDownloadPaths(doc: Document, item?: Zotero.Item): void {
  const dlEl = doc.getElementById("sncg-download-paths");
  if (!dlEl) return;

  const seen = new Set<string>();
  const allPaths: string[] = [];
  const savedErrors: Array<{ url: string; error: string }> = [];

  // Source 1: processor.lastDownloadedPaths (from current/previous processing)
  let savedPaths: string[] = [];
  if (processor) {
    savedPaths = processor.lastDownloadedPaths.slice();
    savedErrors.push(...processor.lastDownloadErrors);
  }

  // Source 2: detectedDownloadPaths (from handleRefresh scan)
  const detectedPaths = detectedDownloadPaths.slice();

  // Source 3: Original audio URLs (always available from selectedAudioUrls)
  const originalUrls = selectedAudioUrls.slice();

  // Merge + deduplicate (exclude HTTP URLs)
  const tempDir = (() => {
    try { return Zotero.getTempDirectory().path; } catch { return ""; }
  })();

  for (const p of [...savedPaths, ...detectedPaths, ...originalUrls]) {
    if (!p || p.startsWith("http://") || p.startsWith("https://")) continue;
    // Standardize to absolute path
    const abs = p.startsWith("/") ? p : (tempDir ? `${tempDir}/${p}` : p);
    if (seen.has(abs)) continue;
    seen.add(abs);
    allPaths.push(abs);
  }

  // Collect all paths (even HTTP URLs) for the "no download" check
  const allRawPaths = [...savedPaths, ...detectedPaths, ...originalUrls];
  const hasPaths = allRawPaths.length > 0;

  dlEl.innerHTML = "";

  if (allPaths.length > 0) {
    dlEl.style.display = "block";
    const heading = doc.createElement("div");
    heading.className = "sncg-dl-heading";
    heading.textContent = "音频下载:";
    dlEl.appendChild(heading);

    for (const absPath of allPaths) {
      const span = doc.createElement("span");
      span.className = "sncg-dl-url";
      span.textContent = absPath;
      dlEl.appendChild(span);
    }

    // Errors (red)
    if (savedErrors.length > 0) {
      for (const err of savedErrors) {
        const errDiv = doc.createElement("div");
        errDiv.className = "sncg-dl-error";
        errDiv.textContent = `下载失败: ${err.error} (${err.url.substring(0, 60)}...)`;
        dlEl.appendChild(errDiv);
      }
    }
  } else if (allPaths.length === 0 && hasPaths) {
    // All paths are remote URLs (download failed fallback)
    dlEl.style.display = "block";
    const span = doc.createElement("span");
    span.className = "sncg-dl-label";
    span.textContent = "文件未下载 (远程引用)";
    dlEl.appendChild(span);
  } else {
    dlEl.style.display = "none";
  }
}

// =============================================================================
// Processing
// =============================================================================

/** Re-transcribe only: skip download + skip LLM, replace just the transcript block. */
async function handleReTranscribe(doc: Document, item: Zotero.Item, startBtn: HTMLButtonElement, onDone: () => void): Promise<void> {
  const asrConfig = getActiveASRConfig();
  if (!asrConfig) { showAlert("请先配置 ASR 模型"); return; }

  // ── Resolve audio paths (same logic as processor's process method) ──
  const isCloudASR = !asrConfig.protocol.startsWith("local-") && asrConfig.protocol !== "xunfei";
  let audioPaths: string[];
  if (isCloudASR) {
    audioPaths = processor?.lastOriginalUrls?.length
      ? [...processor.lastOriginalUrls]
      : [...selectedAudioUrls];
  } else {
    audioPaths = processor?.lastDownloadedPaths?.length
      ? [...processor.lastDownloadedPaths]
      : [...selectedAudioUrls];
  }
  if (audioPaths.length === 0) {
    showAlert("请先执行「开始转写总结」下载音频");
    return;
  }

  // ── Find target note ──
  let targetNote: Zotero.Item | null = null;
  if (item.isNote()) {
    targetNote = item;
  } else {
    const childNotes: number[] = item.isRegularItem() ? ((item as any).getNotes?.() || []) : [];
    for (const noteId of childNotes) {
      try {
        const note = Zotero.Items.get(noteId);
        if (!note || !note.isNote()) continue;
        const noteText = note.getNote();
        const hasAudioUrl = /audio_url\s*:/i.test(noteText)
          || /https?:\/\/[^\s<>"{}|\\^`\[\]]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm)/i.test(noteText);
        if (hasAudioUrl) { targetNote = note; break; }
      } catch { /* skip */ }
    }
    if (!targetNote && childNotes.length > 0) {
      try { targetNote = Zotero.Items.get(childNotes[0]); } catch { /* */ }
    }
  }
  if (!targetNote) { showAlert("找不到目标笔记，请先执行一次「开始转写总结」"); return; }

  // ── Lock UI ──
  startBtn.disabled = true;
  startBtn.textContent = "转写中...";

  try {
    if (!processor) processor = new AudioProcessor();
    const speakerConfig = getSpeakerDiarizationConfig();
    const hotWords = getHotWords();
    const voiceprintLibrary = getVoiceprintLibrary();

    // Run ASR + speaker diarization only
    const transcript = await processor.transcribeOnly(
      audioPaths, asrConfig, speakerConfig, voiceprintLibrary, hotWords,
    );

    // Generate transcript-only HTML
    const date = new Date();
    let totalDur = 0;
    for (const seg of transcript) {
      const parts = seg.endTime.split(":").map(Number);
      if (parts.length === 3) totalDur = Math.max(totalDur, parts[0]*3600 + parts[1]*60 + parts[2]);
      else if (parts.length === 2) totalDur = Math.max(totalDur, parts[0]*60 + parts[1]);
    }
    const spkCount = new Set(transcript.map(s => s.speaker)).size;
    const dateStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;

    let transcriptHtml = "<hr>\n<h2>转录信息</h2>\n<ul>\n";
    transcriptHtml += `<li><strong>时长</strong>：${escapeHtml(formatDurationMd(totalDur))}</li>\n`;
    transcriptHtml += `<li><strong>发言人</strong>：${spkCount} 位</li>\n`;
    transcriptHtml += `<li><strong>日期</strong>：${escapeHtml(dateStr)}</li>\n`;
    transcriptHtml += `<li><strong>ASR</strong>：${escapeHtml(asrConfig.model || "")}</li>\n`;
    transcriptHtml += "</ul>\n\n<hr>\n<h2>转录原文</h2>\n";
    for (const seg of transcript) {
      const t = seg.startTime.length <= 5 ? `00:${seg.startTime}` : seg.startTime;
      transcriptHtml += `<p><strong>[${escapeHtml(t)}] ${escapeHtml(seg.speaker || "未知")}：</strong> ${escapeHtml(seg.text)}</p>\n`;
    }

    // ── Replace old transcript block in existing note ──
    let docHtml = targetNote.getNote();
    // Only normalize for parsing — the content before transcript stays as-is
    const cutIdx = findTranscriptStart(docHtml);
    const cleaned = cutIdx !== -1
      ? docHtml.substring(0, cutIdx).trimEnd()
      : docHtml.trimEnd();

    targetNote.setNote(cleaned + "\n" + transcriptHtml);
    await targetNote.save();

    hasTranscript = true;
    startBtn.textContent = "✓ 完成";
    onDone();
    setTimeout(() => { startBtn.textContent = "▶ 开始转写总结"; }, 2000);
    showAlert("重新转写完成！转录内容已更新。");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showAlert(`重新转写失败: ${msg}`);
    startBtn.textContent = "▶ 开始转写总结";
    onDone();
  } finally {
    startBtn.disabled = false;
  }
}

/** Parse transcript segments from HTML note content. */
function parseTranscriptFromContent(content: string): { segments: TranscriptSegment[]; found: boolean } {
  // First try HTML pattern: <p><strong>[MM:SS] Name：</strong> text</p>
  const htmlRe = /<p[^>]*>\s*<strong[^>]*>\s*\[(\d{2}:\d{2}(?::\d{2})?)\]\s*(.+?)[：:]\s*<\/strong>\s*(.+?)<\/p>/gi;
  const segments: TranscriptSegment[] = [];
  let match: RegExpExecArray | null;
  while ((match = htmlRe.exec(content)) !== null) {
    const time = match[1].length <= 5 ? `00:${match[1]}` : match[1];
    segments.push({
      startTime: time,
      endTime: "",
      speaker: match[2].trim(),
      text: match[3].trim(),
    });
  }
  if (segments.length > 0) return { segments, found: true };

  // Fallback: Markdown pattern **[MM:SS] Name：** text (old notes)
  const mdRe = /\*\*\[(\d{2}:\d{2}(?::\d{2})?)\]\s*(.+?)[：:]\*\*\s*(.+?)(?=\n\*\*\[|\n\n\*\*\[|\n$|$)/gs;
  while ((match = mdRe.exec(content)) !== null) {
    const time = match[1].length <= 5 ? `00:${match[1]}` : match[1];
    segments.push({
      startTime: time,
      endTime: "",
      speaker: match[2].trim(),
      text: match[3].trim(),
    });
  }
  return { segments, found: segments.length > 0 };
}

/** Re-summarize only: parse transcript from doc, run just LLM, insert summary after frontmatter. */
let templatePickCallback: ((type: string, customIdx: number) => void) | null = null;

async function handleReSummarize(doc: Document, item: Zotero.Item, startBtn: HTMLButtonElement, onDone: () => void): Promise<void> {
  Zotero.logError("SNCG: handleReSummarize START");
  const llmConfig = getActiveLLMConfig();
  Zotero.logError("SNCG: handleReSummarize llm config: " + JSON.stringify({ hasKey: !!llmConfig?.apiKey, model: llmConfig?.model }));
  if (!llmConfig?.apiKey) { showAlert("请配置 LLM API Key"); return; }

  // ── Find target note ──
  let targetNote: Zotero.Item | null = null;
  if (item.isNote()) {
    targetNote = item;
  } else {
    const childNotes: number[] = item.isRegularItem() ? ((item as any).getNotes?.() || []) : [];
    for (const noteId of childNotes) {
      try {
        const note = Zotero.Items.get(noteId);
        if (!note || !note.isNote()) continue;
        const noteText = note.getNote();
        const hasAudioUrl = /audio_url\s*:/i.test(noteText)
          || /https?:\/\/[^\s<>"{}|\\^`\[\]]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm)/i.test(noteText);
        if (hasAudioUrl) { targetNote = note; break; }
      } catch { /* skip */ }
    }
    if (!targetNote && childNotes.length > 0) {
      try { targetNote = Zotero.Items.get(childNotes[0]); } catch { /* */ }
    }
  }
  if (!targetNote) { showAlert("找不到目标笔记，请先执行一次「开始转写总结」"); Zotero.logError("SNCG: handleReSummarize no targetNote"); return; }

  // ── Parse transcript from doc ──
  let docContent = targetNote.getNote();
  Zotero.logError(`SNCG: handleReSummarize doc content length: ${docContent.length}`);
  const { segments, found } = parseTranscriptFromContent(docContent);
  Zotero.logError(`SNCG: handleReSummarize parse result: found=${found}, segments=${segments.length}`);
  if (!found) { showAlert("未在文档中找到转录原文，请先执行「开始转写总结」或「重新转写」"); return; }

  // ── Resolve template (use currently selected) ──
  const selectedTemplate = getTemplate(currentTemplate, getCustomTemplates(), currentCustomIndex);
  const templateName = selectedTemplate?.name || "通用";

  // ── Show template picker first, then summarize ──
  const doSummarize = async () => {
    // ── Lock UI ──
    startBtn.disabled = true;
    startBtn.textContent = "总结中...";

    try {
      if (!processor) processor = new AudioProcessor();
      const template = getTemplate(currentTemplate, getCustomTemplates(), currentCustomIndex);

      // Only summarize based on transcript text — no re-ASR
      const result = await processor.summarizeOnly(
        segments, llmConfig, currentTemplate, template?.systemPrompt,
      );

      // ── Build summary HTML block using mdToHtml ──
      let summaryHtml = "";
      summaryHtml += `<h2>📝 ${escapeHtml(templateName)}</h2>\n`;
      summaryHtml += mdToHtml(result.summary);
      if (result.keywords.length > 0) {
        summaryHtml += `<p><strong>关键词</strong>：${escapeHtml(result.keywords.join("、"))}</p>\n`;
      }
      if (result.actionItems.length > 0) {
        summaryHtml += "<p><strong>行动项</strong>：</p>\n<ul>\n";
        for (const a of result.actionItems) { summaryHtml += `<li>${escapeHtml(a)}</li>\n`; }
        summaryHtml += "</ul>\n";
      }

      // ── Re-read fresh content and insert summary after recording info block ──
      let freshContent = targetNote.getNote();
      const transcriptStart = findTranscriptStart(freshContent);

      // Split: everything before transcript (keep), transcript block (replace)
      let head: string;
      let tail: string;
      if (transcriptStart > 0) {
        head = freshContent.substring(0, transcriptStart).trimEnd();
        tail = freshContent.substring(transcriptStart);
      } else {
        head = freshContent.trimEnd();
        tail = "";
      }

      // Strip old summary keywords/action-items from head (keep meta + previous summaries)
      const oldSumIdx = findSummaryStart(head);
      if (oldSumIdx > 0) {
        head = head.substring(0, oldSumIdx).trimEnd();
      }

      // Final output: head (meta + old) + new summary + transcript
      targetNote.setNote((head + "\n" + summaryHtml + "\n" + tail).trim());
      await targetNote.save();

      hasSummary = true;
      startBtn.textContent = "✓ 完成";
      onDone();
      setTimeout(() => { startBtn.textContent = "▶ 开始转写总结"; }, 2000);
      showAlert("重新总结完成！总结内容已插入文档。");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showAlert(`重新总结失败: ${msg}`);
      startBtn.textContent = "▶ 开始转写总结";
      onDone();
    } finally {
      startBtn.disabled = false;
    }
  };

  // ── Show template picker as a modal
  Zotero.logError("SNCG: handleReSummarize showing template picker");
  showTemplatePickerForReSummarize(doc, doSummarize);
}

/** Find end of recording info meta block (录音信息). Returns index after the closing <hr/> */
function findMetaBlockEnd(html: string): number {
  // Look for "📋 录音信息" heading
  const patterns = [
    /<h2[^>]*>📋 录音信息<\/h2>/i,
    /<h2[^>]*>录音信息<\/h2>/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m.index !== undefined) {
      // Find the next <hr/> after this heading
      const afterHeading = html.indexOf("</h2>", m.index) + 5;
      const hrIdx = html.indexOf("<hr/>", afterHeading);
      if (hrIdx > afterHeading && hrIdx < afterHeading + 5000) {
        return hrIdx + 5; // after </hr>
      }
      // Also try <hr>
      const hr2Idx = html.indexOf("<hr>", afterHeading);
      if (hr2Idx > afterHeading && hr2Idx < afterHeading + 5000) {
        return hr2Idx + 4;
      }
      return afterHeading;
    }
  }
  return -1;
}

/** Show template picker in a modal for "重新总结", then call onComplete. */
function showTemplatePickerForReSummarize(doc: Document, onComplete: () => void): void {
  // Remove any existing overlay
  doc.getElementById("sncg-retmpl-overlay")?.remove();

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-retmpl-overlay";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10000;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:16px;width:460px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  const titleEl = doc.createElement("h3");
  titleEl.textContent = "选择总结模版";
  titleEl.style.cssText = "margin:0 0 8px 0;font-size:14px;text-align:center;";
  modal.appendChild(titleEl);

  let selType: string = currentTemplate;
  let selCustomIdx: number = currentCustomIndex;

  const renderContent = (activeCategory: string | null): void => {
    // Remove body children (keep title)
    while (modal.children.length > 1) {
      const last = modal.lastChild;
      if (last) { try { modal.removeChild(last); } catch { /* */ } }
    }

    const catBar = doc.createElement("div");
    catBar.style.cssText = "display:flex;gap:4px;flex-wrap:wrap;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #eee;";

    const customCat = doc.createElement("button");
    customCat.textContent = "自定义";
    customCat.style.cssText = `padding:4px 10px;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:11px;background:${activeCategory === "custom" ? "#268BD2" : "transparent"};color:${activeCategory === "custom" ? "white" : "#333"};`;
    customCat.addEventListener("click", () => renderContent("custom"));
    catBar.appendChild(customCat);

    TEMPLATE_CATEGORIES.forEach((cat) => {
      const btn = doc.createElement("button");
      btn.textContent = cat.label;
      btn.style.cssText = `padding:4px 10px;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:11px;background:${activeCategory === cat.key ? "#268BD2" : "transparent"};color:${activeCategory === cat.key ? "white" : "#333"};`;
      btn.addEventListener("click", () => renderContent(cat.key));
      catBar.appendChild(btn);
    });
    modal.appendChild(catBar);

    const cards = doc.createElement("div");
    cards.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:6px;overflow-y:auto;flex:1;min-height:0;padding:2px;";

    if (activeCategory === "custom") {
      const customList = getCustomTemplates();
      if (customList.length === 0) {
        const emptyMsg = doc.createElement("p");
        emptyMsg.textContent = "暂无自定义模版";
        emptyMsg.style.cssText = "font-size:12px;color:#999;text-align:center;grid-column:1/-1;padding:20px;";
        cards.appendChild(emptyMsg);
      } else {
        customList.forEach((tmpl, i) => {
          const card = makeTemplateCard(doc, tmpl, i, selType === "custom" && selCustomIdx === i, () => {
            selType = "custom";
            selCustomIdx = i;
            renderContent("custom");
          });
          cards.appendChild(card);
        });
      }
    } else {
      const cat = TEMPLATE_CATEGORIES.find((c) => c.key === activeCategory);
      const types = cat ? cat.types : Object.keys(BUILTIN_TEMPLATES);
      types.forEach((type) => {
        const tmpl = BUILTIN_TEMPLATES[type as keyof typeof BUILTIN_TEMPLATES];
        if (!tmpl) return;
        const card = makeTemplateCard(doc, tmpl, -1, selType === type && selCustomIdx === 0, () => {
          selType = type;
          selCustomIdx = 0;
          renderContent(activeCategory);
        });
        cards.appendChild(card);
      });
    }
    modal.appendChild(cards);

    // Confirm / Cancel
    const btnRow = doc.createElement("div");
    btnRow.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid #eee;";

    const cancelBtn = doc.createElement("button");
    cancelBtn.textContent = "取消";
    cancelBtn.style.cssText = "padding:6px 16px;border:1px solid #ccc;border-radius:4px;cursor:pointer;font-size:12px;background:transparent;";
    cancelBtn.addEventListener("click", () => backdrop.remove());

    const confirmBtn = doc.createElement("button");
    confirmBtn.textContent = "开始总结";
    confirmBtn.style.cssText = "padding:6px 16px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:bold;";
    confirmBtn.addEventListener("click", () => {
      currentTemplate = selType as TemplateType;
      currentCustomIndex = selCustomIdx;
      backdrop.remove();
      onComplete();
    });

    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(confirmBtn);
    modal.appendChild(btnRow);
  };

  renderContent("general");

  backdrop.appendChild(modal);
  doc.body.appendChild(backdrop);
}

function formatDurationMd(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}时${m}分${s}秒`;
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

// =============================================================================
// Voice Correction — match speaker labels to real names via voiceprint service
// =============================================================================

async function handleVoiceCorrect(doc: Document, item: Zotero.Item, startBtn: HTMLButtonElement, onDone: () => void): Promise<void> {
  // Step 0: Check voiceprint service config
  const endpoint = (Zotero.Prefs.get("extensions.zotero.sonicnotegeek.voiceprintEndpoint", true) as string) || "";
  const apiKey = (Zotero.Prefs.get("extensions.zotero.sonicnotegeek.voiceprintApiKey", true) as string) || "";
  if (!endpoint) { showAlert("请先在声纹识别设置中配置服务地址"); onDone(); return; }

  const vpLibrary = getVoiceprintLibrary().filter((v) => v.audioSamplePath);
  if (vpLibrary.length === 0) { showAlert("请先在声纹库中添加至少一个带音频样本的说话人"); onDone(); return; }

  // Step 1: Find target note with transcript
  let targetNote = findTranscriptNote(item);
  if (!targetNote) { showAlert("找不到包含转录原文的笔记"); return; }

  // Step 2: Parse all speaker segments from doc (handles HTML + Markdown)
  let docContent = targetNote.getNote();
  // Normalize to text for regex parsing
  if (/<\/?\w+[^>]*>/.test(docContent)) docContent = htmlToParseableText(docContent);

  const speakerGroups = parseSpeakerSegmentsFromDoc(docContent);
  if (speakerGroups.size === 0) { showAlert("未在文档中找到转录段落。请先完成语音转写后再使用此功能。"); return; }

  // Step 3: Find audio file
  const audioPath = resolveAudioPathForItem(item);
  if (!audioPath) { showAlert("无法确定音频文件路径。请确保音频已下载或可访问。"); return; }

  startBtn.disabled = true;
  startBtn.textContent = "匹配中...";

  try {
    if (!processor) processor = new AudioProcessor();

    // Build speaker segments array for API
    const segs: Array<{ speaker_id: string; starts: number[]; ends: number[] }> = [];
    for (const [spk, data] of speakerGroups) {
      segs.push({
        speaker_id: spk,
        starts: data.starts.map((t) => parseTimeToSeconds(t)),
        ends: data.ends.map((t) => parseTimeToSeconds(t)),
      });
    }

    // Step 4: Call voiceprint service
    const labels = await processor.matchVoiceprints(audioPath, segs, getVoiceprintLibrary(), endpoint, apiKey || undefined);

    if (Object.keys(labels).length === 0) {
      showAlert("声纹服务未返回匹配结果");
      startBtn.textContent = "▶ 开始转写总结";
      startBtn.disabled = false;
      onDone();
      return;
    }

    // Step 5: Replace speaker names in HTML and Markdown
    let replaced = docContent;
    const changes: string[] = [];
    for (const [oldName, newName] of Object.entries(labels)) {
      if (oldName !== newName && newName !== "未知说话人") {
        const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        // HTML: <strong>[MM:SS] Name：</strong>
        const htmlRe = new RegExp(`(<strong[^>]*>\\[\\d{2}:\\d{2}(?::\\d{2})?\\]\\s*)${esc}([：:]\\s*<\\/strong>)`, "g");
        const htmlCount = (replaced.match(htmlRe) || []).length;
        replaced = replaced.replace(htmlRe, `$1${newName}$2`);
        // Markdown: **[MM:SS] Name：**
        const mdRe = new RegExp(`(\\*\\*\\[\\d{2}:\\d{2}(?::\\d{2})?\\]\\s*)${esc}([：:]\\*\\*)`, "g");
        const mdCount = (replaced.match(mdRe) || []).length;
        replaced = replaced.replace(mdRe, `$1${newName}$2`);
        const count = htmlCount + mdCount;
        if (count > 0) changes.push(`"${oldName}" → "${newName}" (${count}处)`);
      }
    }

    if (changes.length === 0) {
      showAlert("声纹服务已完成匹配，但无需更新（标签已正确）。");
      startBtn.textContent = "▶ 开始转写总结";
      startBtn.disabled = false;
      onDone();
      return;
    }

    targetNote.setNote(replaced);
    await targetNote.save();

    startBtn.textContent = "✓ 完成";
    onDone();
    setTimeout(() => { startBtn.textContent = "▶ 开始转写总结"; }, 2000);
    showAlert(`人声勘正完成！${changes.length}位说话人已识别:\n${changes.join("\n")}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showAlert(`人声勘正失败: ${msg}`);
    startBtn.textContent = "▶ 开始转写总结";
    onDone();
  } finally {
    startBtn.disabled = false;
  }
}

/** Parse speaker segments from doc content, grouping by speaker name.
 *  Compatible with 2 formats:
 *  A) **[MM:SS] SpeakerName：** text  (plugin-generated)
 *  B) **[start -> end] [Speaker N]**: text (external tools)
 */
function parseSpeakerSegmentsFromDoc(content: string): Map<string, { starts: string[]; ends: string[] }> {
  const map = new Map<string, { starts: string[]; ends: string[] }>();

  // Format A
  const reA = /\*\*\[(\d{2}:\d{2}(?::\d{2})?)\]\s*(.+?)[：:]\*\*/g;
  for (const m of content.matchAll(reA)) {
    const time = m[1].length <= 5 ? `00:${m[1]}` : m[1];
    const spk = m[2].trim();
    if (!map.has(spk)) map.set(spk, { starts: [], ends: [] });
    const g = map.get(spk)!;
    if (!g.starts.includes(time)) {
      g.starts.push(time);
      g.ends.push(time); // single timestamp — ends same as starts for API
    }
  }

  // Format B: **[start -> end] [Speaker N]**: text
  const reB = /\*\*\[(\d{2}:\d{2}(?::\d{2})?)\s*->\s*(\d{2}:\d{2}(?::\d{2})?)\]\s*\[([^\]]+)\]:\*\*/g;
  if (map.size === 0) {
    for (const m of content.matchAll(reB)) {
      const start = m[1].length <= 5 ? `00:${m[1]}` : m[1];
      const end = m[2].length <= 5 ? `00:${m[2]}` : m[2];
      const spk = m[3].trim();
      if (!map.has(spk)) map.set(spk, { starts: [], ends: [] });
      map.get(spk)!.starts.push(start);
      map.get(spk)!.ends.push(end);
    }
  }

  return map;
}

/** Check if text contains transcript markers in either Markdown or HTML format. */
function hasTranscriptMarker(text: string): boolean {
  return text.includes("## 转录原文") || text.includes("## 转录信息")
      || text.includes("### 转录原文") || text.includes("### 转录信息")
      || text.includes(">转录原文<") || text.includes(">转录信息<");
}

/** Find the first note (current item or child) that contains transcript markers. */
function findTranscriptNote(item: Zotero.Item): Zotero.Item | null {
  if (item.isNote()) {
    try { if (hasTranscriptMarker(item.getNote())) return item; } catch { /* */ }
  }
  const childNotes: number[] = item.isRegularItem() ? ((item as any).getNotes?.() || []) : [];
  for (const noteId of childNotes) {
    try {
      const note = Zotero.Items.get(noteId);
      if (!note || !note.isNote()) continue;
      if (hasTranscriptMarker(note.getNote())) return note;
    } catch { /* */ }
  }
  if (childNotes.length > 0) {
    try { return Zotero.Items.get(childNotes[0]); } catch { /* */ }
  }
  return null;
}

/** Resolve the first available audio file path for an item. */
function resolveAudioPathForItem(item: Zotero.Item): string | null {
  // 1. Selected audio URLs
  if (selectedAudioUrls.length > 0 && selectedAudioUrls[0]) {
    const u = selectedAudioUrls[0];
    if (u.startsWith("/") || !u.startsWith("http")) return u; // local path
    // For HTTP URLs, check processor cache
    if (processor?.lastDownloadedPaths?.length) {
      for (const p of processor.lastDownloadedPaths) {
        if (!p.startsWith("http")) return p;
      }
    }
  }
  // 2. Processor cached paths
  if (processor?.lastDownloadedPaths?.length) {
    for (const p of processor.lastDownloadedPaths) {
      if (!p.startsWith("http")) return p;
    }
  }
  // 3. Selected URLs — return first (cloud ASR can use URLs)
  if (selectedAudioUrls.length > 0) return selectedAudioUrls[0];
  return null;
}

// =============================================================================
// Voiceprint Sampling — identify speakers from transcript, add to voiceprint library
// =============================================================================

interface SpeakerSegmentData {
  startSec: number;
  endSec: number;
  startTime: string;
  endTime: string;
  text: string;
}

async function handleVoiceprintSample(doc: Document, item: Zotero.Item, startBtn: HTMLButtonElement, onDone: () => void): Promise<void> {
  const targetNote = findTranscriptNote(item);
  if (!targetNote) { showAlert("找不到包含转录原文的笔记"); return; }

  let docContent = targetNote.getNote();
  // parseTranscriptFromContent handles HTML and Markdown directly
  const { segments, found } = parseTranscriptFromContent(docContent);
  if (!found) { showAlert("未在文档中找到转录原文"); return; }

  // Group segments by speaker
  const speakerSegments = new Map<string, SpeakerSegmentData[]>();
  for (const seg of segments) {
    const spk = seg.speaker || "未知说话人";
    if (!speakerSegments.has(spk)) speakerSegments.set(spk, []);
    speakerSegments.get(spk)!.push({
      startSec: parseTimeToSeconds(seg.startTime),
      endSec: parseTimeToSeconds(seg.endTime || seg.startTime),
      startTime: seg.startTime,
      endTime: seg.endTime || seg.startTime,
      text: seg.text,
    });
  }

  if (speakerSegments.size === 0) { showAlert("未在文档中找到转录段落。请先完成语音转写后再使用此功能。"); return; }

  // Find audio path
  const audioPath = resolveAudioPathForItem(item);
  if (!audioPath) { showAlert("无法确定音频文件路径。请先通过「开始转写总结」下载音频。"); onDone(); return; }

  // For each speaker, pick up to 3 diverse candidates (reference: pickDiverseSegments)
  const speakerCandidates = new Map<string, Array<{ idx: number; seg: SpeakerSegmentData }>>();
  const CANDIDATE_COUNT = 3;
  for (const [spk, segs] of speakerSegments) {
    // Sort by start time
    const sorted = segs.sort((a, b) => a.startSec - b.startSec);
    const candidates: Array<{ idx: number; seg: SpeakerSegmentData }> = [];

    // Divide timeline into CANDIDATE_COUNT zones, pick longest in each
    const totalSpan = sorted[sorted.length - 1].endSec - sorted[0].startSec || 1;
    const zoneWidth = totalSpan / CANDIDATE_COUNT;
    const used = new Set<number>();

    for (let z = 0; z < CANDIDATE_COUNT; z++) {
      const zoneStart = sorted[0].startSec + z * zoneWidth;
      const zoneEnd = sorted[0].startSec + (z + 1) * zoneWidth;

      // Find longest unused segment whose midpoint falls in this zone
      let bestIdx = -1;
      let bestLen = -1;
      for (let i = 0; i < sorted.length; i++) {
        if (used.has(i)) continue;
        const mid = (sorted[i].startSec + sorted[i].endSec) / 2;
        if (mid >= zoneStart && mid < zoneEnd && (sorted[i].endSec - sorted[i].startSec) > bestLen) {
          bestIdx = i;
          bestLen = sorted[i].endSec - sorted[i].startSec;
        }
      }

      // Fallback: pick longest unused overall
      if (bestIdx === -1) {
        for (let i = 0; i < sorted.length; i++) {
          if (used.has(i)) continue;
          const dur = sorted[i].endSec - sorted[i].startSec;
          if (dur > bestLen) { bestIdx = i; bestLen = dur; }
        }
      }

      if (bestIdx !== -1) {
        used.add(bestIdx);
        candidates.push({ idx: z, seg: sorted[bestIdx] });
      }
    }
    speakerCandidates.set(spk, candidates);
  }

  showVoiceprintSampleModal(doc, item, speakerCandidates, audioPath, startBtn, onDone);
}

function showVoiceprintSampleModal(
  doc: Document,
  item: Zotero.Item,
  speakerCandidates: Map<string, Array<{ idx: number; seg: SpeakerSegmentData }>>,
  audioPath: string,
  startBtn: HTMLButtonElement,
  onDone: () => void,
): void {
  doc.getElementById("sncg-vp-sample-overlay")?.remove();

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-vp-sample-overlay";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10000;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) { backdrop.remove(); onDone(); } });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:0;width:560px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  // Title bar
  const titleBar = doc.createElement("div");
  titleBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd;flex-shrink:0;";
  const title = doc.createElement("h2");
  title.style.cssText = "margin:0;font-size:15px;font-weight:600;";
  title.textContent = `声纹采样 — ${speakerCandidates.size} 位说话人`;
  titleBar.appendChild(title);
  const closeBtn = doc.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText = "background:none;border:none;font-size:18px;cursor:pointer;color:#666;padding:0 4px;";
  closeBtn.addEventListener("click", () => { backdrop.remove(); onDone(); });
  titleBar.appendChild(closeBtn);
  modal.appendChild(titleBar);

  // Content
  const content = doc.createElement("div");
  content.style.cssText = "flex:1;overflow-y:auto;padding:12px 16px;";

  const desc = doc.createElement("p");
  desc.style.cssText = "font-size:11px;color:#999;margin:0 0 10px 0;";
  desc.textContent = "选择说话人加入声纹库。每人为 3 个候选采样片段（时间上均匀分布），可切换候选、编辑名字。运行 ffmpeg 命令截取后添加到声纹库。";
  content.appendChild(desc);

  // Resample button
  const resampleRow = doc.createElement("div");
  resampleRow.style.cssText = "display:flex;justify-content:flex-end;margin-bottom:8px;";
  const resampleBtn = doc.createElement("button");
  resampleBtn.textContent = "🔁 重新采样";
  resampleBtn.style.cssText = "padding:4px 12px;font-size:11px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;";
  resampleBtn.addEventListener("click", () => {
    backdrop.remove();
    handleVoiceprintSample(doc, item, startBtn, onDone);
  });
  resampleRow.appendChild(resampleBtn);
  content.appendChild(resampleRow);

  const existingLib = getVoiceprintLibrary();

  // Kept state — tracks which speaker is already added (removed from list)
  const keptState = new Map<string, boolean>();

  function renderSpeakerCards(): void {
    content.querySelectorAll(".sncg-vp-card").forEach((c) => c.remove());

    const speakers = Array.from(speakerCandidates.entries())
      .filter(([spk]) => !keptState.get(spk))
      .sort((a, b) => b[1].length - a[1].length);

    if (speakers.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "sncg-vp-card";
      empty.style.cssText = "color:#999;font-size:12px;text-align:center;padding:20px;";
      empty.textContent = "所有说话人已添加到声纹库 ✓";
      content.appendChild(empty);
      return;
    }

    for (const [spk, candidates] of speakers) {
      if (candidates.length === 0) continue;

      // Per-speaker state: which candidate is active, display name
      const spkId = `vp-spk-${spk.replace(/\s+/g, "_")}`;
      const card = doc.createElement("div");
      card.className = "sncg-vp-card";
      card.style.cssText = "border:1px solid #ddd;border-radius:6px;padding:10px;margin-bottom:8px;";

      const alreadyReg = existingLib.some((v) => v.name === spk);

      // Header row
      const header = doc.createElement("div");
      header.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;";

      const info = doc.createElement("div");
      info.style.cssText = "display:flex;align-items:center;gap:6px;";

      const spkNameEl = doc.createElement("span");
      spkNameEl.id = `${spkId}-name`;
      spkNameEl.style.cssText = "font-weight:600;font-size:13px;cursor:pointer;";
      spkNameEl.textContent = spk;
      spkNameEl.title = "双击编辑名字";
      spkNameEl.addEventListener("dblclick", () => {
        const input = doc.createElement("input");
        input.value = spkNameEl.textContent || spk;
        input.style.cssText = "font-weight:600;font-size:13px;width:120px;padding:2px 4px;border:1px solid #268BD2;border-radius:3px;";
        spkNameEl.replaceWith(input);
        input.focus();
        input.select();
        const commit = () => {
          const newName = input.value.trim() || spk;
          // Update candidates map key
          if (newName !== spk && speakerCandidates.has(spk)) {
            speakerCandidates.set(newName, speakerCandidates.get(spk)!);
            speakerCandidates.delete(spk);
          }
          input.replaceWith(spkNameEl);
          spkNameEl.textContent = newName;
          renderSpeakerCards();
        };
        input.addEventListener("blur", commit);
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); });
      });
      info.appendChild(spkNameEl);

      const segCount = doc.createElement("span");
      segCount.style.cssText = "font-size:11px;color:#999;";
      segCount.textContent = `${candidates.length} 个候选`;
      info.appendChild(segCount);
      header.appendChild(info);

      if (alreadyReg) {
        const badge = doc.createElement("span");
        badge.style.cssText = "font-size:11px;color:#4caf50;";
        badge.textContent = "✓ 已在声纹库";
        header.appendChild(badge);
      }
      card.appendChild(header);

      // Candidate switcher area
      const candArea = doc.createElement("div");
      candArea.style.cssText = "border:1px solid #eee;border-radius:4px;padding:8px;margin-bottom:6px;";
      const candAreaId = `${spkId}-cand`;
      candArea.id = candAreaId;

      let activeIdx = 0;

      function renderCandidate(): void {
        candArea.innerHTML = "";
        const c = candidates[activeIdx];
        if (!c) return;

        // Candidate indicator
        const candLabel = doc.createElement("div");
        candLabel.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;";
        const candNum = doc.createElement("span");
        candNum.style.cssText = "font-size:10px;color:#999;";
        candNum.textContent = `候选 ${activeIdx + 1}/${candidates.length}`;
        candLabel.appendChild(candNum);

        const switchRow = doc.createElement("div");
        switchRow.style.cssText = "display:flex;gap:4px;";
        const prevBtn = doc.createElement("button");
        prevBtn.textContent = "◀";
        prevBtn.style.cssText = "padding:1px 6px;font-size:10px;border:1px solid #ccc;border-radius:3px;background:#fff;cursor:pointer;";
        prevBtn.disabled = activeIdx === 0;
        prevBtn.addEventListener("click", () => { activeIdx = Math.max(0, activeIdx - 1); renderCandidate(); });
        switchRow.appendChild(prevBtn);

        const nextBtn = doc.createElement("button");
        nextBtn.textContent = "▶";
        nextBtn.style.cssText = "padding:1px 6px;font-size:10px;border:1px solid #ccc;border-radius:3px;background:#fff;cursor:pointer;";
        nextBtn.disabled = activeIdx >= candidates.length - 1;
        nextBtn.addEventListener("click", () => { activeIdx = Math.min(candidates.length - 1, activeIdx + 1); renderCandidate(); });
        switchRow.appendChild(nextBtn);
        candLabel.appendChild(switchRow);
        candArea.appendChild(candLabel);

        // Time info
        const timeInfo = doc.createElement("div");
        timeInfo.style.cssText = "font-size:10px;color:#666;margin-bottom:4px;";
        timeInfo.textContent = `${c.seg.startTime} → ${c.seg.endTime} (${Math.round(c.seg.endSec - c.seg.startSec)}s)`;
        candArea.appendChild(timeInfo);

        // Sample text
        const textDiv = doc.createElement("div");
        textDiv.style.cssText = "font-size:11px;color:#333;background:#f5f5f5;padding:6px 8px;border-radius:4px;max-height:36px;overflow:hidden;";
        textDiv.textContent = c.seg.text.length > 100 ? c.seg.text.substring(0, 100) + "..." : c.seg.text;
        candArea.appendChild(textDiv);
      }
      renderCandidate();
      card.appendChild(candArea);

      // ffmpeg command (uses current candidate)
      function getActiveCmd(): string {
        const c = candidates[activeIdx];
        const tSec = c.seg.startSec;
        const durSec = Math.min(10, Math.max(3, c.seg.endSec - c.seg.startSec));
        return `ffmpeg -y -i "${audioPath}" -ss ${tSec} -t ${durSec} -ar 16000 -ac 1 -sample_fmt s16 "/tmp/vp_${spkNameEl.textContent.replace(/\s+/g, "_")}.wav"`;
      }

      const cmdDiv = doc.createElement("div");
      cmdDiv.style.cssText = "font-size:10px;font-family:monospace;background:#1e1e1e;color:#d4d4d4;padding:6px 8px;border-radius:4px;word-break:break-all;margin-bottom:6px;user-select:all;";
      cmdDiv.textContent = getActiveCmd();
      // Update cmd when candidate changes
      const origRender = renderCandidate.bind(null);
      const wrappedRender = () => { origRender(); cmdDiv.textContent = getActiveCmd(); };
      // Patch renderCandidate closure — re-bind the copy/add button commands too
      candArea.addEventListener("click", function re() {
        setTimeout(() => { cmdDiv.textContent = getActiveCmd(); }, 0);
      });
      card.appendChild(cmdDiv);

      // Action buttons
      const actions = doc.createElement("div");
      actions.style.cssText = "display:flex;gap:6px;";

      const copyBtn = doc.createElement("button");
      copyBtn.textContent = "复制命令";
      copyBtn.style.cssText = "padding:4px 10px;font-size:11px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;";
      copyBtn.addEventListener("click", () => {
        navigator.clipboard.writeText(cmdDiv.textContent || getActiveCmd()).then(() => {
          copyBtn.textContent = "✓ 已复制";
          setTimeout(() => { copyBtn.textContent = "复制命令"; }, 1500);
        }).catch(() => showAlert("复制失败，请手动复制"));
      });
      actions.appendChild(copyBtn);

      if (!alreadyReg) {
        const addBtn = doc.createElement("button");
        addBtn.textContent = "加入声纹库";
        addBtn.style.cssText = "padding:4px 10px;font-size:11px;border:none;border-radius:4px;background:#268BD2;color:#fff;cursor:pointer;";
        addBtn.addEventListener("click", () => {
          const c = candidates[activeIdx];
          const samplePath = `/tmp/vp_${spkNameEl.textContent.replace(/\s+/g, "_")}.wav`;
          const lib = getVoiceprintLibrary();
          setVoiceprintLibrary([...lib, {
            id: crypto.randomUUID(),
            name: spkNameEl.textContent,
            audioSamplePath: samplePath,
            description: `从 "${item.getField("title") || "未知"}" 采样 (${c.seg.startTime}-${c.seg.endTime})`,
          }]);
          keptState.set(spk, true);
          renderSpeakerCards();
          showAlert(`已添加 "${spkNameEl.textContent}" 到声纹库。样本路径: ${samplePath}`);
        });
        actions.appendChild(addBtn);
      }

      const delBtn = doc.createElement("button");
      delBtn.textContent = "跳过";
      delBtn.style.cssText = "padding:4px 10px;font-size:11px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;color:#c00;";
      delBtn.addEventListener("click", () => {
        keptState.set(spk, true);
        renderSpeakerCards();
      });
      actions.appendChild(delBtn);

      card.appendChild(actions);
      content.appendChild(card);
    }
  }

  renderSpeakerCards();

  modal.appendChild(content);

  // Footer
  const footer = doc.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-top:1px solid #ddd;flex-shrink:0;";
  const hint = doc.createElement("span");
  hint.style.cssText = "font-size:11px;color:#999;";
  hint.textContent = "也可在 声纹识别 设置中手动添加";
  footer.appendChild(hint);
  const configBtn = doc.createElement("button");
  configBtn.textContent = "打开声纹设置";
  configBtn.style.cssText = "padding:6px 12px;font-size:12px;border:none;border-radius:4px;background:#268BD2;color:#fff;cursor:pointer;";
  configBtn.addEventListener("click", () => {
    backdrop.remove();
    openPrefs(doc, "voiceprint");
  });
  footer.appendChild(configBtn);
  modal.appendChild(footer);

  backdrop.appendChild(modal);
  const root = doc.getElementById("sncg-root");
  if (root) root.appendChild(backdrop);
}

function parseTimeToSeconds(t: string): number {
  const parts = (t.length <= 5 ? `00:${t}` : t).split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

// =============================================================================

async function handleStartClick(doc: Document, item: Zotero.Item, startBtn: HTMLButtonElement): Promise<void> {
  const asrConfig = getActiveASRConfig();
  const llmConfig = getActiveLLMConfig();

  // Pre-checks (matching Obsidian pattern)
  if (selectedAudioUrls.length === 0) { showAlert("请选择至少一个音频文件"); return; }
  if (!llmConfig?.apiKey) { showAlert("请配置 LLM API Key"); return; }
  if (!asrConfig) { showAlert("请先在首选项中配置 ASR 模型。"); return; }

  // Lock button
  startBtn.disabled = true;
  startBtn.textContent = "处理中...";

  // Reset progress — all dots/lines/labels dim
  for (let i = 0; i < STAGES.length; i++) {
    const dot = doc.getElementById(`sncg-dot-${i}`);
    if (dot) { dot.className = "sncg-progress-dot"; }
    const line = doc.getElementById(`sncg-line-${i}`);
    if (line) { line.className = "sncg-progress-line"; }
    const label = doc.getElementById(`sncg-label-${i}`);
    if (label) { label.className = "sncg-progress-label"; }
  }

  // Progress callback — updates dots + lines + labels in real time
  const setStage = (stage: number) => {
    for (let i = 0; i < STAGES.length; i++) {
      const dot = doc.getElementById(`sncg-dot-${i}`);
      const line = doc.getElementById(`sncg-line-${i}`);
      const label = doc.getElementById(`sncg-label-${i}`);

      if (i < stage) {
        // Completed: green solid dot, green line, green label
        if (dot) dot.className = "sncg-progress-dot active";
        if (line) line.className = "sncg-progress-line active";
        if (label) label.className = "sncg-progress-label active";
      } else if (i === stage) {
        // Current: red pulsing dot, line stays, label active
        if (dot) dot.className = "sncg-progress-dot current";
        if (line) line.className = "sncg-progress-line";
        if (label) label.className = "sncg-progress-label active";
      } else {
        // Future: dim gray
        if (dot) dot.className = "sncg-progress-dot";
        if (line) line.className = "sncg-progress-line";
        if (label) label.className = "sncg-progress-label";
      }
    }
    const labels: Record<number, string> = { 0: "音频下载...", 1: "语音转写...", 2: "分析总结...", 3: "文档写入..." };
    if (labels[stage]) startBtn.textContent = labels[stage];

    // After download stage, update download paths display in-place
    if (stage >= 1 && processor) {
      const dlEl = doc.getElementById("sncg-download-paths");
      if (dlEl) {
        dlEl.innerHTML = "";
        // Show ALL download paths — including HTTP URLs for cloud ASR
        const allPaths = [...processor.lastDownloadedPaths, ...processor.lastOriginalUrls];
        const seen2 = new Set<string>();
        const localPaths: string[] = [];
        const remoteUrls: string[] = [];
        for (const p of allPaths) {
          if (!p || seen2.has(p)) continue;
          seen2.add(p);
          if (p.startsWith("http://") || p.startsWith("https://")) {
            remoteUrls.push(p);
          } else {
            localPaths.push(p);
          }
        }
        const errors = processor.lastDownloadErrors || [];

        if (localPaths.length > 0 || remoteUrls.length > 0) {
          dlEl.style.display = "block";
          const heading = doc.createElement("div");
          heading.className = "sncg-dl-heading";
          heading.textContent = "音频下载:";
          dlEl.appendChild(heading);

          for (const p of localPaths) {
            const span = doc.createElement("span");
            span.className = "sncg-dl-url";
            span.textContent = p;
            dlEl.appendChild(span);
          }
          for (const u of remoteUrls) {
            const span = doc.createElement("span");
            span.className = "sncg-dl-label";
            span.textContent = `远程引用: ${u}`;
            dlEl.appendChild(span);
          }

          if (errors.length > 0) {
            for (const err of errors) {
              const errDiv = doc.createElement("div");
              errDiv.className = "sncg-dl-error";
              errDiv.textContent = `下载失败: ${err.error}`;
              dlEl.appendChild(errDiv);
            }
          }
        }
      }
    }
  };

  // Build task
  const speakerConfig = getSpeakerDiarizationConfig();
  const task: TranscriptionTask = {
    id: crypto.randomUUID(),
    mp3Urls: [...selectedAudioUrls],
    asrConfig,
    speakerConfig,
    llmConfig,
    template: currentTemplate,
    customIndex: currentCustomIndex,
    customTemplates: getCustomTemplates(),
    hotWords: getHotWords(),
    voiceprintLibrary: getVoiceprintLibrary(),
    createdAt: Date.now(),
  };

  const sourceTitle = String(item.getField("title") || "音频转写总结");

  try {
    // ── Stage 0-3: Core Pipeline (processor handles all 4 stages internally) ──
    processor = new AudioProcessor();
    setStage(0);

    const resultContent = await processor.process(
      task, sourceTitle,
      (stage: number, _label: string) => setStage(stage),
      asrConfig.model || "",
    );

    // ── Split output: summary (after frontmatter) vs transcript (at end) ──
    setStage(3);

    // Split resultContent at the transcript boundary
    // resultContent is now HTML from generateNoteHtml()
    const transcriptStartIdx = findTranscriptStart(resultContent);
    let summaryPart: string;
    let transcriptPart: string;
    if (transcriptStartIdx !== -1) {
      summaryPart = resultContent.substring(0, transcriptStartIdx).trimEnd();
      transcriptPart = resultContent.substring(transcriptStartIdx).trimStart();
    } else {
      summaryPart = resultContent;
      transcriptPart = "";
    }

    // Find the target note to write to
    const isNoteItem = item.isNote();
    const isRegItem = item.isRegularItem();
    const childNotes: number[] = isRegItem ? ((item as any).getNotes?.() || []) : [];
    let targetNote: Zotero.Item | null = null;
    let actionMsg = "";

    if (isNoteItem) {
      targetNote = item;
    } else {
      let audioNote: Zotero.Item | null = null;
      let firstNote: Zotero.Item | null = null;

      for (const noteId of childNotes) {
        try {
          const note = Zotero.Items.get(noteId);
          if (!note || !note.isNote()) continue;
          if (!firstNote) firstNote = note;
          const noteText = note.getNote();
          const hasAudioUrl = /audio_url\s*:/i.test(noteText)
            || /https?:\/\/[^\s<>"{}|\\^`\[\]]+\.(?:mp3|wav|m4a|flac|ogg|wma|aac|webm)/i.test(noteText);
          if (hasAudioUrl) { audioNote = note; break; }
        } catch { /* skip */ }
      }

      targetNote = audioNote || firstNote;
    }

    if (targetNote) {
      // ── Write pattern (HTML-native):
      //   1. Read existing note as HTML
      //   2. Strip old plugin output (summary + transcript)
      //   3. Insert new summary after first heading
      //   4. Append transcript at end
      //   5. setNote(TinyMCE HTML) — Zotero renders it natively
      let docHtml = targetNote.getNote();
      docHtml = stripOldOutput(docHtml);
      docHtml = insertAfterFirstHeading(docHtml, summaryPart);
      if (transcriptPart) {
        docHtml = docHtml.trimEnd() + "\n" + transcriptPart;
      }

      targetNote.setNote(docHtml);
      await targetNote.save();
      actionMsg = "转写总结完成！内容已写入当前笔记。";
    } else {
      const noteTitle = `${sourceTitle} - 转录总结`;
      await createNoteForItem(item, resultContent, noteTitle);
      actionMsg = "转写总结完成！已创建笔记子条目。";
    }

    // ── All done: light up all dots + lines + labels ──
    for (let i = 0; i < STAGES.length; i++) {
      const dot = doc.getElementById(`sncg-dot-${i}`);
      const line = doc.getElementById(`sncg-line-${i}`);
      const label = doc.getElementById(`sncg-label-${i}`);
      if (dot) dot.className = "sncg-progress-dot active";
      if (line) line.className = "sncg-progress-line active";
      if (label) label.className = "sncg-progress-label active";
    }

    // Update document state — unlock secondary buttons
    hasTranscript = true;
    hasSummary = true;
    hasAudioFiles = selectedAudioUrls.length > 0;
    transcriptionDone = true;

    startBtn.textContent = "✓ 完成";
    setTimeout(() => {
      showAlert(actionMsg);
      // Rebuild to update secondary button states
      const r = doc.getElementById("sncg-root");
      if (r) buildPanelUI(doc, r.parentElement!, item);
    }, 400);

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showAlert(`处理失败: ${msg}`);
    startBtn.textContent = "▶ 开始转写总结";
  } finally {
    startBtn.disabled = false;
  }
}

// ── In-panel Settings Modals ──────────────────────────

// ═══════════════════════════════════════════════════════════════
// ASR Presets data
// ═══════════════════════════════════════════════════════════════

interface ASRPresetDef {
  preset: string; name: string; protocol: string;
  defaultApiUrl: string; defaultModel: string;
  apiKeyLabel: string; extraFields?: { key: string; label: string; type: string }[];
}

const ASR_PRESET_DEFS: ASRPresetDef[] = [
  { preset:"openai", name:"OpenAI Whisper", protocol:"openai-whisper",
    defaultApiUrl:"https://api.openai.com/v1/audio/transcriptions", defaultModel:"whisper-1",
    apiKeyLabel:"API Key" },
  { preset:"volcengine", name:"火山引擎 BigModel", protocol:"volcengine",
    defaultApiUrl:"https://openspeech.bytedance.com/api/v3/auc/bigmodel", defaultModel:"bigmodel",
    apiKeyLabel:"Access Token",
    extraFields:[{key:"resourceId",label:"资源实例 ID",type:"text"}] },
  { preset:"aliyun", name:"阿里云 Fun-ASR", protocol:"aliyun-dashscope",
    defaultApiUrl:"https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription", defaultModel:"fun-asr-flash-v2",
    apiKeyLabel:"API Key" },
  { preset:"xunfei", name:"讯飞 ASR", protocol:"xunfei",
    defaultApiUrl:"https://office-api-ist-dx.iflyaisol.com", defaultModel:"ifasr_llm",
    apiKeyLabel:"APIKey (accessKeyId)",
    extraFields:[{key:"appId",label:"APPID",type:"text"},{key:"secretKey",label:"APISecret",type:"password"}] },
  { preset:"tencent", name:"腾讯云 ASR", protocol:"tencent",
    defaultApiUrl:"https://asr.tencentcloudapi.com", defaultModel:"16k_zh",
    apiKeyLabel:"SecretId",
    extraFields:[{key:"secretKey",label:"SecretKey",type:"password"}] },
  { preset:"baidu", name:"百度云 ASR", protocol:"baidu",
    defaultApiUrl:"https://aip.baidubce.com/rpc/2.0/aasr/v1", defaultModel:"80001",
    apiKeyLabel:"API Key",
    extraFields:[{key:"appId",label:"AppID",type:"text"},{key:"secretKey",label:"Secret Key",type:"password"}] },
  { preset:"huawei", name:"华为云 SIS", protocol:"huawei",
    defaultApiUrl:"https://sis-ext.cn-north-4.myhuaweicloud.com", defaultModel:"chinese_16k_media",
    apiKeyLabel:"Access Key (AK)",
    extraFields:[{key:"secretKey",label:"Secret Key (SK)",type:"password"}] },
  { preset:"local-openai", name:"本地OpenAI兼容", protocol:"local-openai",
    defaultApiUrl:"http://localhost:8000", defaultModel:"sensevoice",
    apiKeyLabel:"API Key (可选)" },
];

const PROTOCOL_LABELS: Record<string,string> = {
  "openai-whisper":"OpenAI Whisper 兼容",
  "volcengine":"火山引擎 (提交/轮询)",
  "aliyun-dashscope":"阿里云 DashScope",
  "xunfei":"讯飞语音听写",
  "tencent":"腾讯云 ASR",
  "baidu":"百度语音识别",
  "huawei":"华为云 SIS",
  "local-openai":"OpenAI 兼容 (通用/本地)",
};

// ═══════════════════════════════════════════════════════════════
// ASR Settings — Model list
// ═══════════════════════════════════════════════════════════════

function buildASRSettings(doc: Document, container: HTMLElement): void {
  Zotero.logError("SNCG buildASRSettings: start");
  try {
    renderASRList(doc, container);
    Zotero.logError("SNCG buildASRSettings: done");
  } catch(e) {
    Zotero.logError(`SNCG buildASRSettings error: ${e}`);
  }
}

function renderASRList(doc: Document, container: HTMLElement): void {
  container.textContent = "";
  const models = getASRModels();
  const activeId = getActiveASRModelId();

  const list = doc.createElement("div");
  list.style.cssText = "margin-bottom:12px;";

  if (models.length === 0) {
    list.innerHTML = '<p style="color:#999;font-size:12px;text-align:center;padding:16px;">暂无 ASR 模型</p>';
  } else {
    models.forEach(m => {
      const row = doc.createElement("div");
      row.style.cssText = "display:flex;align-items:center;padding:8px 0;border-bottom:1px solid #eee;gap:8px;";

      // Radio button
      const radio = doc.createElement("input");
      radio.type = "radio";
      radio.name = "asr-active";
      radio.checked = m.id === activeId;
      radio.style.cssText = "flex-shrink:0;cursor:pointer;";
      radio.addEventListener("change", () => {
        setActiveASRModelId(m.id);
        renderASRList(doc, container);
      });
      row.appendChild(radio);

      // Info
      const info = doc.createElement("div");
      info.style.cssText = "flex:1;min-width:0;";
      const presetDef = ASR_PRESET_DEFS.find(p => p.preset === m.preset);
      const displayName = m.displayName || presetDef?.name || m.id;
      const protocolLabel = PROTOCOL_LABELS[m.protocol] || m.protocol;
      info.innerHTML = `<div style="font-size:13px;font-weight:500;">${eh(displayName)}</div><div style="font-size:11px;color:#999;">${eh(protocolLabel)}</div>`;
      row.appendChild(info);

      // Gear (edit)
      const gearBtn = doc.createElement("button");
      gearBtn.textContent = "⚙";
      gearBtn.title = "编辑";
      gearBtn.style.cssText = "background:none;border:none;cursor:pointer;font-size:16px;padding:4px;flex-shrink:0;";
      gearBtn.addEventListener("click", () => {
        showASREditorModal(doc, doc.body, m, () => renderASRList(doc, container));
      });
      row.appendChild(gearBtn);

      // Trash
      const trashBtn = doc.createElement("button");
      trashBtn.textContent = "🗑";
      trashBtn.title = "删除";
      trashBtn.style.cssText = "background:none;border:none;cursor:pointer;font-size:14px;padding:4px;flex-shrink:0;";
      trashBtn.addEventListener("click", () => {
        const updated = models.filter(x => x.id !== m.id);
        setASRModels(updated);
        if (activeId === m.id && updated.length > 0) setActiveASRModelId(updated[0].id);
        renderASRList(doc, container);
      });
      row.appendChild(trashBtn);

      list.appendChild(row);
    });
  }
  container.appendChild(list);

  // Add button
  const addBtn = doc.createElement("button");
  addBtn.textContent = "+ 新增模型";
  addBtn.style.cssText = "width:100%;padding:8px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:500;";
  addBtn.addEventListener("click", () => {
    showASREditorModal(doc, doc.body, null, () => renderASRList(doc, container));
  });
  container.appendChild(addBtn);
}

// ═══════════════════════════════════════════════════════════════
// ASR Add/Edit Modal
// ═══════════════════════════════════════════════════════════════

function showASREditorModal(doc: Document, _rootEl: HTMLElement, entry: import("../types").ASRModelEntry | null, onSave: () => void): void {
  // Remove existing editor overlay
  try { doc.getElementById("sncg-asr-editor")?.remove(); } catch { /* */ }

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-asr-editor";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10001;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:0;width:500px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  // Header
  const header = doc.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd;flex-shrink:0;";
  const title = doc.createElement("h3");
  title.textContent = entry ? "编辑 ASR 模型" : "新增 ASR 模型";
  title.style.cssText = "margin:0;font-size:15px;";
  header.appendChild(title);
  const backBtn = doc.createElement("button");
  backBtn.textContent = "← 返回";
  backBtn.style.cssText = "background:none;border:1px solid #ccc;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px;";
  backBtn.addEventListener("click", () => backdrop.remove());
  header.appendChild(backBtn);
  modal.appendChild(header);

  const body = doc.createElement("div");
  body.style.cssText = "flex:1;overflow-y:auto;padding:12px 16px;";
  modal.appendChild(body);

  // Mode tabs
  const tabRow = doc.createElement("div");
  tabRow.style.cssText = "display:flex;gap:0;margin-bottom:16px;border-bottom:2px solid #eee;";

  let currentMode: "preset" | "custom" = entry?.preset === "custom" ? "custom" : "preset";

  const presetTab = doc.createElement("button");
  presetTab.textContent = "模型服务商";
  presetTab.style.cssText = `padding:8px 16px;border:none;background:${currentMode==="preset"?"#268BD2":"transparent"};color:${currentMode==="preset"?"white":"#333"};cursor:pointer;font-size:13px;border-radius:4px 4px 0 0;`;
  tabRow.appendChild(presetTab);

  const customTab = doc.createElement("button");
  customTab.textContent = "自定义模型";
  customTab.style.cssText = `padding:8px 16px;border:none;background:${currentMode==="custom"?"#268BD2":"transparent"};color:${currentMode==="custom"?"white":"#333"};cursor:pointer;font-size:13px;border-radius:4px 4px 0 0;`;
  tabRow.appendChild(customTab);

  const formArea = doc.createElement("div");
  formArea.style.cssText = "overflow-y:auto;";

  // ═══ Build preset form ═══
  function buildPresetForm(): void {
    formArea.textContent = "";
    const preset = entry?.preset !== "custom" ? entry?.preset : "openai";
    const selectedDef = ASR_PRESET_DEFS.find(d => d.preset === preset) || ASR_PRESET_DEFS[0];

    // Provider selector
    const provRow = mkFieldRow("服务商", doc);
    const provSelect = doc.createElement("select");
    provSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;";
    ASR_PRESET_DEFS.forEach(d => {
      const o = doc.createElement("option");
      o.value = d.preset; o.textContent = d.name;
      if (d.preset === preset) o.selected = true;
      provSelect.appendChild(o);
    });
    provRow.appendChild(provSelect);
    formArea.appendChild(provRow);

    const dynamicArea = doc.createElement("div");
    formArea.appendChild(dynamicArea);

    function renderDynamicFields(def: ASRPresetDef): void {
      dynamicArea.textContent = "";

      // Protocol + guide button
      const protoRow = mkFieldRow("通信协议", doc);
      const protoDisplay = doc.createElement("div");
      protoDisplay.style.cssText = "display:flex;gap:8px;align-items:center;";
      const protoSpan = doc.createElement("span");
      protoSpan.textContent = def.protocol;
      protoSpan.style.cssText = "font-size:12px;color:#666;flex:1;";
      protoDisplay.appendChild(protoSpan);
      const guideBtn = doc.createElement("button");
      guideBtn.textContent = "📋 接口标准";
      guideBtn.style.cssText = "font-size:11px;padding:2px 8px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;";
      guideBtn.addEventListener("click", () => showASRGuideModal(doc, def.protocol));
      protoDisplay.appendChild(guideBtn);
      protoRow.appendChild(protoDisplay);
      dynamicArea.appendChild(protoRow);

      // API Key
      const keyRow = mkFieldRow(def.apiKeyLabel, doc);
      const keyInput = doc.createElement("input");
      keyInput.type = "password"; keyInput.id = "asr-apikey";
      keyInput.value = entry?.apiKey || "";
      keyInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      keyInput.placeholder = def.apiKeyLabel;
      keyRow.appendChild(keyInput);
      dynamicArea.appendChild(keyRow);

      // Extra fields (volcengine/xunfei/tencent/baidu/huawei)
      if (def.extraFields) {
        def.extraFields.forEach(ef => {
          const efRow = mkFieldRow(ef.label, doc);
          const efInput = doc.createElement("input");
          efInput.type = ef.type;
          efInput.id = `asr-extra-${ef.key}`;
          efInput.value = (entry as any)?.[ef.key] || "";
          efInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
          efInput.placeholder = ef.label;
          efRow.appendChild(efInput);
          dynamicArea.appendChild(efRow);
        });
      }

      // API URL
      const urlRow = mkFieldRow("API URL", doc);
      const urlInput = doc.createElement("input");
      urlInput.type = "text"; urlInput.id = "asr-apiurl";
      urlInput.value = entry?.apiUrl || def.defaultApiUrl;
      urlInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      urlRow.appendChild(urlInput);
      dynamicArea.appendChild(urlRow);

      // Language
      const langRow = mkFieldRow("转写语言", doc);
      const langSelect = doc.createElement("select");
      langSelect.id = "asr-language";
      langSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;";
      ["zh-CN","en-US","ja-JP","ko-KR","yue","fr-FR","de-DE","es-ES","auto"].forEach(l => {
        const o = doc.createElement("option");
        const langNames: Record<string,string> = { "zh-CN":"中文","en-US":"英文","ja-JP":"日语","ko-KR":"韩语","yue":"粤语","fr-FR":"法语","de-DE":"德语","es-ES":"西班牙语","auto":"自动检测" };
        o.value = l; o.textContent = `${langNames[l]||l} (${l})`;
        if ((entry?.language || "zh-CN") === l) o.selected = true;
        langSelect.appendChild(o);
      });
      langRow.appendChild(langSelect);
      dynamicArea.appendChild(langRow);

      // Advanced config (collapsible)
      const advToggle = doc.createElement("div");
      advToggle.textContent = "▸ 高级配置";
      advToggle.style.cssText = "font-size:12px;color:#268BD2;cursor:pointer;margin-top:8px;";
      const advArea = doc.createElement("div");
      advArea.style.cssText = "display:none;margin-top:8px;padding:8px;background:#f8f8f8;border-radius:4px;";

      const dispRow = mkFieldRow("展示名称（可选）", doc);
      const dispInput = doc.createElement("input");
      dispInput.type = "text"; dispInput.id = "asr-displayname";
      dispInput.value = entry?.displayName || "";
      dispInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      dispInput.placeholder = "如：我的 ASR 服务";
      dispRow.appendChild(dispInput);
      advArea.appendChild(dispRow);

      const sdRow = doc.createElement("label");
      sdRow.style.cssText = "display:flex;align-items:center;gap:4px;font-size:12px;";
      const sdCb = doc.createElement("input");
      sdCb.type = "checkbox"; sdCb.id = "asr-speaker";
      sdCb.checked = entry?.enableSpeakerDiarization ?? false;
      sdRow.appendChild(sdCb);
      sdRow.appendChild(doc.createTextNode(" 启用说话人分离"));
      advArea.appendChild(sdRow);

      advToggle.addEventListener("click", () => {
        const hidden = advArea.style.display === "none";
        advArea.style.display = hidden ? "" : "none";
        advToggle.textContent = hidden ? "▾ 高级配置" : "▸ 高级配置";
      });
      dynamicArea.appendChild(advToggle);
      dynamicArea.appendChild(advArea);
    }

    renderDynamicFields(selectedDef);
    provSelect.addEventListener("change", () => {
      const def = ASR_PRESET_DEFS.find(d => d.preset === provSelect.value);
      if (def) renderDynamicFields(def);
    });
  }

  // ═══ Build custom form ═══
  function buildCustomForm(): void {
    formArea.textContent = "";

    // Protocol
    const protoRow = mkFieldRow("通信协议", doc);
    const protoSelect = doc.createElement("select");
    protoSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;";
    const customProtoOpt = doc.createElement("option");
    customProtoOpt.value = "local-openai"; customProtoOpt.textContent = "OpenAI 兼容 (通用/本地)";
    customProtoOpt.selected = true;
    protoSelect.appendChild(customProtoOpt);
    protoRow.appendChild(protoSelect);
    formArea.appendChild(protoRow);

    // Display name
    const dispRow = mkFieldRow("展示名称", doc);
    const dispInput = doc.createElement("input");
    dispInput.type = "text"; dispInput.id = "asr-custom-name";
    dispInput.value = entry?.displayName || "";
    dispInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    dispInput.placeholder = "如：我的 ASR 服务";
    dispRow.appendChild(dispInput);
    formArea.appendChild(dispRow);

    // Endpoint
    const epRow = mkFieldRow("服务地址", doc);
    const epInput = doc.createElement("input");
    epInput.type = "text"; epInput.id = "asr-custom-url";
    epInput.value = entry?.apiUrl || "http://localhost:8000";
    epInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    epInput.placeholder = "如：http://localhost:8000";
    epRow.appendChild(epInput);
    formArea.appendChild(epRow);

    // Model
    const modelRow = mkFieldRow("模型名称", doc);
    const modelInput = doc.createElement("input");
    modelInput.type = "text"; modelInput.id = "asr-custom-model";
    modelInput.value = entry?.model || "sensevoice";
    modelInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    modelInput.placeholder = "如：sensevoice、whisper-1、base";
    modelRow.appendChild(modelInput);
    formArea.appendChild(modelRow);

    // Language
    const langRow = mkFieldRow("转写语言", doc);
    const langSelect = doc.createElement("select");
    langSelect.id = "asr-custom-lang";
    langSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;";
    ["zh-CN","en-US","ja-JP","ko-KR","yue","fr-FR","de-DE","es-ES","auto"].forEach(l => {
      const o = doc.createElement("option");
      const langNames: Record<string,string> = { "zh-CN":"中文","en-US":"英文","ja-JP":"日语","ko-KR":"韩语","yue":"粤语","fr-FR":"法语","de-DE":"德语","es-ES":"西班牙语","auto":"自动检测" };
      o.value = l; o.textContent = `${langNames[l]||l} (${l})`;
      if ((entry?.language || "zh-CN") === l) o.selected = true;
      langSelect.appendChild(o);
    });
    langRow.appendChild(langSelect);
    formArea.appendChild(langRow);

    // Advanced
    const advToggle = doc.createElement("div");
    advToggle.textContent = "▸ 高级配置";
    advToggle.style.cssText = "font-size:12px;color:#268BD2;cursor:pointer;margin-top:8px;";
    const advArea = doc.createElement("div");
    advArea.style.cssText = "display:none;margin-top:8px;padding:8px;background:#f8f8f8;border-radius:4px;";
    const sdRow = doc.createElement("label");
    sdRow.style.cssText = "display:flex;align-items:center;gap:4px;font-size:12px;";
    const sdCb = doc.createElement("input");
    sdCb.type = "checkbox"; sdCb.id = "asr-custom-speaker";
    sdCb.checked = entry?.enableSpeakerDiarization ?? false;
    sdRow.appendChild(sdCb);
    sdRow.appendChild(document.createTextNode(" 启用说话人分离"));
    advArea.appendChild(sdRow);
    advToggle.addEventListener("click", () => {
      const hidden = advArea.style.display === "none";
      advArea.style.display = hidden ? "" : "none";
      advToggle.textContent = hidden ? "▾ 高级配置" : "▸ 高级配置";
    });
    formArea.appendChild(advToggle);
    formArea.appendChild(advArea);
  }

  // Mode switch handlers
  presetTab.addEventListener("click", () => {
    currentMode = "preset";
    presetTab.style.background = "#268BD2"; presetTab.style.color = "white";
    customTab.style.background = "transparent"; customTab.style.color = "#333";
    buildPresetForm();
  });

  customTab.addEventListener("click", () => {
    currentMode = "custom";
    customTab.style.background = "#268BD2"; customTab.style.color = "white";
    presetTab.style.background = "transparent"; presetTab.style.color = "#333";
    buildCustomForm();
  });

  if (currentMode === "preset") buildPresetForm();
  else buildCustomForm();

  body.appendChild(tabRow);
  body.appendChild(formArea);

  // Save button
  const saveBtn = doc.createElement("button");
  saveBtn.textContent = "保存";
  saveBtn.style.cssText = "padding:10px 16px;background:#268BD2;color:white;border:none;cursor:pointer;font-size:14px;font-weight:500;flex-shrink:0;";
  modal.appendChild(saveBtn);
  saveBtn.addEventListener("click", () => {
    const models = getASRModels();
    let newEntry: import("../types").ASRModelEntry;

    if (currentMode === "preset") {
      const provSelect = body.querySelector("select") as HTMLSelectElement;
      const def = ASR_PRESET_DEFS.find(d => d.preset === provSelect?.value) || ASR_PRESET_DEFS[0];
      newEntry = {
        id: entry?.id || `asr_${Date.now()}`,
        preset: def.preset as any,
        protocol: def.protocol as any,
        displayName: (doc.getElementById("asr-displayname") as HTMLInputElement)?.value || "",
        apiKey: (doc.getElementById("asr-apikey") as HTMLInputElement)?.value || "",
        apiUrl: (doc.getElementById("asr-apiurl") as HTMLInputElement)?.value || def.defaultApiUrl,
        model: def.defaultModel,
        language: (doc.getElementById("asr-language") as HTMLSelectElement)?.value || "zh-CN",
        enableSpeakerDiarization: (doc.getElementById("asr-speaker") as HTMLInputElement)?.checked ?? false,
      };
      // Read extra fields
      if (def.extraFields) {
        def.extraFields.forEach(ef => {
          (newEntry as any)[ef.key] = (doc.getElementById(`asr-extra-${ef.key}`) as HTMLInputElement)?.value || "";
        });
      }
    } else {
      newEntry = {
        id: entry?.id || `asr_${Date.now()}`,
        preset: "custom",
        protocol: "local-openai",
        displayName: (doc.getElementById("asr-custom-name") as HTMLInputElement)?.value || "",
        apiKey: "",
        apiUrl: (doc.getElementById("asr-custom-url") as HTMLInputElement)?.value || "http://localhost:8000",
        model: (doc.getElementById("asr-custom-model") as HTMLInputElement)?.value || "sensevoice",
        language: (doc.getElementById("asr-custom-lang") as HTMLSelectElement)?.value || "zh-CN",
        enableSpeakerDiarization: (doc.getElementById("asr-custom-speaker") as HTMLInputElement)?.checked ?? false,
      };
    }

    if (entry) {
      const idx = models.findIndex(m => m.id === entry.id);
      if (idx >= 0) models[idx] = newEntry;
      else models.push(newEntry);
    } else {
      models.push(newEntry);
      if (models.length === 1) setActiveASRModelId(newEntry.id);
    }
    setASRModels(models);
    backdrop.remove();
    onSave();
  });
  modal.appendChild(saveBtn);

  backdrop.appendChild(modal);
  const rootEl = doc.getElementById("sncg-root"); if (rootEl) rootEl.appendChild(backdrop);
}

// ═══════════════════════════════════════════════════════════════
// API Guide Modal
// ═══════════════════════════════════════════════════════════════

const ASR_GUIDE_DOCS: Record<string,string> = {
  "openai-whisper": `# OpenAI Whisper API 接口标准

## 接口规范

**HTTP 方法**: POST
**URL**: \`{apiUrl}/v1/audio/transcriptions\`
**Content-Type**: multipart/form-data

### Headers
| Header | 值 |
|--------|-----|
| Authorization | Bearer {apiKey} |

### 请求体 (multipart/form-data)
| 字段 | 必填 | 类型 | 说明 |
|------|------|------|------|
| file | ✅ | binary | 音频文件 (≤25MB) |
| model | ✅ | string | 模型名 (whisper-1) |
| language | ❌ | string | ISO-639-1 语言代码 |
| response_format | ❌ | string | json/text/srt/vtt |

### 响应示例
\`\`\`json
{ "text": "转写结果文本" }
\`\`\`

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ❌ |
| 热词 | ❌ |
| 实时流式 | ❌ |
`,
  "volcengine": `# 火山引擎 BigModel Async 2.0 API

## 接口规范

**模式**: 提交+轮询双阶段

### Step 1 — 提交任务
**HTTP 方法**: POST
**URL**: \`{apiUrl}/api/v3/auc/bigmodel/submit\`
**Content-Type**: application/json

**Headers**:
| Header | 值 |
|--------|-----|
| Authorization | Bearer {accessToken} |
| Content-Type | application/json |

**请求体**:
\`\`\`json
{
  "audio": { "url": "音频下载地址" },
  "request": {
    "model": "bigmodel",
    "resource_id": "volc.seedasr.auc"
  }
}
\`\`\`

### Step 2 — 轮询结果
**HTTP 方法**: POST
**URL**: \`{apiUrl}/api/v3/auc/bigmodel/query\`
**请求体**:
\`\`\`json
{ "id": "任务ID" }
\`\`\`

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ✅ |
| 热词 | ✅ |
| 实时流式 | ❌ |
`,
  "aliyun-dashscope": `# 阿里云 DashScope 语音识别 API

## 接口规范

**HTTP 方法**: POST
**URL**: \`{apiUrl}/api/v1/services/audio/asr/transcription\`
**Content-Type**: application/json

**Headers**:
| Header | 值 |
|--------|-----|
| Authorization | Bearer {apiKey} |
| Content-Type | application/json |

**请求体**:
\`\`\`json
{
  "model": "fun-asr-flash-v2",
  "input": { "audio_url": "音频URL" },
  "parameters": { "language": "zh" }
}
\`\`\`

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ❌ |
| 热词 | ❌ |
`,
  "xunfei": `# 讯飞语音听写 API

## 接口规范

**HTTP 方法**: POST
**URL**: \`{apiUrl}/v1/iat\`
**认证**: HMAC-SHA1 签名 (APPID + APISecret)

**Headers**:
| Header | 值 |
|--------|-----|
| X-Appid | {appId} |
| X-CurTime | Unix时间戳 |
| X-Param | Base64(参数) |
| X-CheckSum | MD5(APIKey+CurTime+Param) |

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ✅ |
| 热词 | ✅ |
`,
  "tencent": `# 腾讯云 ASR API

## 接口规范

**HTTP 方法**: POST
**URL**: \`{apiUrl}\`
**认证**: TC3-HMAC-SHA256 (SecretId + SecretKey)

**请求体**:
\`\`\`json
{
  "EngSerViceType": "16k_zh",
  "SourceType": 1,
  "VoiceFormat": "mp3",
  "Data": "Base64音频数据"
}
\`\`\`

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ✅ |
| 热词 | ✅ |
`,
  "baidu": `# 百度语音识别 API

## 接口规范

**HTTP 方法**: POST
**URL**: \`{apiUrl}\`
**Content-Type**: application/json

**请求体**:
\`\`\`json
{
  "format": "mp3",
  "rate": 16000,
  "channel": 1,
  "token": "AccessToken",
  "cuid": "用户标识",
  "speech": "Base64音频数据",
  "len": 音频字节数
}
\`\`\`

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ❌ |
| 热词 | ❌ |
`,
  "huawei": `# 华为云 SIS API

## 接口规范

**HTTP 方法**: POST
**URL**: \`{apiUrl}/v1/{project_id}/asr/short-audio\`
**认证**: AK/SK 签名

**Headers**:
| Header | 值 |
|--------|-----|
| X-Auth-Token | IAM Token |
| Content-Type | application/json |

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ❌ |
| 热词 | ❌ |
`,
  "local-openai": `# 本地 OpenAI 兼容 API (FunASR/Whisper)

## 接口规范

兼容 OpenAI Whisper API 格式。

**HTTP 方法**: POST
**URL**: \`{apiUrl}/v1/audio/transcriptions\`
**Content-Type**: multipart/form-data

**Headers**:
| Header | 值 |
|--------|-----|
| Authorization | Bearer {apiKey} (可选) |

**请求体 (multipart/form-data)**:
| 字段 | 必填 | 类型 | 说明 |
|------|------|------|------|
| file | ✅ | binary | 音频文件 |
| model | ✅ | string | sensevoice/whisper-1/base |
| language | ❌ | string | zh/en/ja/ko/auto |

**响应**:
\`\`\`json
{ "text": "转写结果" }
\`\`\`

## 能力矩阵
| 能力 | 支持 |
|------|------|
| 语音转文字 | ✅ |
| 说话人分离 | ✅ (取决于后端) |
| 热词 | ❌ |
`,
};

function showASRGuideModal(doc: Document, protocol: string): void {
  try { doc.getElementById("sncg-asr-guide")?.remove(); } catch { /* */ }

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-asr-guide";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10002;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:0;width:600px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  const header = doc.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd;flex-shrink:0;";
  const title = doc.createElement("h3");
  title.textContent = `接口标准 — ${PROTOCOL_LABELS[protocol] || protocol}`;
  title.style.cssText = "margin:0;font-size:15px;";
  header.appendChild(title);
  const actions = doc.createElement("div");
  actions.style.cssText = "display:flex;gap:8px;";

  const downloadBtn = doc.createElement("button");
  downloadBtn.textContent = "📥 下载 .md";
  downloadBtn.style.cssText = "font-size:11px;padding:4px 8px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;";
  downloadBtn.addEventListener("click", () => {
    const md = ASR_GUIDE_DOCS[protocol] || "暂无文档";
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement("a");
    a.href = url; a.download = `asr-guide-${protocol}.md`;
    a.click();
    URL.revokeObjectURL(url);
  });
  actions.appendChild(downloadBtn);

  const closeBtn = doc.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText = "background:none;border:none;font-size:18px;cursor:pointer;";
  closeBtn.addEventListener("click", () => backdrop.remove());
  actions.appendChild(closeBtn);
  header.appendChild(actions);
  modal.appendChild(header);

  const content = doc.createElement("div");
  content.style.cssText = "flex:1;overflow-y:auto;padding:12px 16px;font-size:12px;line-height:1.6;white-space:pre-wrap;font-family:monospace;";
  content.textContent = ASR_GUIDE_DOCS[protocol] || "暂无此协议的文档。";
  modal.appendChild(content);

  backdrop.appendChild(modal);
  const rootEl = doc.getElementById("sncg-root"); if (rootEl) rootEl.appendChild(backdrop);
}

function mkFieldRow(label: string, doc: Document): HTMLElement {
  const row = doc.createElement("div");
  row.style.cssText = "margin-bottom:10px;";
  const lbl = doc.createElement("label");
  lbl.textContent = label;
  lbl.style.cssText = "display:block;font-size:12px;font-weight:500;color:#555;margin-bottom:3px;";
  row.appendChild(lbl);
  return row;
}

// ═══════════════════════════════════════════════════════════════
// LLM Settings
// ═══════════════════════════════════════════════════════════════

const LLM_PROVIDERS: Record<string, { name: string; defaultModel: string; defaultApiUrl: string }> = {
  anthropic: { name: "Anthropic", defaultModel: "claude-3-5-haiku-latest", defaultApiUrl: "https://api.anthropic.com/v1/messages" },
  openai: { name: "OpenAI", defaultModel: "gpt-4o-mini", defaultApiUrl: "https://api.openai.com/v1/chat/completions" },
  zhipu: { name: "智谱 GLM", defaultModel: "glm-4-flash", defaultApiUrl: "https://open.bigmodel.cn/api/paas/v4/chat/completions" },
  deepseek: { name: "DeepSeek", defaultModel: "deepseek-chat", defaultApiUrl: "https://api.deepseek.com/v1/chat/completions" },
  minimax: { name: "MiniMax", defaultModel: "abab6.5s-chat", defaultApiUrl: "https://api.minimax.chat/v1/text/chatcompletion_v2" },
  google: { name: "Gemini", defaultModel: "gemini-1.5-flash", defaultApiUrl: "https://generativelanguage.googleapis.com/v1beta/models" },
  aliyun: { name: "阿里通义", defaultModel: "qwen-turbo", defaultApiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions" },
  baidu: { name: "百度文心", defaultModel: "ernie-speed-128k", defaultApiUrl: "https://aip.baidubce.com/rpc/2.0/ai_custom/v1/wenxinworkshop/chat" },
  bytedance: { name: "字节豆包", defaultModel: "doubao-lite-128k", defaultApiUrl: "https://ark.cn-beijing.volces.com/api/v3/chat/completions" },
  tencent: { name: "腾讯混元", defaultModel: "hunyuan-lite", defaultApiUrl: "https://hunyuan.tencentcloudapi.com" },
  huawei: { name: "华为盘古", defaultModel: "pangu-nlp", defaultApiUrl: "https://pangu-nlp.cn-north-4.myhuaweicloud.com" },
  moonshot: { name: "Moonshot", defaultModel: "moonshot-v1-8k", defaultApiUrl: "https://api.moonshot.cn/v1/chat/completions" },
  xunfei: { name: "讯飞星火", defaultModel: "spark-lite", defaultApiUrl: "https://spark-api-open.xf-yun.com/v1/chat/completions" },
  mistral: { name: "Mistral", defaultModel: "mistral-small", defaultApiUrl: "https://api.mistral.ai/v1/chat/completions" },
  meta: { name: "Meta Llama", defaultModel: "llama-3.1-8b", defaultApiUrl: "https://api.llama-api.com/chat/completions" },
  custom: { name: "自定义", defaultModel: "", defaultApiUrl: "" },
};

function buildLLMSettings(doc: Document, container: HTMLElement): void {
  container.textContent = "";
  const models = getLLMModels();
  const activeId = getActiveLLMModelId();

  const list = doc.createElement("div");
  list.style.cssText = "margin-bottom:12px;max-height:280px;overflow-y:auto;";

  if (models.length === 0) {
    list.innerHTML = '<p style="color:#999;font-size:12px;text-align:center;padding:16px;">暂无 LLM 模型</p>';
  } else {
    models.forEach(m => {
      const row = doc.createElement("div");
      row.style.cssText = "display:flex;align-items:center;padding:8px 0;border-bottom:1px solid #eee;gap:8px;";

      const radio = doc.createElement("input");
      radio.type = "radio"; radio.name = "llm-active";
      radio.checked = m.id === activeId;
      radio.style.cssText = "flex-shrink:0;cursor:pointer;";
      radio.addEventListener("change", () => { setActiveLLMModelId(m.id); renderLLMList(doc, container); });
      row.appendChild(radio);

      const info = doc.createElement("div");
      info.style.cssText = "flex:1;min-width:0;";
      const provName = LLM_PROVIDERS[m.provider]?.name || m.provider;
      const fmtLabel = m.apiFormat === "anthropic" ? "Anthropic" : "OpenAI兼容";
      info.innerHTML = `<div style="font-size:13px;font-weight:500;">${eh(m.displayName || m.id)}</div><div style="font-size:11px;color:#999;">${eh(provName)} | ${eh(m.model || "-")} | ${eh(fmtLabel)}</div>`;
      row.appendChild(info);

      const gearBtn = doc.createElement("button");
      gearBtn.textContent = "⚙"; gearBtn.title = "编辑";
      gearBtn.style.cssText = "background:none;border:none;cursor:pointer;font-size:16px;padding:4px;flex-shrink:0;";
      gearBtn.addEventListener("click", () => { showLLMEditorModal(doc, m, () => renderLLMList(doc, container)); });
      row.appendChild(gearBtn);

      const trashBtn = doc.createElement("button");
      trashBtn.textContent = "🗑"; trashBtn.title = "删除";
      trashBtn.style.cssText = "background:none;border:none;cursor:pointer;font-size:14px;padding:4px;flex-shrink:0;";
      trashBtn.addEventListener("click", () => {
        const updated = models.filter(x => x.id !== m.id);
        setLLMModels(updated);
        if (activeId === m.id && updated.length > 0) setActiveLLMModelId(updated[0].id);
        renderLLMList(doc, container);
      });
      row.appendChild(trashBtn);
      list.appendChild(row);
    });
  }
  container.appendChild(list);

  const addBtn = doc.createElement("button");
  addBtn.textContent = "+ 新增模型";
  addBtn.style.cssText = "width:100%;padding:8px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:500;";
  addBtn.addEventListener("click", () => { showLLMEditorModal(doc, null, () => renderLLMList(doc, container)); });
  container.appendChild(addBtn);
}

function renderLLMList(doc: Document, container: HTMLElement): void {
  container.textContent = "";
  const models = getLLMModels();
  const activeId = getActiveLLMModelId();
  const list = doc.createElement("div");
  list.style.cssText = "margin-bottom:12px;max-height:280px;overflow-y:auto;";
  if (models.length === 0) {
    list.innerHTML = '<p style="color:#999;font-size:12px;text-align:center;padding:16px;">暂无 LLM 模型</p>';
  } else {
    models.forEach(m => {
      const row = doc.createElement("div");
      row.style.cssText = "display:flex;align-items:center;padding:8px 0;border-bottom:1px solid #eee;gap:8px;";
      const radio = doc.createElement("input");
      radio.type = "radio"; radio.name = "llm-active";
      radio.checked = m.id === activeId;
      radio.style.cssText = "flex-shrink:0;cursor:pointer;";
      radio.addEventListener("change", () => { setActiveLLMModelId(m.id); renderLLMList(doc, container); });
      row.appendChild(radio);
      const info = doc.createElement("div");
      info.style.cssText = "flex:1;min-width:0;";
      const provName = LLM_PROVIDERS[m.provider]?.name || m.provider;
      const fmtLabel = m.apiFormat === "anthropic" ? "Anthropic" : "OpenAI兼容";
      info.innerHTML = `<div style="font-size:13px;font-weight:500;">${eh(m.displayName || m.id)}</div><div style="font-size:11px;color:#999;">${eh(provName)} | ${eh(m.model || "-")} | ${eh(fmtLabel)}</div>`;
      row.appendChild(info);

      const gearBtn = doc.createElement("button");
      gearBtn.textContent = "⚙"; gearBtn.title = "编辑";
      gearBtn.style.cssText = "background:none;border:none;cursor:pointer;font-size:16px;padding:4px;flex-shrink:0;";
      gearBtn.addEventListener("click", () => { showLLMEditorModal(doc, m, () => renderLLMList(doc, container)); });
      row.appendChild(gearBtn);

      const trashBtn = doc.createElement("button");
      trashBtn.textContent = "🗑"; trashBtn.title = "删除";
      trashBtn.style.cssText = "background:none;border:none;cursor:pointer;font-size:14px;padding:4px;flex-shrink:0;";
      trashBtn.addEventListener("click", () => {
        const updated = models.filter(x => x.id !== m.id);
        setLLMModels(updated);
        if (activeId === m.id && updated.length > 0) setActiveLLMModelId(updated[0].id);
        renderLLMList(doc, container);
      });
      row.appendChild(trashBtn);
      list.appendChild(row);
    });
  }
  container.appendChild(list);
  const addBtn = doc.createElement("button");
  addBtn.textContent = "+ 新增模型";
  addBtn.style.cssText = "width:100%;padding:8px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;font-weight:500;";
  addBtn.addEventListener("click", () => { showLLMEditorModal(doc, null, () => renderLLMList(doc, container)); });
  container.appendChild(addBtn);
}

function showLLMEditorModal(doc: Document, entry: LLMModelEntry | null, onSave: () => void): void {
  try { doc.getElementById("sncg-llm-editor")?.remove(); } catch { /* */ }

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-llm-editor";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10001;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:0;width:500px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  // Header
  const header = doc.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd;flex-shrink:0;";
  const title = doc.createElement("h3");
  title.textContent = entry ? "编辑 LLM 模型" : "新增 LLM 模型";
  title.style.cssText = "margin:0;font-size:15px;";
  header.appendChild(title);
  const backBtn = doc.createElement("button");
  backBtn.textContent = "← 返回";
  backBtn.style.cssText = "background:none;border:1px solid #ccc;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px;";
  backBtn.addEventListener("click", () => backdrop.remove());
  header.appendChild(backBtn);
  modal.appendChild(header);

  const body = doc.createElement("div");
  body.style.cssText = "flex:1;overflow-y:auto;padding:12px 16px;";
  modal.appendChild(body);

  // Mode tabs
  const tabRow = doc.createElement("div");
  tabRow.style.cssText = "display:flex;gap:0;margin-bottom:16px;border-bottom:2px solid #eee;";

  let currentMode: "preset" | "custom" = entry?.provider === "custom" ? "custom" : "preset";

  const presetTab = doc.createElement("button");
  presetTab.textContent = "模型服务商";
  presetTab.style.cssText = `padding:8px 16px;border:none;background:${currentMode==="preset"?"#268BD2":"transparent"};color:${currentMode==="preset"?"white":"#333"};cursor:pointer;font-size:13px;border-radius:4px 4px 0 0;`;
  tabRow.appendChild(presetTab);

  const customTab = doc.createElement("button");
  customTab.textContent = "自定义模型";
  customTab.style.cssText = `padding:8px 16px;border:none;background:${currentMode==="custom"?"#268BD2":"transparent"};color:${currentMode==="custom"?"white":"#333"};cursor:pointer;font-size:13px;border-radius:4px 4px 0 0;`;
  tabRow.appendChild(customTab);

  const formArea = doc.createElement("div");
  formArea.style.cssText = "overflow-y:auto;";

  // ═══ Build preset form ═══
  function buildPresetForm(): void {
    formArea.textContent = "";
    const initialProvider = (entry?.provider && entry.provider !== "custom") ? entry.provider : "openai";

    // Provider selector
    const provRow = mkFieldRow("模型提供商", doc);
    const provSelect = doc.createElement("select");
    provSelect.id = "llm-preset-provider";
    provSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    Object.entries(LLM_PROVIDERS).filter(([k]) => k !== "custom").forEach(([k, v]) => {
      const o = doc.createElement("option");
      o.value = k; o.textContent = v.name;
      if (k === initialProvider) o.selected = true;
      provSelect.appendChild(o);
    });
    provRow.appendChild(provSelect);
    formArea.appendChild(provRow);

    const dynamicArea = doc.createElement("div");
    formArea.appendChild(dynamicArea);

    function renderDynamicFields(provider: string): void {
      dynamicArea.textContent = "";
      const def = LLM_PROVIDERS[provider] || LLM_PROVIDERS["openai"];

      // API Key
      const keyRow = mkFieldRow("API Key", doc);
      const keyInput = doc.createElement("input");
      keyInput.type = "password"; keyInput.id = "llm-apikey";
      keyInput.value = entry?.apiKey || "";
      keyInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      keyInput.placeholder = "API Key";
      keyRow.appendChild(keyInput);
      dynamicArea.appendChild(keyRow);

      // API URL
      const urlRow = mkFieldRow("API URL", doc);
      const urlInput = doc.createElement("input");
      urlInput.type = "text"; urlInput.id = "llm-apiurl";
      urlInput.value = entry?.apiUrl || def?.defaultApiUrl || "";
      urlInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      urlInput.placeholder = def?.defaultApiUrl || "";
      urlRow.appendChild(urlInput);
      dynamicArea.appendChild(urlRow);

      // Model name
      const modelRow = mkFieldRow("模型名称", doc);
      const modelInput = doc.createElement("input");
      modelInput.type = "text"; modelInput.id = "llm-model";
      modelInput.value = entry?.model || def?.defaultModel || "";
      modelInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      modelInput.placeholder = def?.defaultModel || "如：gpt-4o-mini";
      modelRow.appendChild(modelInput);
      dynamicArea.appendChild(modelRow);

      // Display name
      const dispRow = mkFieldRow("展示名称（可选）", doc);
      const dispInput = doc.createElement("input");
      dispInput.type = "text"; dispInput.id = "llm-displayname";
      dispInput.value = entry?.displayName || "";
      dispInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      dispInput.placeholder = "如：我的 GPT-4o";
      dispRow.appendChild(dispInput);
      dynamicArea.appendChild(dispRow);

      // Advanced config (collapsible)
      const advToggle = doc.createElement("div");
      advToggle.textContent = "▸ 高级配置";
      advToggle.style.cssText = "font-size:12px;color:#268BD2;cursor:pointer;margin-top:8px;";
      const advArea = doc.createElement("div");
      advArea.style.cssText = "display:none;margin-top:8px;padding:8px;background:#f8f8f8;border-radius:4px;";

      const tempRow = mkFieldRow("Temperature", doc);
      const tempInput = doc.createElement("input");
      tempInput.type = "number"; tempInput.id = "llm-temperature";
      tempInput.min = "0"; tempInput.max = "2"; tempInput.step = "0.1";
      tempInput.value = String(entry?.temperature ?? 0.7);
      tempInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      tempRow.appendChild(tempInput);
      advArea.appendChild(tempRow);

      const maxTokRow = mkFieldRow("Max Tokens", doc);
      const maxTokInput = doc.createElement("input");
      maxTokInput.type = "number"; maxTokInput.id = "llm-maxtokens";
      maxTokInput.value = String(entry?.maxTokens ?? 4096);
      maxTokInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      maxTokRow.appendChild(maxTokInput);
      advArea.appendChild(maxTokRow);

      const ctxRow = mkFieldRow("Context Window", doc);
      const ctxInput = doc.createElement("input");
      ctxInput.type = "number"; ctxInput.id = "llm-context";
      ctxInput.value = String(entry?.contextWindow ?? 128000);
      ctxInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
      ctxRow.appendChild(ctxInput);
      advArea.appendChild(ctxRow);

      advToggle.addEventListener("click", () => {
        const hidden = advArea.style.display === "none";
        advArea.style.display = hidden ? "" : "none";
        advToggle.textContent = hidden ? "▾ 高级配置" : "▸ 高级配置";
      });
      dynamicArea.appendChild(advToggle);
      dynamicArea.appendChild(advArea);
    }

    renderDynamicFields(initialProvider);
    provSelect.addEventListener("change", () => renderDynamicFields(provSelect.value));
  }

  // ═══ Build custom form ═══
  function buildCustomForm(): void {
    formArea.textContent = "";

    // API Format selector
    const fmtRow = mkFieldRow("API 格式", doc);
    const fmtSelect = doc.createElement("select");
    fmtSelect.id = "llm-custom-fmt";
    fmtSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    [
      { value: "openai", name: "OpenAI 兼容 (OpenAI/Zhipu/DeepSeek/通义/文心/豆包/混元/...) 推荐" },
      { value: "anthropic", name: "Anthropic 协议 (Claude 系列)" },
    ].forEach(f => {
      const o = doc.createElement("option");
      o.value = f.value; o.textContent = f.name;
      if (f.value === (entry?.apiFormat || "openai")) o.selected = true;
      fmtSelect.appendChild(o);
    });
    fmtRow.appendChild(fmtSelect);
    formArea.appendChild(fmtRow);

    // Display name
    const dispRow = mkFieldRow("展示名称", doc);
    const dispInput = doc.createElement("input");
    dispInput.type = "text"; dispInput.id = "llm-custom-name";
    dispInput.value = entry?.displayName || "";
    dispInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    dispInput.placeholder = "如：我的本地 LLM";
    dispRow.appendChild(dispInput);
    formArea.appendChild(dispRow);

    // API Key
    const keyRow = mkFieldRow("API Key", doc);
    const keyInput = doc.createElement("input");
    keyInput.type = "password"; keyInput.id = "llm-custom-key";
    keyInput.value = entry?.apiKey || "";
    keyInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    keyInput.placeholder = "API Key";
    keyRow.appendChild(keyInput);
    formArea.appendChild(keyRow);

    // API URL
    const urlRow = mkFieldRow("API URL", doc);
    const urlInput = doc.createElement("input");
    urlInput.type = "text"; urlInput.id = "llm-custom-url";
    urlInput.value = entry?.apiUrl || "";
    urlInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    urlInput.placeholder = "如：http://localhost:11434/v1/chat/completions";
    urlRow.appendChild(urlInput);
    formArea.appendChild(urlRow);

    // Model name
    const modelRow = mkFieldRow("模型名称", doc);
    const modelInput = doc.createElement("input");
    modelInput.type = "text"; modelInput.id = "llm-custom-model";
    modelInput.value = entry?.model || "";
    modelInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    modelInput.placeholder = "如：llama3、mixtral";
    modelRow.appendChild(modelInput);
    formArea.appendChild(modelRow);

    // Advanced
    const advToggle = doc.createElement("div");
    advToggle.textContent = "▸ 高级配置";
    advToggle.style.cssText = "font-size:12px;color:#268BD2;cursor:pointer;margin-top:8px;";
    const advArea = doc.createElement("div");
    advArea.style.cssText = "display:none;margin-top:8px;padding:8px;background:#f8f8f8;border-radius:4px;";

    const tempRow = mkFieldRow("Temperature", doc);
    const tempInput = doc.createElement("input");
    tempInput.type = "number"; tempInput.id = "llm-custom-temp";
    tempInput.min = "0"; tempInput.max = "2"; tempInput.step = "0.1";
    tempInput.value = String(entry?.temperature ?? 0.7);
    tempInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    tempRow.appendChild(tempInput);
    advArea.appendChild(tempRow);

    const maxTokRow = mkFieldRow("Max Tokens", doc);
    const maxTokInput = doc.createElement("input");
    maxTokInput.type = "number"; maxTokInput.id = "llm-custom-mt";
    maxTokInput.value = String(entry?.maxTokens ?? 4096);
    maxTokInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    maxTokRow.appendChild(maxTokInput);
    advArea.appendChild(maxTokRow);

    const ctxRow = mkFieldRow("Context Window", doc);
    const ctxInput = doc.createElement("input");
    ctxInput.type = "number"; ctxInput.id = "llm-custom-ctx";
    ctxInput.value = String(entry?.contextWindow ?? 128000);
    ctxInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
    ctxRow.appendChild(ctxInput);
    advArea.appendChild(ctxRow);

    advToggle.addEventListener("click", () => {
      const hidden = advArea.style.display === "none";
      advArea.style.display = hidden ? "" : "none";
      advToggle.textContent = hidden ? "▾ 高级配置" : "▸ 高级配置";
    });
    formArea.appendChild(advToggle);
    formArea.appendChild(advArea);
  }

  // Tab switching
  function switchMode(mode: "preset" | "custom"): void {
    currentMode = mode;
    presetTab.style.background = mode === "preset" ? "#268BD2" : "transparent";
    presetTab.style.color = mode === "preset" ? "white" : "#333";
    customTab.style.background = mode === "custom" ? "#268BD2" : "transparent";
    customTab.style.color = mode === "custom" ? "white" : "#333";
    if (mode === "preset") buildPresetForm();
    else buildCustomForm();
  }

  presetTab.addEventListener("click", () => switchMode("preset"));
  customTab.addEventListener("click", () => switchMode("custom"));

  body.appendChild(tabRow);
  body.appendChild(formArea);

  // Initial render
  switchMode(currentMode);

  // Save button
  const saveBtn = doc.createElement("button");
  saveBtn.textContent = "保存";
  saveBtn.style.cssText = "padding:10px 16px;background:#268BD2;color:white;border:none;cursor:pointer;font-size:14px;font-weight:500;flex-shrink:0;";
  modal.appendChild(saveBtn);
  saveBtn.addEventListener("click", () => {
    const models = getLLMModels();
    const newEntry: import("../types").LLMModelEntry = {
      id: entry?.id || crypto.randomUUID(),
      provider: currentMode === "preset"
        ? ((doc.getElementById("llm-preset-provider") as HTMLSelectElement)?.value || "openai") as any
        : "custom",
      apiFormat: currentMode === "custom"
        ? ((doc.getElementById("llm-custom-fmt") as HTMLSelectElement)?.value || "openai") as any
        : undefined,
      apiKey: currentMode === "preset"
        ? (doc.getElementById("llm-apikey") as HTMLInputElement)?.value || ""
        : (doc.getElementById("llm-custom-key") as HTMLInputElement)?.value || "",
      apiUrl: currentMode === "preset"
        ? (doc.getElementById("llm-apiurl") as HTMLInputElement)?.value || ""
        : (doc.getElementById("llm-custom-url") as HTMLInputElement)?.value || "",
      model: currentMode === "preset"
        ? (doc.getElementById("llm-model") as HTMLInputElement)?.value || ""
        : (doc.getElementById("llm-custom-model") as HTMLInputElement)?.value || "",
      displayName: currentMode === "preset"
        ? (doc.getElementById("llm-displayname") as HTMLInputElement)?.value || ""
        : (doc.getElementById("llm-custom-name") as HTMLInputElement)?.value || "",
      contextWindow: parseInt(
        (currentMode === "preset" ? (doc.getElementById("llm-context") as HTMLInputElement) : (doc.getElementById("llm-custom-ctx") as HTMLInputElement))?.value || "128000"
      ),
      maxTokens: parseInt(
        (currentMode === "preset" ? (doc.getElementById("llm-maxtokens") as HTMLInputElement) : (doc.getElementById("llm-custom-mt") as HTMLInputElement))?.value || "4096"
      ),
      temperature: parseFloat(
        (currentMode === "preset" ? (doc.getElementById("llm-temperature") as HTMLInputElement) : (doc.getElementById("llm-custom-temp") as HTMLInputElement))?.value || "0.7"
      ),
    };
    if (entry) {
      const idx = models.findIndex(m => m.id === entry.id);
      if (idx >= 0) models[idx] = newEntry; else models.push(newEntry);
    } else {
      models.push(newEntry);
      if (models.length === 1) setActiveLLMModelId(newEntry.id);
    }
    setLLMModels(models);
    backdrop.remove();
    onSave();
  });

  backdrop.appendChild(modal);
  const rootEl = doc.getElementById("sncg-root"); if (rootEl) rootEl.appendChild(backdrop);
}

function buildHotwordsSettings(doc: Document, modal: HTMLElement): void {
  modal.textContent = "";

  const desc = doc.createElement("p");
  desc.style.cssText = "font-size:11px;color:#999;margin:0 0 10px 0;";
  desc.textContent = "热词可提升 ASR 语音识别准确率。权重 1-10，数值越高越优先匹配。";
  modal.appendChild(desc);

  const categories = ["不限","信息技术","金融法律","医疗健康","教育研究","电商零售","制造业","能源环保","交通物流","文化传媒","政府公共","农业"];
  const catRow = mkFieldRow("行业偏好", doc);
  const catSelect = doc.createElement("select");
  catSelect.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
  categories.forEach(c => { const o = doc.createElement("option"); o.textContent = c; catSelect.appendChild(o); });
  try { catSelect.value = Zotero.Prefs.get("extensions.zotero.sonicnotegeek.industryCategory", true) as string || "不限"; } catch { /* */ }
  catSelect.addEventListener("change", () => Zotero.Prefs.set("extensions.zotero.sonicnotegeek.industryCategory", catSelect.value, true));
  catRow.appendChild(catSelect);
  modal.appendChild(catRow);

  const tagLabel = doc.createElement("label");
  tagLabel.textContent = "我的词库"; tagLabel.style.cssText = "display:block;font-size:12px;font-weight:500;color:#555;margin-bottom:4px;";
  modal.appendChild(tagLabel);

  const tagArea = doc.createElement("div");
  tagArea.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;padding:8px;border:1px solid #ddd;border-radius:6px;min-height:36px;margin-bottom:8px;";

  function renderTags(): void {
    tagArea.innerHTML = "";
    const w = getHotWords();
    if (w.length === 0) { tagArea.innerHTML = '<span style="color:#999;font-size:12px;">暂无热词，请添加</span>'; return; }
    w.forEach(hw => {
      const tag = doc.createElement("span");
      tag.style.cssText = "display:inline-flex;align-items:center;gap:3px;padding:3px 10px;background:rgba(38,139,210,0.12);border-radius:14px;font-size:12px;";
      tag.innerHTML = `${eh(hw.word)} <span style="color:#268BD2;font-size:10px;">${hw.weight||5}</span> <span style="cursor:pointer;color:#c00;font-weight:bold;">×</span>`;
      (tag.lastChild as HTMLElement).addEventListener("click", () => {
        setHotWords(getHotWords().filter(x => x.word !== hw.word));
        renderTags();
      });
      tagArea.appendChild(tag);
    });
  }
  renderTags();
  modal.appendChild(tagArea);

  const addRow = doc.createElement("div");
  addRow.style.cssText = "display:flex;gap:6px;align-items:center;";
  const wordInput = doc.createElement("input");
  wordInput.placeholder = "输入词语"; wordInput.style.cssText = "flex:1;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:12px;box-sizing:border-box;";
  addRow.appendChild(wordInput);
  const weightInput = doc.createElement("input");
  weightInput.type = "number"; weightInput.min = "1"; weightInput.max = "10"; weightInput.value = "5";
  weightInput.style.cssText = "width:50px;padding:6px;border:1px solid #ddd;border-radius:4px;font-size:12px;text-align:center;box-sizing:border-box;";
  weightInput.title = "权重 1-10";
  addRow.appendChild(weightInput);
  const addWordBtn = doc.createElement("button");
  addWordBtn.textContent = "添加";
  addWordBtn.style.cssText = "padding:6px 14px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;white-space:nowrap;";
  addWordBtn.addEventListener("click", () => {
    const w = wordInput.value.trim();
    if (!w) return;
    const all = getHotWords();
    if (all.find(x => x.word === w)) { showAlert("热词已存在"); return; }
    all.push({ word: w, weight: parseInt(weightInput.value) || 5 });
    setHotWords(all);
    renderTags();
    wordInput.value = "";
  });
  addRow.appendChild(addWordBtn);
  modal.appendChild(addRow);
}

function buildVoiceprintSettings(doc: Document, modal: HTMLElement): void {
  modal.textContent = "";

  const desc = doc.createElement("p");
  desc.style.cssText = "font-size:11px;color:#999;margin:0 0 10px 0;";
  desc.textContent = "CAM++ 声纹识别服务，用于自动识别说话人身份。通过标准 API 协议对接本地/远程服务。";
  modal.appendChild(desc);

  // ═══ Service config ═══
  const svcTitle = doc.createElement("h3");
  svcTitle.textContent = "声纹服务配置"; svcTitle.style.cssText = "margin:0 0 8px 0;font-size:13px;font-weight:600;";
  modal.appendChild(svcTitle);

  const urlRow = mkFieldRow("服务地址", doc);
  const urlInput = doc.createElement("input");
  urlInput.placeholder = "默认 http://localhost:8100";
  urlInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
  urlInput.value = Zotero.Prefs.get("extensions.zotero.sonicnotegeek.voiceprintEndpoint", true) as string || "http://localhost:8100";
  urlInput.addEventListener("change", () => {
    Zotero.Prefs.set("extensions.zotero.sonicnotegeek.voiceprintEndpoint", urlInput.value, true);
    const cfg = getSpeakerDiarizationConfig();
    cfg.customEndpoint = urlInput.value;
    setSpeakerDiarizationConfig(cfg);
  });
  urlRow.appendChild(urlInput);
  modal.appendChild(urlRow);

  const keyRow = mkFieldRow("API Key", doc);
  const keyInput = doc.createElement("input");
  keyInput.type = "password"; keyInput.placeholder = "可选";
  keyInput.style.cssText = "width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;box-sizing:border-box;";
  keyInput.value = Zotero.Prefs.get("extensions.zotero.sonicnotegeek.voiceprintApiKey", true) as string || "";
  keyInput.addEventListener("change", () => {
    Zotero.Prefs.set("extensions.zotero.sonicnotegeek.voiceprintApiKey", keyInput.value, true);
    const cfg = getSpeakerDiarizationConfig();
    cfg.apiKey = keyInput.value;
    setSpeakerDiarizationConfig(cfg);
  });
  keyRow.appendChild(keyInput);
  modal.appendChild(keyRow);

  // Action row: test service + API docs
  const testRow = doc.createElement("div");
  testRow.style.cssText = "display:flex;gap:8px;align-items:center;margin-bottom:8px;";
  const testBtn = doc.createElement("button");
  testBtn.textContent = "检测服务"; testBtn.style.cssText = "padding:6px 14px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;";
  testBtn.addEventListener("click", async () => {
    testBtn.textContent = "检测中..."; testBtn.disabled = true;
    try {
      if (!processor) processor = new AudioProcessor();
      const ok = await processor.checkVoiceprintService(urlInput.value);
      showAlert(ok ? "✓ CAM++ 服务已连接" : "✗ 未连接 — 请检查服务地址和端口");
    } catch { showAlert("✗ 未连接 — 无法访问服务"); }
    testBtn.textContent = "检测服务"; testBtn.disabled = false;
  });
  testRow.appendChild(testBtn);

  const docLink = doc.createElement("a");
  docLink.textContent = "查看接入文档";
  docLink.style.cssText = "color:#268BD2;cursor:pointer;font-size:12px;";
  docLink.addEventListener("click", () => showVoiceprintApiDocs(doc));
  testRow.appendChild(docLink);
  modal.appendChild(testRow);

  // Auto-run toggle
  const autoRow = doc.createElement("label");
  autoRow.style.cssText = "display:flex;align-items:center;gap:4px;margin-bottom:12px;font-size:12px;cursor:pointer;";
  const autoCb = doc.createElement("input");
  autoCb.type = "checkbox";
  const speakerConfig = getSpeakerDiarizationConfig();
  autoCb.checked = speakerConfig.autoVoiceprint;
  autoCb.addEventListener("change", () => {
    const cfg = getSpeakerDiarizationConfig();
    cfg.autoVoiceprint = autoCb.checked;
    setSpeakerDiarizationConfig(cfg);
  });
  autoRow.appendChild(autoCb);
  autoRow.appendChild(doc.createTextNode(" 转写时自动运行声纹匹配"));
  modal.appendChild(autoRow);

  // ═══ Voiceprint library ═══
  const libTitle = doc.createElement("h3");
  libTitle.textContent = "声纹库"; libTitle.style.cssText = "margin:12px 0 8px 0;font-size:13px;font-weight:600;";
  modal.appendChild(libTitle);

  const libHint = doc.createElement("p");
  libHint.style.cssText = "font-size:10px;color:#999;margin:0 0 6px 0;";
  libHint.textContent = "每个说话人需要一条声纹样本音频，建议 3-10 秒清晰单人语音。可通过「声纹采样」按钮从已有转录中采样。";
  modal.appendChild(libHint);

  const vps = getVoiceprintLibrary();
  const libList = doc.createElement("div");
  libList.style.cssText = "max-height:200px;overflow-y:auto;margin-bottom:8px;";

  function renderVP(e: typeof vps[0]): void {
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid #eee;font-size:12px;";
    row.innerHTML = `<span><b>${eh(e.name)}</b> — ${eh(e.audioSamplePath || "未上传音频样本")}${e.description ? `<br/><span style="font-size:10px;color:#999;">${eh(e.description)}</span>` : ""}</span>`;
    const delBtn = doc.createElement("button");
    delBtn.textContent = "删除"; delBtn.style.cssText = "font-size:11px;padding:2px 8px;cursor:pointer;color:#c00;background:none;border:1px solid #ddd;border-radius:3px;";
    delBtn.addEventListener("click", () => {
      setVoiceprintLibrary(getVoiceprintLibrary().filter(x => x.id !== e.id));
      buildVoiceprintSettings(doc, modal);
    });
    row.appendChild(delBtn);
    libList.appendChild(row);
  }

  function renderLib(): void {
    libList.innerHTML = "";
    const fresh = getVoiceprintLibrary();
    if (fresh.length === 0) {
      libList.innerHTML = '<p style="color:#999;font-size:12px;text-align:center;padding:12px;">暂无注册声纹。可通过「声纹采样」按钮从已有转录中采样添加。</p>';
    } else {
      fresh.forEach(renderVP);
    }
  }
  renderLib();
  modal.appendChild(libList);

  // Add voiceprint inline form
  const addVpForm = doc.createElement("div");
  addVpForm.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;";
  const vpNameInput = doc.createElement("input");
  vpNameInput.placeholder = "说话人姓名"; vpNameInput.style.cssText = "flex:1;min-width:100px;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:12px;box-sizing:border-box;";
  addVpForm.appendChild(vpNameInput);
  const vpPathInput = doc.createElement("input");
  vpPathInput.placeholder = "样本路径 (可选)"; vpPathInput.style.cssText = "flex:1.5;min-width:140px;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:12px;box-sizing:border-box;";
  addVpForm.appendChild(vpPathInput);
  const addVpBtn = doc.createElement("button");
  addVpBtn.textContent = "添加";
  addVpBtn.style.cssText = "padding:6px 14px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;white-space:nowrap;";
  addVpBtn.addEventListener("click", () => {
    const name = vpNameInput.value.trim();
    if (!name) return;
    setVoiceprintLibrary([...getVoiceprintLibrary(), {
      id: crypto.randomUUID(),
      name,
      audioSamplePath: vpPathInput.value.trim() || "",
      description: "",
    }]);
    vpNameInput.value = "";
    vpPathInput.value = "";
    renderLib();
  });
  addVpForm.appendChild(addVpBtn);
  modal.appendChild(addVpForm);
}

// =============================================================================
// AI小录 — LLM-powered chat handler
// =============================================================================

async function handleChatSend(doc: Document, item: Zotero.Item | undefined, inputEl: HTMLElement, messagesEl: HTMLElement): Promise<void> {
  const textarea = inputEl as HTMLTextAreaElement;
  const q = textarea.value.trim();
  if (!q) return;

  // Step 1: Get LLM config
  const llmConfig = getActiveLLMConfig();
  if (!llmConfig || !llmConfig.apiKey) {
    appendChatMsg(messagesEl, "system", "请先在设置中配置 LLM 模型的 API Key。");
    return;
  }

  // Step 2: Gather document context from the active note
  const sourceTitle = item ? (item.getField("title") || "无标题") : "无标题";
  let docContent = "";

  try {
    // If the item itself is a note, read its content directly
    if (item?.isNote()) {
      const text = item.getNote();
      docContent = text.replace(/<[^>]+>/g, "");
    }

    // Also collect child notes (transcript/summary notes created by the plugin)
    // Zotero 7: use getNotes() which returns array of child note IDs
    if (item?.isRegularItem()) {
      const noteIds: number[] = (item as any).getNotes?.() || [];
      for (const noteId of noteIds) {
        try {
          const note = Zotero.Items.get(noteId);
          if (!note || !note.isNote()) continue;
          const text = note.getNote();
          if (text) docContent += text.replace(/<[^>]+>/g, "") + "\n\n";
        } catch { /* */ }
      }
    }

    // Last resort: extract any text from the item's extra field
    if (!docContent.trim()) {
      const extra = item?.getField("extra") || "";
      // Extract audio URLs from extra for context
      const urls = (extra.match(/audio_url:\s*["']?([^\s"'\n]+)/g) || []).join("\n");
      if (urls) docContent = urls;
    }
  } catch { /* */ }

  if (!docContent.trim()) {
    appendChatMsg(messagesEl, "system", "未检测到笔记内容。请先完成一次转写总结，或为此条目添加笔记。");
    return;
  }

  // Step 3: Add user message
  appendChatMsg(messagesEl, "user", q);
  textarea.value = "";

  // Step 4: Add "thinking..." placeholder
  const thinkingEl = appendChatMsg(messagesEl, "ai", "思考中...");
  const thinkingId = "_sncg_thinking_" + Date.now();
  thinkingEl.id = thinkingId;

  // Step 5: Build prompt
  const systemPrompt = `你是一个文档分析助手。用户正在查看 Zotero 条目"${sourceTitle}"的笔记内容，请根据文档内容回答用户的问题。使用中文回复，简洁清晰。`;
  const userPrompt = `以下是我正在查看的文档内容:\n\n${docContent}\n\n---\n\n我的问题: ${q}`;

  // Step 6: Call LLM
  try {
    const processor = new AudioProcessor();
    Zotero.logError(`SNCG chat: provider=${llmConfig.provider} model=${llmConfig.model} apiUrl=${llmConfig.apiUrl} apiKey=${llmConfig.apiKey ? "***" : "MISSING"} apiFormat=${llmConfig.apiFormat || "undefined"} docLen=${docContent.length}`);
    const reply = await processor.callLLM(llmConfig, systemPrompt, userPrompt);
    Zotero.logError(`SNCG chat: reply length=${reply?.length || 0} preview=${reply?.substring(0,100) || "EMPTY"}`);
    // Replace thinking message
    const th = doc.getElementById(thinkingId);
    if (th) th.remove();
    if (!reply || !reply.trim()) {
      appendChatMsg(messagesEl, "system", "AI 返回了空内容，请检查 LLM 配置（提供商、模型名、API Key）。检查 Zotero 日志(Cmd+J)获取详情。");
    } else {
      appendChatMsg(messagesEl, "ai", reply);
    }
  } catch (err) {
    const th = doc.getElementById(thinkingId);
    if (th) th.remove();
    const msg = err instanceof Error ? err.message : String(err);
    appendChatMsg(messagesEl, "system", `调用 LLM 失败: ${msg}`);
  }
}

function appendChatMsg(container: HTMLElement, role: "user" | "ai" | "system", text: string): HTMLElement {
  const doc = container.ownerDocument;
  const wrapper = doc.createElement("div");
  wrapper.style.cssText = "margin-bottom:6px;";

  if (role === "user") {
    wrapper.style.cssText += "text-align:right;";
    const bubble = doc.createElement("span");
    bubble.style.cssText = "display:inline-block;max-width:85%;padding:6px 10px;border-radius:12px;background:#268BD2;color:white;font-size:12px;text-align:left;word-break:break-word;";
    bubble.textContent = text;
    wrapper.appendChild(bubble);
  } else if (role === "ai") {
    wrapper.style.cssText += "text-align:left;";
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;align-items:flex-start;gap:4px;";
    const bubble = doc.createElement("div");
    bubble.style.cssText = "display:inline-block;max-width:85%;padding:6px 10px;border-radius:12px;background:#f0f0f0;color:#333;font-size:12px;word-break:break-word;white-space:pre-wrap;flex:1;";
    bubble.textContent = text;
    row.appendChild(bubble);
    // Copy button
    const copyBtn = doc.createElement("button");
    copyBtn.textContent = "📋";
    copyBtn.title = "复制回复";
    copyBtn.style.cssText = "padding:2px 5px;border:1px solid #ccc;border-radius:3px;background:#fff;cursor:pointer;font-size:11px;flex-shrink:0;margin-top:2px;";
    copyBtn.addEventListener("click", () => {
      try {
        navigator.clipboard.writeText(text);
        copyBtn.textContent = "✓";
        setTimeout(() => { copyBtn.textContent = "📋"; }, 1500);
      } catch {
        // Fallback for sandboxed environments
        try {
          const ta = doc.createElement("textarea");
          ta.value = text;
          ta.style.cssText = "position:fixed;opacity:0;";
          (doc.body || doc.documentElement).appendChild(ta);
          ta.select();
          doc.execCommand("copy");
          ta.remove();
          copyBtn.textContent = "✓";
          setTimeout(() => { copyBtn.textContent = "📋"; }, 1500);
        } catch { /* clipboard and execCommand both unavailable */ }
      }
    });
    row.appendChild(copyBtn);
    wrapper.appendChild(row);
  } else {
    wrapper.style.cssText += "text-align:center;";
    const span = doc.createElement("span");
    span.style.cssText = "font-size:11px;color:var(--fill-secondary);font-style:italic;";
    span.textContent = text;
    wrapper.appendChild(span);
  }

  container.appendChild(wrapper);
  container.scrollTop = container.scrollHeight;
  return wrapper;
}

function eh(s: string): string { return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

/** Show the full voiceprint API reference documentation as a modal. */
function showVoiceprintApiDocs(doc: Document): void {
  doc.getElementById("sncg-vp-api-docs-overlay")?.remove();

  const backdrop = doc.createElement("div");
  backdrop.id = "sncg-vp-api-docs-overlay";
  backdrop.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:10001;display:flex;align-items:center;justify-content:center;";
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });

  const modal = doc.createElement("div");
  modal.style.cssText = "background:white;border-radius:8px;padding:0;width:620px;max-width:95vw;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 8px 32px rgba(0,0,0,0.25);overflow:hidden;";

  // Title bar
  const titleBar = doc.createElement("div");
  titleBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd;flex-shrink:0;";
  const title = doc.createElement("h2");
  title.style.cssText = "margin:0;font-size:15px;font-weight:600;";
  title.textContent = "声纹识别接口标准";
  titleBar.appendChild(title);
  const closeBtn = doc.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText = "background:none;border:none;font-size:18px;cursor:pointer;color:#666;padding:0 4px;";
  closeBtn.addEventListener("click", () => backdrop.remove());
  titleBar.appendChild(closeBtn);
  modal.appendChild(titleBar);

  const body = doc.createElement("div");
  body.style.cssText = "flex:1;overflow-y:auto;padding:12px 16px;font-size:12px;line-height:1.6;";

  const docs = `
<h3 style="margin:0 0 8px 0;">1. 声纹注册</h3>
<pre style="background:#1e1e1e;color:#d4d4d4;padding:8px;border-radius:4px;font-size:11px;overflow-x:auto;">POST /v1/speaker/enroll?name={姓名}&amp;audio_path={音频绝对路径}</pre>
<p style="font-size:11px;color:#666;">用于注册说话人的声纹样本。建议使用 3-10 秒的清晰单人语音片段。</p>
<table style="width:100%;border-collapse:collapse;font-size:11px;margin:6px 0;">
<tr style="background:#f5f5f5;"><td style="padding:4px 8px;border:1px solid #ddd;font-weight:600;">参数</td><td style="padding:4px 8px;border:1px solid #ddd;font-weight:600;">必填</td><td style="padding:4px 8px;border:1px solid #ddd;font-weight:600;">说明</td></tr>
<tr><td style="padding:4px 8px;border:1px solid #ddd;">name</td><td style="padding:4px 8px;border:1px solid #ddd;">是</td><td style="padding:4px 8px;border:1px solid #ddd;">说话人姓名</td></tr>
<tr><td style="padding:4px 8px;border:1px solid #ddd;">audio_path</td><td style="padding:4px 8px;border:1px solid #ddd;">是</td><td style="padding:4px 8px;border:1px solid #ddd;">声纹样本音频的绝对路径 (wav/mp3/m4a)</td></tr>
</table>
<p style="font-size:11px;color:#666;">返回: <code>{"ok": true, "name": "张三", "samples": 1}</code></p>

<h3 style="margin:16px 0 8px 0;">2. 说话人识别</h3>
<pre style="background:#1e1e1e;color:#d4d4d4;padding:8px;border-radius:4px;font-size:11px;overflow-x:auto;">POST /v1/speaker/identify
Content-Type: application/json

Body:
{
  "audio_file": "/path/to/recording.mp3",
  "speaker_segments": [
    {"speaker_id": "speaker_1", "starts": [0.5, 10.2], "ends": [3.0, 15.5]},
    {"speaker_id": "speaker_2", "starts": [2.0], "ends": [8.0]}
  ],
  "voiceprint_library": [
    {"name": "张三", "audio_path": "/path/to/zhangsan.wav"},
    {"name": "李四", "audio_path": "/path/to/lisi.wav"}
  ]
}</pre>
<p style="font-size:11px;color:#666;">对音频中不同说话人的片段进行声纹比对。服务端用 ffmpeg 切音频 → CAM++ 提取 192 维声纹向量 → 余弦相似度匹配 → 返回人名映射。</p>
<p style="font-size:11px;color:#666;">返回: <code>{"labels": {"speaker_1": "张三", "speaker_2": "未知说话人"}}</code></p>

<h3 style="margin:16px 0 8px 0;">3. 列出已注册说话人</h3>
<pre style="background:#1e1e1e;color:#d4d4d4;padding:8px;border-radius:4px;font-size:11px;overflow-x:auto;">GET /v1/speaker/list
→ {"speakers": ["张三", "李四"]}</pre>

<h3 style="margin:16px 0 8px 0;">4. 删除说话人</h3>
<pre style="background:#1e1e1e;color:#d4d4d4;padding:8px;border-radius:4px;font-size:11px;overflow-x:auto;">POST /v1/speaker/delete?name={姓名}</pre>

<h3 style="margin:16px 0 8px 0;">处理流程</h3>
<pre style="background:#f5f5f5;color:#333;padding:8px;border-radius:4px;font-size:11px;overflow-x:auto;">原始音频 → ASR转写(带说话人分离) → speaker分段
    ↓
按speaker分组 → ffmpeg剪切+拼接 → 提取声纹特征(CAM++)
    ↓
与声纹库逐一比对(余弦相似度) → 最高分≥0.55 → 赋予姓名
    ↓
更新逐字稿中的说话人标签</pre>

<h3 style="margin:16px 0 8px 0;">支持模型</h3>
<table style="width:100%;border-collapse:collapse;font-size:11px;margin:6px 0;">
<tr style="background:#f5f5f5;"><td style="padding:4px 8px;border:1px solid #ddd;font-weight:600;">模型</td><td style="padding:4px 8px;border:1px solid #ddd;font-weight:600;">model key</td><td style="padding:4px 8px;border:1px solid #ddd;font-weight:600;">说明</td></tr>
<tr><td style="padding:4px 8px;border:1px solid #ddd;">CAM++</td><td style="padding:4px 8px;border:1px solid #ddd;">CAMPPlus</td><td style="padding:4px 8px;border:1px solid #ddd;">达摩院，192维，中文优化，阈值 0.55</td></tr>
<tr><td style="padding:4px 8px;border:1px solid #ddd;">ERes2NetV2</td><td style="padding:4px 8px;border:1px solid #ddd;">iic/speech_eres2netv2_sv_zh-cn_16k-common</td><td style="padding:4px 8px;border:1px solid #ddd;">更强，512维，ModelScope下载，阈值 0.60</td></tr>
</table>

<p style="font-size:11px;color:#999;margin-top:12px;">启动服务: <code>cd ~/Desktop/funasr &amp;&amp; python voiceprint_api.py</code> (默认端口 8100)</p>
`;

  body.innerHTML = docs;
  modal.appendChild(body);

  const footer = doc.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;padding:8px 16px;border-top:1px solid #ddd;flex-shrink:0;";
  const okBtn = doc.createElement("button");
  okBtn.textContent = "关闭";
  okBtn.style.cssText = "padding:6px 18px;background:#268BD2;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:13px;";
  okBtn.addEventListener("click", () => backdrop.remove());
  footer.appendChild(okBtn);
  modal.appendChild(footer);

  backdrop.appendChild(modal);
  const root = doc.getElementById("sncg-root");
  if (root) root.appendChild(backdrop);
}

function showAlert(msg: string): void {
  try { Zotero.logError(`SNCG: ${msg}`); } catch { /* */ }
  try {
    if (typeof (Services as any) !== "undefined") {
      (Services as any).prompt.alert(null, "SonicNoteGeek", msg);
    }
  } catch { /* */ }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function destroyPaneSection(): void {}
