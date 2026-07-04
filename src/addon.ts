import { config } from "../package.json";
import { createHooks, type AddonHooks } from "./hooks";
import { createZToolkit } from "./utils/ztoolkit";

export default class Addon {
  public data: {
    alive: boolean;
    config: typeof config;
    env: "development" | "production";
    initialized?: boolean;
    ztoolkit: any;
    prefs?: Record<string, any>;
  };

  public hooks: AddonHooks;
  public api: Record<string, any>;

  constructor() {
    this.data = {
      alive: true,
      config,
      env: __env__,
      initialized: false,
      ztoolkit: createZToolkit(),
    };
    this.hooks = createHooks(this);
    this.api = {};
  }
}
