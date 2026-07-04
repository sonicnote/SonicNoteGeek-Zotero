import type { ASRModelEntry, LLMModelEntry, HotWord, VoiceprintEntry, SummaryTemplate, SpeakerDiarizationConfig } from "../types";

const PREFS_PREFIX = "extensions.zotero.sonicnotegeek";

function prefsKey(key: string): string {
  return `${PREFS_PREFIX}.${key}`;
}

export function getPref(key: string): string {
  return Zotero.Prefs.get(prefsKey(key), true) as string;
}

export function setPref(key: string, value: string): void {
  Zotero.Prefs.set(prefsKey(key), value, true);
}

// ========== Typed getters/setters ==========

export function getASRModels(): ASRModelEntry[] {
  try {
    return JSON.parse(getPref("asrModels") || "[]");
  } catch {
    return [];
  }
}

export function setASRModels(models: ASRModelEntry[]): void {
  setPref("asrModels", JSON.stringify(models));
}

export function getActiveASRModelId(): string {
  return getPref("activeAsrModelId") || "";
}

export function setActiveASRModelId(id: string): void {
  setPref("activeAsrModelId", id);
}

export function getLLMModels(): LLMModelEntry[] {
  try {
    return JSON.parse(getPref("llmModels") || "[]");
  } catch {
    return [];
  }
}

export function setLLMModels(models: LLMModelEntry[]): void {
  setPref("llmModels", JSON.stringify(models));
}

export function getActiveLLMModelId(): string {
  return getPref("activeLlmModelId") || "";
}

export function setActiveLLMModelId(id: string): void {
  setPref("activeLlmModelId", id);
}

export function getHotWords(): HotWord[] {
  try {
    return JSON.parse(getPref("hotWords") || "[]");
  } catch {
    return [];
  }
}

export function setHotWords(words: HotWord[]): void {
  setPref("hotWords", JSON.stringify(words));
}

export function getVoiceprintLibrary(): VoiceprintEntry[] {
  try {
    return JSON.parse(getPref("voiceprintLibrary") || "[]");
  } catch {
    return [];
  }
}

export function setVoiceprintLibrary(entries: VoiceprintEntry[]): void {
  setPref("voiceprintLibrary", JSON.stringify(entries));
}

export function getCustomTemplates(): SummaryTemplate[] {
  try {
    return JSON.parse(getPref("customTemplates") || "[]");
  } catch {
    return [];
  }
}

export function setCustomTemplates(templates: SummaryTemplate[]): void {
  setPref("customTemplates", JSON.stringify(templates));
}

export function getSpeakerDiarizationConfig(): SpeakerDiarizationConfig {
  try {
    return JSON.parse(getPref("speakerDiarization"));
  } catch {
    return {
      enabled: true,
      modelType: "builtin",
      autoVoiceprint: false,
      minSpeakers: 1,
      maxSpeakers: 4,
    };
  }
}

export function setSpeakerDiarizationConfig(config: SpeakerDiarizationConfig): void {
  setPref("speakerDiarization", JSON.stringify(config));
}
