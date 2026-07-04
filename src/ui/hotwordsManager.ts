import type { HotWord } from "../types";
import { getHotWords, setHotWords } from "../utils/storage";

export function createHotwordsSection(parent: HTMLElement): void {
  const container = document.createElement("div");
  container.className = "sonicnotegeek-config-section";

  const title = document.createElement("h3");
  title.textContent = "热词管理";
  container.appendChild(title);

  const words = getHotWords();

  const textarea = document.createElement("textarea");
  textarea.style.cssText = "width:100%;height:80px;font-size:12px;margin:4px 0;";
  textarea.placeholder = "每行一个热词\n词语|权重(1-10)\n示例: 人工智能|8";
  textarea.value = words.map((w) => `${w.word}${w.weight ? `|${w.weight}` : ""}`).join("\n");
  container.appendChild(textarea);

  const saveBtn = document.createElement("button");
  saveBtn.textContent = "保存热词";
  saveBtn.addEventListener("click", () => {
    const lines = textarea.value.split("\n").filter(Boolean);
    const newWords: HotWord[] = lines.map((line) => {
      const parts = line.split("|");
      return {
        word: parts[0].trim(),
        weight: parts[1] ? parseInt(parts[1]) : 5,
      };
    });
    setHotWords(newWords);
  });
  container.appendChild(saveBtn);

  parent.appendChild(container);
}
