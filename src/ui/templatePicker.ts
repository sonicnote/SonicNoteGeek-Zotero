import type { TemplateType, SummaryTemplate } from "../types";
import { getTemplate, FEATURED_TEMPLATES, BUILTIN_TEMPLATES } from "../core/templates";

export function createTemplatePicker(
  parent: HTMLElement,
  onSelect: (type: TemplateType) => void,
  selectedType?: TemplateType,
): void {
  const container = document.createElement("div");
  container.className = "sonicnotegeek-config-section";

  const title = document.createElement("h3");
  title.textContent = "选择总结模板";
  container.appendChild(title);

  const grid = document.createElement("div");
  grid.className = "sonicnotegeek-template-grid";

  // Show featured templates first, then all builtin
  const featured = FEATURED_TEMPLATES.map((t) => BUILTIN_TEMPLATES[t as keyof typeof BUILTIN_TEMPLATES]).filter(Boolean);
  const others = Object.values(BUILTIN_TEMPLATES).filter((t) => !FEATURED_TEMPLATES.includes(t.type));

  function renderCard(template: SummaryTemplate): HTMLElement {
    const card = document.createElement("div");
    card.className = `sonicnotegeek-template-card${template.type === selectedType ? " selected" : ""}`;
    card.innerHTML = `
      <h4>${template.name}</h4>
      <p>${template.description}</p>
    `;
    card.addEventListener("click", () => {
      grid.querySelectorAll(".sonicnotegeek-template-card").forEach((c) => c.classList.remove("selected"));
      card.classList.add("selected");
      onSelect(template.type);
    });
    return card;
  }

  if (featured.length > 0) {
    const featuredLabel = document.createElement("p");
    featuredLabel.style.cssText = "font-size:12px;color:var(--fill-secondary);margin:8px 0 4px;grid-column:1/-1;";
    featuredLabel.textContent = "常用模板";
    grid.appendChild(featuredLabel);
    for (const t of featured) {
      grid.appendChild(renderCard(t));
    }
  }

  if (others.length > 0) {
    const othersLabel = document.createElement("p");
    othersLabel.style.cssText = "font-size:12px;color:var(--fill-secondary);margin:8px 0 4px;grid-column:1/-1;";
    othersLabel.textContent = "更多模板";
    grid.appendChild(othersLabel);
    for (const t of others) {
      grid.appendChild(renderCard(t));
    }
  }

  container.appendChild(grid);
  parent.appendChild(container);
}
