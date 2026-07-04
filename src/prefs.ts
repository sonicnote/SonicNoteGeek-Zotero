// Preferences page script — runs in Zotero preferences sandbox
const PREFIX = "extensions.zotero.sonicnotegeek";

function get(k: string): string {
  return Zotero.Prefs.get(`${PREFIX}.${k}`, true) as string;
}
function set(k: string, v: string): void {
  Zotero.Prefs.set(`${PREFIX}.${k}`, v, true);
}

// ── ASR Presets ──────────────────────────────────────────
const ASR_PRESETS: Record<string, { protocol: string; name: string; desc: string }> = {
  openai:       { protocol: "openai-whisper",  name: "OpenAI",           desc: "POST /v1/audio/transcriptions" },
  volcengine:   { protocol: "volcengine",      name: "火山引擎",          desc: "BigModel Async 2.0（Submit/Poll）" },
  aliyun:       { protocol: "aliyun-dashscope",name: "阿里云",            desc: "DashScope 语音识别" },
  xunfei:       { protocol: "xunfei",          name: "讯飞",             desc: "讯飞语音听写" },
  tencent:      { protocol: "tencent",         name: "腾讯云",            desc: "腾讯云 ASR" },
  baidu:        { protocol: "baidu",           name: "百度",             desc: "百度语音识别" },
  huawei:       { protocol: "huawei",          name: "华为",             desc: "华为云 ASR" },
  "local-openai":{ protocol: "local-openai",    name: "本地OpenAI兼容",    desc: "自建服务（FunASR/Whisper），multipart/form-data" },
};

// ── LLM Providers ────────────────────────────────────────
const LLM_PROVIDERS: Record<string, string> = {
  anthropic: "Anthropic", openai: "OpenAI", zhipu: "智谱(Zhipu/GLM)",
  deepseek: "DeepSeek", minimax: "MiniMax", google: "Google Gemini",
  aliyun: "阿里通义", baidu: "百度文心", bytedance: "字节豆包",
  tencent: "腾讯混元", huawei: "华为盘古", moonshot: "Moonshot(Kimi)",
  xunfei: "讯飞星火", mistral: "Mistral", meta: "Meta Llama", custom: "自定义",
};

// ══════════════════════════════════════════════════════════
// Main
// ══════════════════════════════════════════════════════════
function init(): void {
  document.title = "SonicNoteGeek 设置";
  const body = document.body;
  body.innerHTML = "";
  body.style.cssText = "font-family:-apple-system,sans-serif;font-size:13px;color:var(--fill-primary);padding:16px;";

  const h1 = document.createElement("h1");
  h1.textContent = "SonicNoteGeek 设置";
  h1.style.margin = "0 0 16px 0";
  body.appendChild(h1);

  // Tab bar
  const tabBar = document.createElement("div");
  tabBar.style.cssText = "display:flex;gap:0;margin-bottom:16px;border-bottom:1px solid var(--fill-secondary);";
  const tabs = ["ASR 引擎", "LLM 模型", "热词管理", "声纹识别"];
  const panels: HTMLElement[] = [];

  tabs.forEach((label, i) => {
    const tab = document.createElement("button");
    tab.textContent = label;
    tab.style.cssText = `padding:8px 16px;border:none;background:${i===0?"var(--fill-secondary)":"transparent"};cursor:pointer;font-size:13px;color:var(--fill-primary);border-radius:6px 6px 0 0;`;
    tab.addEventListener("click", () => {
      tabBar.querySelectorAll("button").forEach(b => (b.style.background = "transparent"));
      tab.style.background = "var(--fill-secondary)";
      panels.forEach(p => (p.style.display = "none"));
      panels[i].style.display = "";
    });
    tabBar.appendChild(tab);
  });
  body.appendChild(tabBar);

  // Panels
  panels.push(buildASRPanel());
  panels.push(buildLLMPanel());
  panels.push(buildHotwordsPanel());
  panels.push(buildVoiceprintPanel());
  panels.forEach((p, i) => { if (i > 0) p.style.display = "none"; body.appendChild(p); });
}

