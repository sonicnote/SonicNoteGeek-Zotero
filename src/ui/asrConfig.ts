import type { ASRConfig, ASRModelEntry } from "../types";
import { getASRModels, getActiveASRModelId, setActiveASRModelId } from "../utils/storage";

export function getActiveASRConfig(): ASRConfig | null {
  const models = getASRModels();
  const activeId = getActiveASRModelId();
  const model = models.find((m) => m.id === activeId);
  if (!model) return null;

  return {
    protocol: model.protocol,
    apiKey: model.apiKey,
    secretKey: model.secretKey,
    apiUrl: model.apiUrl,
    resourceId: model.resourceId,
    appId: model.appId,
    model: model.model,
    localEndpoint: model.localEndpoint,
    language: model.language,
    enableSpeakerDiarization: model.enableSpeakerDiarization,
  };
}

export function createASRConfigSection(
  parent: HTMLElement,
  onChange?: (config: ASRConfig | null) => void,
): void {
  const container = document.createElement("div");
  container.className = "sonicnotegeek-config-section";

  const title = document.createElement("h3");
  title.textContent = "ASR 引擎配置";
  container.appendChild(title);

  const models = getASRModels();
  const activeId = getActiveASRModelId();

  if (models.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.style.cssText = "color:var(--fill-secondary);font-size:12px;";
    emptyMsg.textContent = "尚未配置 ASR 模型。请在首选项中添加 ASR 模型。";
    container.appendChild(emptyMsg);
  } else {
    const select = document.createElement("select");
    select.style.cssText = "width:100%;padding:4px;margin:4px 0;";
    for (const model of models) {
      const opt = document.createElement("option");
      opt.value = model.id;
      opt.textContent = model.displayName || model.id;
      if (model.id === activeId) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener("change", () => {
      setActiveASRModelId(select.value);
      onChange?.(getActiveASRConfig());
    });
    container.appendChild(select);

    const activeModel = models.find((m) => m.id === activeId);
    if (activeModel) {
      const info = document.createElement("p");
      info.style.cssText = "font-size:12px;color:var(--fill-secondary);";
      info.textContent = `协议: ${activeModel.protocol} | 语言: ${activeModel.language}`;
      container.appendChild(info);
    }
  }

  parent.appendChild(container);
}
