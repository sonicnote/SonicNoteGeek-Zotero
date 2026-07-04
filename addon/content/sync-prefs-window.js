/*
 * SonicNoteGeek — sync settings window controller.
 * Loaded into the standalone settings chrome window via <script src>.
 * We avoid inline onload/onclick (blocked by CSP in Zotero 9 chrome windows)
 * and bind handlers here with addEventListener.
 *
 * Adapted from SonicNoteSync-Zotero prefs-window.js.
 */
(function () {
  "use strict";

  function init() {
    var Z =
      typeof Zotero !== "undefined"
        ? Zotero
        : window.opener && window.opener.Zotero;
    // syncHooks is stored on the Addon instance: Zotero.SonicNoteGeek.data._syncHooks
    var hooks = Z?.SonicNoteGeek?.data?._syncHooks;
    if (!hooks) {
      Z?.logError?.("[SonicNoteGeek] sync-prefs-window: _syncHooks not available");
      return;
    }
    Z.logError?.("[SonicNoteGeek] sync-prefs-window: binding handlers");

    try {
      window.sizeToContent();
    } catch (e) {}
    try {
      var w = Math.max(window.outerWidth, 700);
      var h = Math.max(window.outerHeight, 600);
      window.resizeTo(w, h);
    } catch (e) {}

    var doc = document;

    function bind(id, evt, fn) {
      var el = doc.getElementById(id);
      if (el) el.addEventListener(evt, fn);
    }

    // Populate fields + login status.
    try {
      hooks.onSettingsLoad(window);
    } catch (e) {
      Z?.logError?.("[SonicNoteGeek] onSettingsLoad error: " + (e && e.stack));
    }

    bind("loginBtn", "click", function () {
      void hooks.onLoginClick(window);
    });
    bind("saveBtn", "click", function () {
      hooks.onSettingsAccept(window);
    });
    bind("cancelBtn", "click", function () {
      window.close();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