// ══════════════════════════════════════════════════════════
// 1. ASR Panel
// ══════════════════════════════════════════════════════════
function buildASRPanel(): HTMLElement {
  const panel = document.createElement("div");

  const table = document.createElement("table");
  table.style.cssText = "width:100%;border-collapse:collapse;";
  table.innerHTML = `<thead><tr style="text-align:left;border-bottom:1px solid var(--fill-secondary);">
    <th style="padding:6px;">名称</th><th style="padding:6px;">协议</th><th style="padding:6px;">API Key</th><th style="padding:6px;">模型</th><th style="padding:6px;">操作</th></tr></thead>`;
  const tbody = document.createElement("tbody");
  table.appendChild(tbody);
  panel.appendChild(table);

  const addBtn = document.createElement("button");
  addBtn.textContent = "+ 添加 ASR 模型";
  addBtn.style.cssText = "margin-top:8px;padding:6px 12px;cursor:pointer;";
  addBtn.addEventListener("click", () => showASREditor(null, () => renderASRTable(tbody)));
  panel.appendChild(addBtn);

  renderASRTable(tbody);
  return panel;
}

// ══════════════════════════════════════════════════════════
// 2. LLM Panel
// ══════════════════════════════════════════════════════════
function buildLLMPanel(): HTMLElement {
  const panel = document.createElement("div");

  const table = document.createElement("table");
  table.style.cssText = "width:100%;border-collapse:collapse;";
  table.innerHTML = `<thead><tr style="text-align:left;border-bottom:1px solid var(--fill-secondary);">
    <th style="padding:6px;">名称</th><th style="padding:6px;">提供商</th><th style="padding:6px;">模型</th><th style="padding:6px;">API Key</th><th style="padding:6px;">操作</th></tr></thead>`;
  const tbody = document.createElement("tbody");
  table.appendChild(tbody);
  panel.appendChild(table);

  const addBtn = document.createElement("button");
  addBtn.textContent = "+ 添加 LLM 模型";
  addBtn.style.cssText = "margin-top:8px;padding:6px 12px;cursor:pointer;";
  addBtn.addEventListener("click", () => showLLMEditor(null, () => renderLLMTable(tbody)));
  panel.appendChild(addBtn);

  renderLLMTable(tbody);
  return panel;
}

// ══════════════════════════════════════════════════════════
// 3. Hotwords Panel
// ══════════════════════════════════════════════════════════
function buildHotwordsPanel(): HTMLElement {
  const panel = document.createElement("div");

  // Industry category
  const catLabel = document.createElement("label");
  catLabel.textContent = "行业偏好：";
  catLabel.style.cssText = "font-weight:600;display:block;margin-bottom:4px;";
  panel.appendChild(catLabel);

  const categories = ["不限","信息技术","金融法律","医疗健康","教育研究","电商零售","制造业","能源环保","交通物流","文化传媒","政府公共","农业"];
  const catSelect = document.createElement("select");
  catSelect.style.cssText = "width:200px;padding:4px;margin-bottom:12px;";
  categories.forEach(c => { const o = document.createElement("option"); o.textContent = c; catSelect.appendChild(o); });
  try { catSelect.value = get("industryCategory") || "不限"; } catch { /* */ }
  catSelect.addEventListener("change", () => set("industryCategory", catSelect.value));
  panel.appendChild(catSelect);

  // Word tags
  const tagLabel = document.createElement("label");
  tagLabel.textContent = "我的词库：";
  tagLabel.style.cssText = "font-weight:600;display:block;margin-bottom:4px;";
  panel.appendChild(tagLabel);

  const tagContainer = document.createElement("div");
  tagContainer.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;min-height:32px;padding:8px;border:1px solid var(--fill-secondary);border-radius:6px;";
  panel.appendChild(tagContainer);

  const addRow = document.createElement("div");
  addRow.style.cssText = "display:flex;gap:6px;align-items:center;margin-bottom:8px;";
  const wordInput = document.createElement("input");
  wordInput.placeholder = "词语";
  wordInput.style.cssText = "width:120px;padding:4px;";
  const weightInput = document.createElement("input");
  weightInput.type = "number"; weightInput.min = "1"; weightInput.max = "10"; weightInput.value = "5";
  weightInput.style.cssText = "width:50px;padding:4px;";
  weightInput.title = "权重 1-10";
  const addWordBtn = document.createElement("button");
  addWordBtn.textContent = "添加";
  addWordBtn.style.cssText = "padding:4px 12px;";
  addWordBtn.addEventListener("click", () => {
    const w = wordInput.value.trim();
    if (!w) return;
    const words = getHotwords();
    if (words.find(x => x.word === w)) { alert("已存在"); return; }
    words.push({ word: w, weight: parseInt(weightInput.value) || 5 });
    setHotwords(words);
    renderTags(tagContainer, words);
    wordInput.value = "";
  });
  addRow.appendChild(wordInput);
  addRow.appendChild(weightInput);
  addRow.appendChild(addWordBtn);
  panel.appendChild(addRow);

  renderTags(tagContainer, getHotwords());
  return panel;
}

