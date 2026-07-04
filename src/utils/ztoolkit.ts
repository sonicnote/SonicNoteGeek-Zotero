import { ZoteroToolkit } from "zotero-plugin-toolkit";
import { config } from "../../package.json";

function createZToolkit() {
  const _ztoolkit = new ZoteroToolkit();
  _ztoolkit.basicOptions.log.prefix = `[${config.addonName}]`;
  _ztoolkit.basicOptions.log.disableConsole = __env__ === "production";
  _ztoolkit.UI.basicOptions.ui.enableElementJSONLog = __env__ === "development";
  _ztoolkit.UI.basicOptions.ui.enableElementDOMLog = __env__ === "development";
  _ztoolkit.basicOptions.api.pluginID = config.addonID;
  _ztoolkit.ProgressWindow.setIconURI(
    "default",
    `chrome://${config.addonRef}/content/icons/icon-48.png`,
  );
  return _ztoolkit;
}

export { createZToolkit };
