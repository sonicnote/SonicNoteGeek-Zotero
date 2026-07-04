import type Addon from "./addon";
import { initPaneSection, destroyPaneSection } from "./modules/paneSection";
import { getStringPref, getIntPref, getBoolPref, setPref } from "./utils/syncPrefs";
import { login } from "./modules/sync/api";
import { syncAll } from "./modules/sync/sync";

export interface AddonHooks {
  onStartup: () => Promise<void>;
  onMainWindowLoad: (win: Window) => void;
  onMainWindowUnload: (win: Window) => void;
  onShutdown: () => void;
}

// ── Sync hooks ──

class SyncHooks {
  private autoSyncTimer: number | undefined;
  private mainWindow: Window | undefined;

  async runSync() {
    const win = (this.mainWindow || Zotero.getMainWindow()) as Window;
    if (!getStringPref("token")) {
      this.openSettings(win);
      return;
    }
    const pw = new Zotero.ProgressWindow({ closeOnClick: true });
    pw.changeHeadline("SonicNote 妙记同步");
    pw.addDescription("正在同步…");
    pw.show();
    try {
      const stats = await syncAll({
        onProgress: (msg) => { pw.addDescription(msg); },
      });
      const errs = stats.errors.length ? `，失败 ${stats.failed}` : "";
      pw.addDescription(`完成：新增 ${stats.created}，更新 ${stats.updated}，跳过 ${stats.skipped}${errs}`);
      pw.startCloseTimer(8000);
    } catch (e: any) {
      Zotero.logError?.(e as Error);
      pw.addDescription(`同步失败：${e?.message || e}`);
      pw.startCloseTimer(12000);
    }
  }

  openSettings(win: Window) {
    win.openDialog(
      "chrome://sonicnotegeek/content/sync-preferences.xhtml",
      "sonicnotegeek-sync-settings",
      "chrome,modal,centerscreen,resizable=yes",
    );
  }

  onSettingsLoad(win: Window) {
    const doc = win.document;
    const $ = (id: string) => doc.getElementById(id) as HTMLInputElement;
    $("apiKey").value = getStringPref("apiKey");
    $("collectionName").value = getStringPref("collectionName") || "SonicNote";
    $("includeTranscript").checked = getBoolPref("includeTranscript");
    $("autoSyncIntervalMin").value = String(getIntPref("autoSyncIntervalMin"));
    $("serverUrl").value = getStringPref("serverUrl");
    const last = getStringPref("lastSyncTime");
    (doc.getElementById("lastSync") as HTMLElement).textContent = last ? `上次同步：${last}` : "";
    this.updateLoginStatus(win);
  }

  private updateLoginStatus(win: Window) {
    const el = win.document.getElementById("loginStatus") as HTMLElement;
    if (!el) return;
    const token = getStringPref("token");
    const apiKey = getStringPref("apiKey");
    if (token) {
      const masked = apiKey.length > 10 ? `${apiKey.slice(0, 10)}…` : apiKey;
      el.textContent = `✓ 已登录${apiKey ? `（${masked}）` : ""}`;
      el.style.color = "#2e7d32";
    } else {
      el.textContent = apiKey ? "未登录，点击「登录」验证 API Key" : "请填入 API Key 后点「登录」";
      el.style.color = "#666";
    }
  }

  private setLoginStatus(win: Window, text: string, isError: boolean) {
    const el = win.document.getElementById("loginStatus") as HTMLElement;
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? "#c62828" : "#2e7d32";
  }

  async onLoginClick(win: Window) {
    const doc = win.document;
    const apiKey = (doc.getElementById("apiKey") as HTMLInputElement).value.trim();
    if (!apiKey) { this.setLoginStatus(win, "请输入 API Key", true); return; }
    this.setLoginStatus(win, "登录中…", false);
    try {
      const res = await login(apiKey);
      if (res.ok) {
        setPref("apiKey", apiKey);
        this.setLoginStatus(win, "✓ 登录成功", false);
      } else {
        this.setLoginStatus(win, `✗ ${res.error || "登录失败"}`, true);
      }
    } catch (e: any) {
      this.setLoginStatus(win, `✗ ${e?.message || e}`, true);
    }
  }

