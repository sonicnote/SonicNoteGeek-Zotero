import { BasicTool } from "zotero-plugin-toolkit";
import Addon from "./addon";
import { config } from "../package.json";

const basicTool = new BasicTool();

// @ts-expect-error - Plugin instance is not typed
if (!basicTool.getGlobal("Zotero")[config.addonInstance]) {
  _globalThis.addon = new Addon();
  defineGlobal("ztoolkit", () => {
    return _globalThis.addon.data.ztoolkit;
  });
  // @ts-expect-error - Plugin instance is not typed
  Zotero[config.addonInstance] = addon;
  // Focus the right panel section (no popup dialog)
  addon.api.showPanel = () => {
    try {
      const win = Zotero.getMainWindow();
      if (!win) return;
      const doc = win.document;

      // Ensure item pane is visible
      const pane = doc.getElementById("zotero-item-pane");
      if (pane && pane.getAttribute("collapsed") === "true") {
        const toggleBtn = doc.getElementById("zotero-items-pane-toggle");
        if (toggleBtn) (toggleBtn as any).click();
      }

      // Switch to our section tab in the item pane sidenav
      const sectionTab = doc.querySelector(
        '[paneid="sonicnotegeek-pane"], [data-paneid="sonicnotegeek-pane"]'
      );
      if (sectionTab) {
        (sectionTab as HTMLElement).click();
      }
    } catch (e) {
      (Services as any).prompt.alert(null, "SNCG Error", String(e));
    }
  };
}

function defineGlobal(name: string, getter?: () => any) {
  Object.defineProperty(_globalThis, name, {
    get() {
      return getter ? getter() : basicTool.getGlobal(name);
    },
  });
}
