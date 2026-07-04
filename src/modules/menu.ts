/**
 * Tools menu registration via Zotero MenuManager.
 * Uses l10nID with Fluent .label attributes — same pattern as Knowledge4Zotero.
 * FTL is loaded via <link rel="localization"> in sync-preferences.xhtml (chrome window).
 * MenuManager resolves l10nID against the document's Fluent context.
 */

const MENU_ID = "sonicnotegeek-menuTools";

export function initMenu(): void {
  try {
    Zotero.MenuManager.registerMenu({
      menuID: MENU_ID,
      pluginID: "sonicnotegeek@zotero.org",
      target: "main/menubar/tools",
      menus: [
        { menuType: "separator" },
        {
          menuType: "menuitem",
          l10nID: "sonicnotegeek-menuTools-sync",
          onCommand: () => {
            const hooks = (Zotero.SonicNoteGeek as any)?.data?._syncHooks;
            if (hooks) void hooks.runSync();
          },
        },
        {
          menuType: "menuitem",
          l10nID: "sonicnotegeek-menuTools-settings",
          onCommand: () => {
            const hooks = (Zotero.SonicNoteGeek as any)?.data?._syncHooks;
            if (hooks) hooks.openSettings(Zotero.getMainWindow() as Window);
          },
        },
      ],
    });
  } catch (e) {
    Zotero.logError(`SonicNoteGeek: registerMenu failed — ${String(e)}`);
  }
}

export function destroyMenu(): void {
  try {
    Zotero.MenuManager.unregisterMenu(MENU_ID);
  } catch { /* already gone */ }
}

export function injectToolsMenuDirect(_win: Window): void {}