// ══════════════════════════════════════════════════════════
// 4. Voiceprint Panel
// ══════════════════════════════════════════════════════════
function buildVoiceprintPanel(): HTMLElement {
  const panel = document.createElement("div");

  // Service config
  const svcTitle = document.createElement("h3");
  svcTitle.textContent = "服务配置";
  panel.appendChild(svcTitle);

  const svcRow = document.createElement("div");
  svcRow.style.cssText = "display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap;";
  const urlInput = document.createElement("input");
  urlInput.placeholder = "服务地址（默认 http://localhost:8100）";
  urlInput.style.cssText = "flex:1;min-width:200px;padding:4px;";
  urlInput.value = get("voiceprintEndpoint") || "http://localhost:8100";
  urlInput.addEventListener("change", () => set("voiceprintEndpoint", urlInput.value));
  svcRow.appendChild(urlInput);

  const keyInput = document.createElement("input");
  keyInput.type = "password";
  keyInput.placeholder = "API Key";
  keyInput.style.cssText = "width:150px;padding:4px;";
  keyInput.value = get("voiceprintApiKey") || "";
  keyInput.addEventListener("change", () => set("voiceprintApiKey", keyInput.value));
  svcRow.appendChild(keyInput);

  const testBtn = document.createElement("button");
  testBtn.textContent = "检测服务";
  testBtn.style.cssText = "padding:4px 12px;";
  testBtn.addEventListener("click", async () => {
    testBtn.textContent = "检测中...";
    testBtn.disabled = true;
    try {
      const resp = await fetch(`${urlInput.value}/health`, { method: "GET", signal: (AbortSignal as any).timeout?.(5000) });
      alert(resp.ok ? "✓ CAM++ 服务已连接" : `✗ 未连接 (HTTP ${resp.status})`);
    } catch { alert("✗ 未连接 — 无法访问服务"); }
    testBtn.textContent = "检测服务";
    testBtn.disabled = false;
  });
  svcRow.appendChild(testBtn);
  panel.appendChild(svcRow);

  const docLink = document.createElement("a");
  docLink.textContent = "查看接入文档";
  docLink.style.cssText = "color:#268BD2;cursor:pointer;font-size:12px;display:block;margin-bottom:4px;";
  docLink.addEventListener("click", () => alert("CAM++ API 文档：\n\nPOST /enroll — 注册声纹\nPOST /identify — 识别说话人"));
  panel.appendChild(docLink);

  const autoLabel = document.createElement("label");
  autoLabel.style.cssText = "display:flex;align-items:center;gap:4px;margin-bottom:12px;";
  const autoCb = document.createElement("input");
  autoCb.type = "checkbox";
  autoCb.checked = get("autoVoiceprint") === "true";
  autoCb.addEventListener("change", () => set("autoVoiceprint", String(autoCb.checked)));
  autoLabel.appendChild(autoCb);
  autoLabel.appendChild(document.createTextNode("自动声纹识别（转写时自动调用声纹服务替换说话人姓名）"));
  panel.appendChild(autoLabel);

  // Voiceprint library
  const libTitle = document.createElement("h3");
  libTitle.textContent = "声纹库";
  panel.appendChild(libTitle);

  const libTable = document.createElement("table");
  libTable.style.cssText = "width:100%;border-collapse:collapse;";
  libTable.innerHTML = `<thead><tr style="text-align:left;border-bottom:1px solid var(--fill-secondary);">
    <th style="padding:6px;">姓名</th><th style="padding:6px;">音频样本</th><th style="padding:6px;">操作</th></tr></thead>`;
  const libBody = document.createElement("tbody");
  libTable.appendChild(libBody);
  panel.appendChild(libTable);

  const addVpBtn = document.createElement("button");
  addVpBtn.textContent = "+ 添加声纹";
  addVpBtn.style.cssText = "margin-top:8px;padding:6px 12px;cursor:pointer;margin-right:8px;";
  addVpBtn.addEventListener("click", () => {
    const name = prompt("说话人姓名：");
    if (!name) return;
    const entries = getVoiceprints();
    entries.push({ id: crypto.randomUUID(), name, audioSamplePath: "" });
    setVoiceprints(entries);
    renderVoiceprintTable(libBody, entries);
  });
  panel.appendChild(addVpBtn);

  const compareBtn = document.createElement("button");
  compareBtn.textContent = "一键比对";
  compareBtn.style.cssText = "padding:6px 12px;cursor:pointer;";
  compareBtn.addEventListener("click", () => alert("请先完成转写，然后在逐字稿基础上执行声纹比对。"));
  panel.appendChild(compareBtn);

  renderVoiceprintTable(libBody, getVoiceprints());
  return panel;
}

