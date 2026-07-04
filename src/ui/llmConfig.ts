import type { LLMConfig, LLMModelEntry } from "../types";
import { getLLMModels, getActiveLLMModelId, setActiveLLMModelId } from "../utils/storage";

export function getActiveLLMConfig(): LLMConfig | null {
  const models = getLLMModels();
  const activeId = getActiveLLMModelId();
  const model = models.find((m) => m.id === activeId);
  if (!model) return null;

  return {
    provider: model.provider,
    apiFormat: model.apiFormat,
    apiKey: model.apiKey,
    apiUrl: model.apiUrl,
    model: model.model,
    maxTokens: model.maxTokens || 4096,
    temperature: model.temperature ?? 0.7,
  };
}

export function createLLMConfigSection(
  parent: HTMLElement,
  onChange?: (config: LLMConfig | null) => void,
): void {
  const container = document.createElement("div");
  container.className = "sonicnotegeek-config-section";

  const title = document.createElement("h3");
  title.textContent = "LLM 模型配置";
  container.appendChild(title);

  const models = getLLMModels();
  const activeId = getActiveLLMModelId();

  if (models.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.style.cssText = "color:var(--fill-secondary);font-size:12px;";
    emptyMsg.textContent = "尚未配置 LLM 模型。请在首选项中添加 LLM 模型。";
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
      setActiveLLMModelId(select.value);
      onChange?.(getActiveLLMConfig());
    });
    container.appendChild(select);

    const activeModel = models.find((m) => m.id === activeId);
    if (activeModel) {
      const info = document.createElement("p");
      info.style.cssText = "font-size:12px;color:var(--fill-secondary);";
      info.textContent = `提供商: ${activeModel.provider} | 模型: ${activeModel.model}`;
      container.appendChild(info);
    }
  }

  parent.appendChild(container);
}
