import type { TemplateType, TranscriptionTask } from "../types";
import { getSelectedItems, findAllAudioSources, AudioAttachment } from "../utils/attachment";
import { getActiveASRConfig, createASRConfigSection } from "./asrConfig";
import { getActiveLLMConfig, createLLMConfigSection } from "./llmConfig";
import { createTemplatePicker } from "./templatePicker";
import { createProgressPanel } from "./progressPanel";
import { generateNoteContent, createNoteForItem } from "../utils/output";
import { AudioProcessor } from "../core/processor";
import { getSpeakerDiarizationConfig, getHotWords, getVoiceprintLibrary } from "../utils/storage";

let processor: AudioProcessor | null = null;
let currentTemplate: TemplateType = "general";
let currentAudio: AudioAttachment | null = null;
let currentParentItemId: number | null = null;

export function showMainDialog(): void {
  try {
    const items = getSelectedItems();
    const audioAttachments: AudioAttachment[] = [];
    let sourceTitle = "";

    if (items.length > 0) {
      currentParentItemId = items[0].id;
      sourceTitle = String(items[0].getField("title") || "");
      for (const item of items) {
        audioAttachments.push(...findAllAudioSources(item));
      }
    }

    const dialog = new ztoolkit.Dialog(1, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      attributes: { class: "sonicnotegeek-dialog-container" },
      children: [
        {
          tag: "h2",
          namespace: "html",
          properties: { innerText: "音频转写与智能总结" },
        },
        {
          tag: "div",
          namespace: "html",
          id: "sonicnotegeek-source-section",
          children: [],
        },
        {
          tag: "div",
          namespace: "html",
          id: "sonicnotegeek-audio-section",
          children: [],
        },
        {
          tag: "div",
          namespace: "html",
          id: "sonicnotegeek-config-section",
          children: [],
        },
        {
          tag: "div",
          namespace: "html",
          id: "sonicnotegeek-template-section",
          children: [],
        },
        {
          tag: "div",
          namespace: "html",
          id: "sonicnotegeek-progress-section",
          children: [],
        },
      ],
    })
    .addButton("开始转写", "start")
    .addButton("取消", "cancel")
    .addButton("刷新", "refresh")
    .setDialogData({
      loadCallback: () => {
        renderSourceInfo(dialog, items, audioAttachments);
        renderAudioSection(dialog, audioAttachments);
        initConfigUI(dialog);
        bindDialogButtons(dialog, audioAttachments);
      },
    });

    dialog.open("SonicNoteGeek — 音频转写与智能总结");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    (Services as any).prompt.alert(null, "SNCG Error", msg);
    Zotero.logError(`SonicNoteGeek: showMainDialog ERROR - ${e}`);
  }
}

function renderSourceInfo(dialog: any, items: Zotero.Item[], audioAttachments: AudioAttachment[]): void {
  const doc = dialog.window.document;
  const section = doc.getElementById("sonicnotegeek-source-section");
  if (!section) return;

  let html = `<div class="sonicnotegeek-config-section">`;
  if (items.length === 0) {
    html += `<h3>📄 来源条目</h3>
      <p style="color:var(--fill-secondary);font-size:12px;">
        未选择条目。请先在 Zotero 中选中包含笔记（含 audio_url 字段）的条目。
      </p>`;
  } else {
    const sourceTitle = String(items[0].getField("title") || "无标题");
    html += `<h3>📄 来源条目</h3>
      <p style="font-size:13px;"><strong>${sourceTitle}</strong></p>`;
    if (audioAttachments.length === 0) {
      html += `<p style="color:var(--fill-secondary);font-size:12px;">
        ⚠️ 未从笔记中检测到 audio_url。请确保该条目的子笔记中含有 <code>audio_url: "https://...mp3"</code> 字段。
      </p>`;
    }
  }
  html += `</div>`;
  section.innerHTML = html;
}

function renderAudioSection(dialog: any, audioAttachments: AudioAttachment[]): void {
  const doc = dialog.window.document;
  const section = doc.getElementById("sonicnotegeek-audio-section");
  if (!section) return;

  if (audioAttachments.length === 0) {
    section.innerHTML = "";
    return;
  }

  currentAudio = audioAttachments[0];

  const options = audioAttachments.map((a, i) => {
    const tag = a.sourceNote ? `[笔记] ` : "[附件] ";
    return `<option value="${i}"${i === 0 ? " selected" : ""}>${tag}${a.title}${a.filename ? ` (${a.filename})` : ""}</option>`;
  }).join("");

  section.innerHTML = `
    <div class="sonicnotegeek-config-section">
      <h3>🎵 选择音频</h3>
      <p style="color:var(--fill-secondary);font-size:11px;margin-bottom:4px;">
        检测到 ${audioAttachments.length} 个音频来源
      </p>
      <select id="sonicnotegeek-audio-select" style="width:100%;padding:4px;">
        ${options}
      </select>
    </div>
  `;

  const select = section.querySelector("#sonicnotegeek-audio-select");
  if (select) {
    select.addEventListener("change", () => {
      const idx = parseInt((select as HTMLSelectElement).value);
      currentAudio = audioAttachments[idx] || null;
    });
  }
}