// ══════════════════════════════════════════════════════════
// ASR Table + Editor
// ══════════════════════════════════════════════════════════

interface ASREntry {
  id: string; preset: string; protocol: string; displayName: string;
  apiKey: string; secretKey: string; apiUrl: string;
  resourceId: string; appId: string; model: string; language: string;
  enableSpeakerDiarization: boolean;
}

function getASREntries(): ASREntry[] {
  try { return JSON.parse(get("asrModels") || "[]"); } catch { return []; }
}
function setASREntries(v: ASREntry[]): void { set("asrModels", JSON.stringify(v)); }

function renderASRTable(tbody: HTMLElement): void {
  tbody.innerHTML = "";
  const models = getASREntries();
  const activeId = get("activeAsrModelId") || "";
  if (models.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="5" style="padding:12px;color:var(--fill-secondary);text-align:center;">暂无 ASR 模型，点击下方添加</td>`;
    tbody.appendChild(tr);
    return;
  }
  models.forEach(m => {
    const tr = document.createElement("tr");
    tr.style.borderBottom = "1px solid var(--fill-secondary)";
    const isActive = m.id === activeId;
    tr.innerHTML = `
      <td style="padding:6px;">${esc(m.displayName||m.id)}${isActive?' <b style="color:#268BD2">[激活]</b>':''}</td>
      <td style="padding:6px;">${esc(m.protocol)}</td>
      <td style="padding:6px;">${m.apiKey?'●●●●'+m.apiKey.slice(-4):'-'}</td>
      <td style="padding:6px;">${esc(m.model||'-')}</td>
      <td style="padding:6px;">
        <button data-act="activate" data-id="${m.id}" style="margin-right:4px;cursor:pointer;">激活</button>
        <button data-act="edit" data-id="${m.id}" style="margin-right:4px;cursor:pointer;">编辑</button>
        <button data-act="delete" data-id="${m.id}" style="cursor:pointer;color:red;">删除</button>
      </td>`;
    tr.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act!;
        const id = btn.dataset.id!;
        if (act === "activate") { set("activeAsrModelId", id); renderASRTable(tbody); }
        else if (act === "edit") { const entry = models.find(x => x.id === id); if (entry) showASREditor(entry, () => renderASRTable(tbody)); }
        else if (act === "delete") { if (confirm("确定删除？")) { setASREntries(models.filter(x => x.id !== id)); renderASRTable(tbody); } }
      });
    });
    tbody.appendChild(tr);
  });
}

function showASREditor(entry: ASREntry | null, onSave: () => void): void {
  const overlay = makeOverlay();
  const modal = document.createElement("div");
  modal.style.cssText = "background:var(--fill-primary-alt);border-radius:8px;padding:20px;min-width:400px;max-width:500px;box-shadow:0 8px 32px rgba(0,0,0,0.2);";
  const h = document.createElement("h2");
  h.textContent = entry ? "编辑 ASR 模型" : "添加 ASR 模型";
  modal.appendChild(h);

  // Preset selector
  const presetRow = makeRow("服务商预设：");
  const presetSelect = document.createElement("select");
  presetSelect.style.cssText = "width:100%;padding:4px;";
  presetSelect.innerHTML = '<option value="custom">-- 自定义 --</option>';
  Object.entries(ASR_PRESETS).forEach(([k,v]) => {
    const o = document.createElement("option");
    o.value = k; o.textContent = `${v.name} — ${v.desc}`;
    if (entry?.preset === k) o.selected = true;
    presetSelect.appendChild(o);
  });
  presetRow.appendChild(presetSelect);
  modal.appendChild(presetRow);

  // Display name
  modal.appendChild(makeField("显示名称：", "text", "dispName", entry?.displayName||"", "如：我的火山引擎"));
  // API Key
  modal.appendChild(makeField("API Key：", "password", "apiKey", entry?.apiKey||""));
  // Secret Key (volcengine/xunfei)
  const skRow = makeField("Secret Key：", "password", "secretKey", entry?.secretKey||"", "火山引擎/讯飞必填");
  skRow.style.display = (entry?.preset === "volcengine" || entry?.preset === "xunfei") ? "" : "none";
  modal.appendChild(skRow);

  presetSelect.addEventListener("change", () => {
    const p = presetSelect.value;
    skRow.style.display = (p === "volcengine" || p === "xunfei") ? "" : "none";
  });

  // API URL
  modal.appendChild(makeField("API URL：", "text", "apiUrl", entry?.apiUrl||""));
  // Model
  modal.appendChild(makeField("模型：", "text", "model", entry?.model||"", "如：whisper-1 / big-model-async-2.0"));
  // App ID
  modal.appendChild(makeField("App ID：", "text", "appId", entry?.appId||"", "火山引擎/讯飞"));
  // Resource ID
  modal.appendChild(makeField("Resource ID：", "text", "resourceId", entry?.resourceId||"", "火山引擎"));
  // Language
  const langRow = makeRow("语言：");
  const langSelect = document.createElement("select");
  langSelect.style.cssText = "width:100%;padding:4px;";
  ["zh-CN","en-US","ja-JP","ko-KR","auto"].forEach(l => {
    const o = document.createElement("option");
    o.value = l; o.textContent = l;
    if (entry?.language === l) o.selected = true;
    langSelect.appendChild(o);
  });
  langRow.appendChild(langSelect);
  modal.appendChild(langRow);

  // Speaker diarization
  const sdRow = makeRow("");
  const sdLabel = document.createElement("label");
  const sdCb = document.createElement("input");
  sdCb.type = "checkbox"; sdCb.checked = entry?.enableSpeakerDiarization ?? false;
  sdLabel.appendChild(sdCb);
  sdLabel.appendChild(document.createTextNode(" 启用说话人分离"));
  sdRow.appendChild(sdLabel);
  modal.appendChild(sdRow);

  // Buttons
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:16px;";
  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "取消"; cancelBtn.style.cssText = "padding:6px 16px;";
  cancelBtn.addEventListener("click", () => overlay.remove());
  btnRow.appendChild(cancelBtn);
  const saveBtn = document.createElement("button");
  saveBtn.textContent = "保存"; saveBtn.style.cssText = "padding:6px 16px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;";
  saveBtn.addEventListener("click", () => {
    const preset = presetSelect.value;
    const presetInfo = ASR_PRESETS[preset];
    const models = getASREntries();
    const data: ASREntry = {
      id: entry?.id || crypto.randomUUID(),
      preset,
      protocol: presetInfo?.protocol || "openai-whisper",
      displayName: (modal.querySelector("[name=dispName]") as HTMLInputElement).value,
      apiKey: (modal.querySelector("[name=apiKey]") as HTMLInputElement).value,
      secretKey: (modal.querySelector("[name=secretKey]") as HTMLInputElement).value,
      apiUrl: (modal.querySelector("[name=apiUrl]") as HTMLInputElement).value,
      resourceId: (modal.querySelector("[name=resourceId]") as HTMLInputElement).value,
      appId: (modal.querySelector("[name=appId]") as HTMLInputElement).value,
      model: (modal.querySelector("[name=model]") as HTMLInputElement).value,
      language: langSelect.value,
      enableSpeakerDiarization: sdCb.checked,
    };
    if (entry) { const idx = models.findIndex(m => m.id === entry.id); if (idx >= 0) models[idx] = data; }
    else models.push(data);
    setASREntries(models);
    overlay.remove();
    onSave();
  });
  btnRow.appendChild(saveBtn);
  modal.appendChild(btnRow);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
}

// ══════════════════════════════════════════════════════════
// LLM Table + Editor
// ══════════════════════════════════════════════════════════

interface LLMEntry {
  id: string; provider: string; apiFormat: string; displayName: string;
  apiKey: string; apiUrl: string; model: string;
  contextWindow: number; maxTokens: number; temperature: number;
}

function getLLMEntries(): LLMEntry[] {
  try { return JSON.parse(get("llmModels") || "[]"); } catch { return []; }
}
function setLLMEntries(v: LLMEntry[]): void { set("llmModels", JSON.stringify(v)); }

function renderLLMTable(tbody: HTMLElement): void {
  tbody.innerHTML = "";
  const models = getLLMEntries();
  const activeId = get("activeLlmModelId") || "";
  if (models.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="5" style="padding:12px;color:var(--fill-secondary);text-align:center;">暂无 LLM 模型，点击下方添加</td>`;
    tbody.appendChild(tr);
    return;
  }
  models.forEach(m => {
    const tr = document.createElement("tr");
    tr.style.borderBottom = "1px solid var(--fill-secondary)";
    const isActive = m.id === activeId;
    tr.innerHTML = `
      <td style="padding:6px;">${esc(m.displayName||m.id)}${isActive?' <b style="color:#268BD2">[激活]</b>':''}</td>
      <td style="padding:6px;">${esc(LLM_PROVIDERS[m.provider]||m.provider)}</td>
      <td style="padding:6px;">${esc(m.model||'-')}</td>
      <td style="padding:6px;">${m.apiKey?'●●●●'+m.apiKey.slice(-4):'-'}</td>
      <td style="padding:6px;">
        <button data-act="activate" data-id="${m.id}" style="margin-right:4px;cursor:pointer;">激活</button>
        <button data-act="edit" data-id="${m.id}" style="margin-right:4px;cursor:pointer;">编辑</button>
        <button data-act="delete" data-id="${m.id}" style="cursor:pointer;color:red;">删除</button>
      </td>`;
    tr.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act!;
        const id = btn.dataset.id!;
        if (act === "activate") { set("activeLlmModelId", id); renderLLMTable(tbody); }
        else if (act === "edit") { const entry = models.find(x => x.id === id); if (entry) showLLMEditor(entry, () => renderLLMTable(tbody)); }
        else if (act === "delete") { if (confirm("确定删除？")) { setLLMEntries(models.filter(x => x.id !== id)); renderLLMTable(tbody); } }
      });
    });
    tbody.appendChild(tr);
  });
}

