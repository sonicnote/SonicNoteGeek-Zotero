export interface ProgressState {
  stage: number;       // 0=下载, 1=转写, 2=总结, 3=写入
  label: string;
}

const STAGE_LABELS = [
  "正在下载音频...",
  "正在语音转写...",
  "正在生成总结...",
  "正在写入笔记...",
];

export function createProgressPanel(parent: HTMLElement): {
  update: (stage: number, label?: string) => void;
  destroy: () => void;
} {
  const container = document.createElement("div");
  container.className = "sonicnotegeek-progress";
  container.innerHTML = `
    <div class="sonicnotegeek-progress-stages">
      ${STAGE_LABELS.map((label, i) => `
        <div class="sonicnotegeek-progress-stage" data-stage="${i}">
          <span class="sonicnotegeek-stage-icon">○</span>
          <span class="sonicnotegeek-stage-label">${label}</span>
        </div>
      `).join("")}
    </div>
    <div class="sonicnotegeek-progress-bar" style="margin-top:8px;height:4px;background:var(--fill-tertiary);border-radius:2px;">
      <div class="sonicnotegeek-progress-fill" style="height:100%;width:0%;background:var(--accent-blue);border-radius:2px;transition:width 0.3s;"></div>
    </div>
  `;
  parent.appendChild(container);

  const stages = container.querySelectorAll(".sonicnotegeek-progress-stage");
  const fill = container.querySelector(".sonicnotegeek-progress-fill") as HTMLElement;

  function update(stage: number, label?: string): void {
    stages.forEach((el, i) => {
      const icon = el.querySelector(".sonicnotegeek-stage-icon") as HTMLElement;
      if (i < stage) {
        icon.textContent = "●";
        icon.style.color = "var(--accent-green)";
        el.classList.add("done");
      } else if (i === stage) {
        icon.textContent = "◉";
        icon.style.color = "var(--accent-blue)";
        el.classList.add("active");
      } else {
        icon.textContent = "○";
        icon.style.color = "var(--fill-secondary)";
        el.classList.remove("done", "active");
      }
    });

    if (label) {
      const activeStage = stages[stage];
      if (activeStage) {
        const labelEl = activeStage.querySelector(".sonicnotegeek-stage-label") as HTMLElement;
        if (labelEl) labelEl.textContent = label;
      }
    }

    if (fill) {
      fill.style.width = `${Math.min(100, ((stage + 0.5) / STAGE_LABELS.length) * 100)}%`;
    }
  }

  function destroy(): void {
    container.remove();
  }

  return { update, destroy };
}
