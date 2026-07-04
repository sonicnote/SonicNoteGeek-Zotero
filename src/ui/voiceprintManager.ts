import type { VoiceprintEntry } from "../types";
import { getVoiceprintLibrary, setVoiceprintLibrary } from "../utils/storage";

export function createVoiceprintSection(parent: HTMLElement): void {
  const container = document.createElement("div");
  container.className = "sonicnotegeek-config-section";

  const title = document.createElement("h3");
  title.textContent = "声纹库";
  container.appendChild(title);

  const entries = getVoiceprintLibrary();

  const list = document.createElement("div");
  list.style.cssText = "margin:4px 0;max-height:120px;overflow-y:auto;";

  function renderList(): void {
    list.innerHTML = "";
    if (entries.length === 0) {
      list.innerHTML = "<p style='font-size:12px;color:var(--fill-secondary);'>暂无注册说话人</p>";
    } else {
      for (const entry of entries) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:4px;border-bottom:1px solid var(--fill-tertiary);";
        row.innerHTML = `
          <span>${entry.name}</span>
          <span style="font-size:12px;color:var(--fill-secondary);">${entry.audioSamplePath || "无样本"}</span>
        `;
        const delBtn = document.createElement("button");
        delBtn.textContent = "删除";
        delBtn.style.cssText = "font-size:11px;padding:1px 6px;";
        delBtn.addEventListener("click", () => {
          const idx = entries.indexOf(entry);
          if (idx >= 0) entries.splice(idx, 1);
          setVoiceprintLibrary(entries);
          renderList();
        });
        row.appendChild(delBtn);
        list.appendChild(row);
      }
    }
  }
  renderList();

  container.appendChild(list);

  // Add new entry
  const addRow = document.createElement("div");
  addRow.style.cssText = "display:flex;gap:4px;margin-top:8px;";
  const nameInput = document.createElement("input");
  nameInput.placeholder = "说话人姓名";
  nameInput.style.cssText = "flex:1;padding:2px 4px;";
  const pathInput = document.createElement("input");
  pathInput.placeholder = "声纹样本路径";
  pathInput.style.cssText = "flex:2;padding:2px 4px;";
  const addBtn = document.createElement("button");
  addBtn.textContent = "添加";
  addBtn.addEventListener("click", () => {
    const name = nameInput.value.trim();
    if (!name) return;
    entries.push({
      id: crypto.randomUUID(),
      name,
      audioSamplePath: pathInput.value.trim() || undefined,
    });
    setVoiceprintLibrary(entries);
    nameInput.value = "";
    pathInput.value = "";
    renderList();
  });
  addRow.appendChild(nameInput);
  addRow.appendChild(pathInput);
  addRow.appendChild(addBtn);
  container.appendChild(addRow);

  parent.appendChild(container);
}