function showLLMEditor(entry: LLMEntry | null, onSave: () => void): void {
  const overlay = makeOverlay();
  const modal = document.createElement("div");
  modal.style.cssText = "background:var(--fill-primary-alt);border-radius:8px;padding:20px;min-width:400px;max-width:500px;box-shadow:0 8px 32px rgba(0,0,0,0.2);";
  const h = document.createElement("h2");
  h.textContent = entry ? "编辑 LLM 模型" : "添加 LLM 模型";
  modal.appendChild(h);

  // Provider
  const provRow = makeRow("提供商：");
  const provSelect = document.createElement("select");
  provSelect.style.cssText = "width:100%;padding:4px;";
  Object.entries(LLM_PROVIDERS).forEach(([k, v]) => {
    const o = document.createElement("option");
    o.value = k; o.textContent = v;
    if (entry?.provider === k) o.selected = true;
    provSelect.appendChild(o);
  });
  provRow.appendChild(provSelect);
  modal.appendChild(provRow);

  // API Format (for custom)
  const fmtRow = makeRow("API 协议：");
  const fmtSelect = document.createElement("select");
  fmtSelect.style.cssText = "width:100%;padding:4px;";
  ["openai","anthropic"].forEach(f => {
    const o = document.createElement("option");
    o.value = f; o.textContent = f === "openai" ? "OpenAI 兼容" : "Anthropic 兼容";
    if (entry?.apiFormat === f) o.selected = true;
    fmtSelect.appendChild(o);
  });
  fmtRow.appendChild(fmtSelect);
  fmtRow.style.display = entry?.provider === "custom" ? "" : "none";
  modal.appendChild(fmtRow);

  provSelect.addEventListener("change", () => {
    fmtRow.style.display = provSelect.value === "custom" ? "" : "none";
  });

  modal.appendChild(makeField("显示名称：", "text", "dispName", entry?.displayName||""));
  modal.appendChild(makeField("API Key：", "password", "apiKey", entry?.apiKey||""));
  modal.appendChild(makeField("API URL：", "text", "apiUrl", entry?.apiUrl||""));
  modal.appendChild(makeField("模型：", "text", "model", entry?.model||"", "如：claude-haiku-3.5 / gpt-4o-mini"));
  modal.appendChild(makeField("上下文窗口：", "number", "ctxWin", String(entry?.contextWindow||128000)));
  modal.appendChild(makeField("Max Tokens：", "number", "maxTokens", String(entry?.maxTokens||4096)));
  const tempRow = makeField("Temperature：", "number", "temp", String(entry?.temperature??0.7));
  (tempRow.querySelector("input") as HTMLInputElement).step = "0.1";
  (tempRow.querySelector("input") as HTMLInputElement).min = "0";
  (tempRow.querySelector("input") as HTMLInputElement).max = "2";
  modal.appendChild(tempRow);

  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:16px;";
  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "取消"; cancelBtn.style.cssText = "padding:6px 16px;";
  cancelBtn.addEventListener("click", () => overlay.remove());
  btnRow.appendChild(cancelBtn);
  const saveBtn = document.createElement("button");
  saveBtn.textContent = "保存"; saveBtn.style.cssText = "padding:6px 16px;background:#268BD2;color:white;border:none;border-radius:4px;cursor:pointer;";
  saveBtn.addEventListener("click", () => {
    const models = getLLMEntries();
    const data: LLMEntry = {
      id: entry?.id || crypto.randomUUID(),
      provider: provSelect.value,
      apiFormat: fmtSelect.value as "openai"|"anthropic",
      displayName: (modal.querySelector("[name=dispName]") as HTMLInputElement).value,
      apiKey: (modal.querySelector("[name=apiKey]") as HTMLInputElement).value,
      apiUrl: (modal.querySelector("[name=apiUrl]") as HTMLInputElement).value,
      model: (modal.querySelector("[name=model]") as HTMLInputElement).value,
      contextWindow: parseInt((modal.querySelector("[name=ctxWin]") as HTMLInputElement).value) || 128000,
      maxTokens: parseInt((modal.querySelector("[name=maxTokens]") as HTMLInputElement).value) || 4096,
      temperature: parseFloat((modal.querySelector("[name=temp]") as HTMLInputElement).value) ?? 0.7,
    };
    if (entry) { const idx = models.findIndex(m => m.id === entry.id); if (idx >= 0) models[idx] = data; }
    else models.push(data);
    setLLMEntries(models);
    overlay.remove();
    onSave();
  });
  btnRow.appendChild(saveBtn);
  modal.appendChild(btnRow);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
}

