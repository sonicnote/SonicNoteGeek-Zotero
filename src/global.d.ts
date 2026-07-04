/// <reference types="zotero-types" />

// Declare ztoolkit global (loaded by bootstrap.js before index.js)
declare const ztoolkit: any;

// Declare Firefox globals available in bootstrap scope
declare var Services: any;
declare var MozXULElement: any;

// Declare build-time globals injected by esbuild
declare const __env__: "development" | "production";

// Declare sandbox global set by bootstrap.js
declare var _globalThis: any;

// Extend Zotero global type
declare namespace Zotero {
  function log(msg: string): void;
  function logError(msg: string): void;
  function getMainWindow(): Window | null;
  function getActiveZoteroPane(): any;
  function getTempDirectory(): { path: string };

  namespace File {
    function getContents(path: string): Promise<ArrayBuffer>;
    function putContentsAsync(path: string, data: string | ArrayBuffer | Uint8Array): Promise<void>;
  }

  namespace Prefs {
    function get(key: string, global?: boolean): string | number | boolean;
    function set(key: string, value: string | number | boolean, global?: boolean): void;
  }

  namespace ItemPaneManager {
    function registerSection(options: any): Promise<any>;
    function unregisterSection(paneID: string): void;
  }

  namespace MenuManager {
    function registerMenu(options: {
      menuID: string;
      pluginID: string;
      target: string;
      menus: Array<{
        menuType: "menuitem" | "separator" | "menu";
        label?: string;
        l10nID?: string;
        icon?: string;
        onShowing?: (element: any, context: any) => void;
        onCommand?: (element: any, context: any) => void;
      }>;
    }): void;
    function unregisterMenu(menuID: string): void;
  }

  class Item {
    id: number;
    parentID: number | false;
    isRegularItem(): boolean;
    isAttachment(): boolean;
    getAttachments(): number[];
    getField(field: string): string | number;
    setField(field: string, value: string | number): void;
    getFilePath(): string;
    setNote(content: string): void;
    save(): Promise<number>;
  }

  namespace Items {
    function get(id: number): Item;
    function get(ids: number[]): Item[];
    function get(id: number | string): Item;
  }
}