  onSettingsAccept(win: Window) {
    const doc = win.document;
    const $ = (id: string) => doc.getElementById(id) as HTMLInputElement;
    setPref("apiKey", $("apiKey").value.trim());
    setPref("collectionName", $("collectionName").value.trim() || "SonicNote");
    setPref("includeTranscript", !!$("includeTranscript").checked);
    setPref("autoSyncIntervalMin", parseInt($("autoSyncIntervalMin").value || "0", 10) || 0);
    setPref("serverUrl", $("serverUrl").value.trim());
    this.setupAutoSync();
    win.close();
  }

  setupAutoSync() {
    this.clearAutoSync();
    const min = getIntPref("autoSyncIntervalMin");
    if (min > 0 && this.mainWindow) {
      const win = this.mainWindow as unknown as { setInterval: (fn: () => void, ms: number) => number };
      this.autoSyncTimer = win.setInterval(() => { void this.runSync(); }, min * 60 * 1000);
    }
  }

  clearAutoSync() {
    if (this.autoSyncTimer !== undefined && this.mainWindow) {
      const win = this.mainWindow as unknown as { clearInterval: (id: number) => void };
      win.clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = undefined;
    }
  }

  // ---------- Tools menu ----------
  registerMenus(win: Window) {
    const doc = win.document as any;
    const popup = doc.getElementById("menu_ToolsPopup");
    if (!popup) return;

    const sep = doc.createXULElement("menuseparator");
    const menu = doc.createXULElement("menu");
    menu.setAttribute("label", "SonicNote 妙记同步");
    (menu as any).style.color = "MenuText";
    const mp = doc.createXULElement("menupopup");

    const sync = doc.createXULElement("menuitem");
    sync.setAttribute("label", "同步录音到 Zotero");
    (sync as any).style.color = "MenuText";
    sync.addEventListener("command", () => { void this.runSync(); });

    const settings = doc.createXULElement("menuitem");
    settings.setAttribute("label", "设置…");
    (settings as any).style.color = "MenuText";
    settings.addEventListener("command", () => { this.openSettings(win); });

    mp.appendChild(sync);
    mp.appendChild(settings);
    menu.appendChild(mp);
    popup.appendChild(sep);
    popup.appendChild(menu);
  }

  unregisterMenus() {}

  // Called by AddonHooks onMainWindowLoad
  onWindowLoad(win: Window) {
    if (this.mainWindow === win) return; // idempotent
    this.mainWindow = win;
    this.registerMenus(win);
    this.setupAutoSync();
  }

  // Called by AddonHooks onMainWindowUnload
  onWindowUnload() {
    this.clearAutoSync();
    this.mainWindow = undefined;
  }

  // Called by AddonHooks onShutdown
  onShutdown() {
    this.clearAutoSync();
  }
}

const syncHooks = new SyncHooks();

// ── Main addon hooks (SonicNoteGeek native functionality) ──

export function createHooks(addon: Addon): AddonHooks {
  (addon as any).data._syncHooks = syncHooks;

  return {
    onStartup: async () => {
      await Promise.all([
        Zotero.initializationPromise,
        Zotero.unlockPromise,
        Zotero.uiReadyPromise,
      ]);
      addon.data.alive = true;
      Zotero.logError("SonicNoteGeek v1.0.0 (2026-06-24-sync-merge) started OK");
      addon.data.versionLog = true;

      try {
        initPaneSection(addon);
      } catch (e) {
        Zotero.logError(`SonicNoteGeek: init error - ${String(e)}`);
      }

      for (const win of Zotero.getMainWindows()) {
        syncHooks.onWindowLoad(win);
      }
    },

    onMainWindowLoad: (win: Window) => {
      syncHooks.onWindowLoad(win);
    },

    onMainWindowUnload: (_win: Window) => {
      syncHooks.onWindowUnload();
    },

    onShutdown: () => {
      addon.data.alive = false;
      syncHooks.onShutdown();
      destroyPaneSection();
    },
  };
}