// ══════════════════════════════════════════════════════════
// Hotwords helpers
// ══════════════════════════════════════════════════════════

function getHotwords(): {word:string;weight:number}[] {
  try { return JSON.parse(get("hotWords")||"[]"); } catch { return []; }
}
function setHotwords(v: {word:string;weight:number}[]): void {
  set("hotWords", JSON.stringify(v));
}

function renderTags(container: HTMLElement, words: {word:string;weight:number}[]): void {
  container.innerHTML = "";
  if (words.length === 0) {
    container.innerHTML = '<span style="color:var(--fill-secondary);font-size:12px;">暂无热词</span>';
    return;
  }
  words.forEach(w => {
    const tag = document.createElement("span");
    tag.style.cssText = "display:inline-flex;align-items:center;gap:2px;padding:2px 8px;background:rgba(38,139,210,0.15);border-radius:12px;font-size:12px;cursor:default;";
    tag.textContent = `${w.word} (${w.weight})`;
    const x = document.createElement("span");
    x.textContent = " ×"; x.style.cssText = "cursor:pointer;color:red;";
    x.addEventListener("click", () => {
      const words = getHotwords().filter(h => h.word !== w.word);
      setHotwords(words);
      renderTags(container, words);
    });
    tag.appendChild(x);
    container.appendChild(tag);
  });
}