function initConfigUI(dialog: any): void {
  const doc = dialog.window.document;
  const configSection = doc.getElementById("sonicnotegeek-config-section");
  const templateSection = doc.getElementById("sonicnotegeek-template-section");

  if (configSection) {
    createASRConfigSection(configSection);
    createLLMConfigSection(configSection);
  }

  if (templateSection) {
    createTemplatePicker(templateSection, (type) => {
      currentTemplate = type;
    }, currentTemplate);
  }
}

function bindDialogButtons(dialog: any, audioAttachments: AudioAttachment[]): void {
  const doc = dialog.window.document;
  const startBtn = doc.getElementById("start");
  const cancelBtn = doc.getElementById("cancel");
  const refreshBtn = doc.getElementById("refresh");

  if (cancelBtn) cancelBtn.addEventListener("click", () => dialog.window.close());
  if (refreshBtn) {
    refreshBtn.addEventListener("click", () => {
      dialog.window.close();
      showMainDialog();
    });
  }

  if (startBtn) {
    startBtn.addEventListener("click", async () => {
      await runProcessing(dialog, audioAttachments);
    });
  }
}

async function runProcessing(dialog: any, audioAttachments: AudioAttachment[]): Promise<void> {
  const asrConfig = getActiveASRConfig();
  const llmConfig = getActiveLLMConfig();
  const speakerConfig = getSpeakerDiarizationConfig();
  const hotWords = getHotWords();
  const voiceprintLibrary = getVoiceprintLibrary();

  if (!asrConfig) {
    alert("请先配置 ASR 模型。在首选项中添加至少一个 ASR 引擎。");
    return;
  }
  if (!llmConfig) {
    alert("请先配置 LLM 模型。在首选项中添加至少一个 LLM 模型。");
    return;
  }
  if (!currentAudio && audioAttachments.length > 0) {
    currentAudio = audioAttachments[0];
  }
  if (!currentAudio) {
    alert("未找到音频来源。请确保条目的笔记中含有 audio_url 字段。");
    return;
  }

  const audioUrl = currentAudio!.url || currentAudio!.localPath;
  const task: TranscriptionTask = {
    id: crypto.randomUUID(),
    mp3Urls: [audioUrl],
    asrConfig,
    speakerConfig,
    llmConfig,
    template: currentTemplate,
    hotWords,
    voiceprintLibrary,
    createdAt: Date.now(),
  };

  const doc = dialog.window.document;
  const buttons = doc.querySelectorAll("button");
  buttons.forEach((b: HTMLButtonElement) => { b.disabled = true; });

  const progressSection = doc.getElementById("sonicnotegeek-progress-section");
  let progress: ReturnType<typeof createProgressPanel> | null = null;
  if (progressSection) {
    progressSection.innerHTML = "";
    progress = createProgressPanel(progressSection);
  }

  let sourceTitle = "音频转写总结";
  if (currentParentItemId) {
    try {
      const parentItem = Zotero.Items.get(currentParentItemId);
      if (parentItem) {
        sourceTitle = String(parentItem.getField("title") || sourceTitle);
      }
    } catch { /* ignore */ }
  }

  try {
    processor = new AudioProcessor();

    const resultContent = await processor.process(
      task, sourceTitle,
      (stage, label) => progress?.update(stage, label),
      asrConfig.model || "",
    );

    if (currentParentItemId) {
      const parentItem = Zotero.Items.get(currentParentItemId);
      if (parentItem) {
        const noteTitle = `${sourceTitle} - 转录总结`;
        await createNoteForItem(parentItem, resultContent, noteTitle);
      }
    }

    progress?.update(3, "完成！");
    setTimeout(() => {
      alert("转写总结完成！已创建笔记子条目。");
      dialog.window.close();
    }, 500);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (progressSection) progressSection.innerHTML = `<p style="color:red;">处理失败: ${msg}</p>`;
    alert(`处理失败: ${msg}`);
  } finally {
    buttons.forEach((b: HTMLButtonElement) => { b.disabled = false; });
  }
}