// ══════════════════════════════════════════════════════════
// Voiceprint helpers
// ══════════════════════════════════════════════════════════

interface VPEntry { id: string; name: string; audioSamplePath: string; }

function getVoiceprints(): VPEntry[] {
  try { return JSON.parse(get("voiceprintLibrary")||"[]"); } catch { return []; }
}
function setVoiceprints(v: VPEntry[]): void {
  set("voiceprintLibrary", JSON.stringify(v));
}

function renderVoiceprintTable(tbody: HTMLElement, entries: VPEntry[]): void {
  tbody.innerHTML = "";
  if (entries.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="3" style="padding:12px;color:var(--fill-secondary);text-align:center;">暂无注册声纹</td>`;
    tbody.appendChild(tr);
    return;
  }
  entries.forEach(e => {
    const tr = document.createElement("tr");
    tr.style.borderBottom = "1px solid var(--fill-secondary)";
    tr.innerHTML = `
      <td style="padding:6px;">${esc(e.name)}</td>
      <td style="padding:6px;font-size:11px;color:var(--fill-secondary);">${esc(e.audioSamplePath||"未上传")}</td>
      <td style="padding:6px;">
        <button data-act="play" style="margin-right:4px;cursor:pointer;">播放</button>
        <button data-act="delete" style="cursor:pointer;color:red;">删除</button>
      </td>`;
    tr.querySelector("[data-act=play]")?.addEventListener("click", () => {
      if (!e.audioSamplePath) { alert("请先上传音频样本"); return; }
      const audio = new Audio(e.audioSamplePath);
      audio.play().catch(() => alert("无法播放音频文件"));
    });
    tr.querySelector("[data-act=delete]")?.addEventListener("click", () => {
      if (confirm(`确定删除 "${e.name}" 的声纹？`)) {
        setVoiceprints(entries.filter(x => x.id !== e.id));
        renderVoiceprintTable(tbody, getVoiceprints());
      }
    });
    tbody.appendChild(tr);
  });
}

// ══════════════════════════════════════════════════════════
// Generic helpers
// ══════════════════════════════════════════════════════════

function esc(s: string): string {
  return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function makeRow(label: string): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "margin-bottom:8px;";
  if (label) { const lbl = document.createElement("label"); lbl.textContent = label; lbl.style.cssText = "display:block;font-size:12px;margin-bottom:2px;"; row.appendChild(lbl); }
  return row;
}

function makeField(label: string, type: string, name: string, value: string, placeholder?: string): HTMLElement {
  const row = makeRow(label);
  const input = document.createElement("input");
  input.type = type; input.name = name; input.value = value;
  input.style.cssText = "width:100%;padding:4px;box-sizing:border-box;";
  if (placeholder) input.placeholder = placeholder;
  row.appendChild(input);
  return row;
}

function makeOverlay(): HTMLElement {
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.4);z-index:1000;display:flex;align-items:center;justify-content:center;";
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
  return overlay;
}

// Boot
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
