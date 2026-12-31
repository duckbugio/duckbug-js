/**
 * SDK identity injected from package.json at build time (rslib.config.ts),
 * with a runtime package.json fallback when running TS sources directly.
 */
declare const __DUCKBUG_SDK_VERSION__: string | undefined;

export const SDK_NAME = "@duckbug/js" as const;

let resolvedSdkVersion = "0.0.0";
if (typeof __DUCKBUG_SDK_VERSION__ === "string") {
  resolvedSdkVersion = __DUCKBUG_SDK_VERSION__;
} else {
  try {
    if (typeof require === "function") {
      const pkgPath = "../package.json";
      const pkg = require(pkgPath) as { version?: unknown };
      if (typeof pkg.version === "string" && pkg.version.length > 0) {
        resolvedSdkVersion = pkg.version;
      }
    }
  } catch {
    // Ignore when package.json cannot be resolved at runtime.
  }
}

export const SDK_VERSION: string = resolvedSdkVersion;

export const SDK_IDENTITY = {
  name: SDK_NAME,
  version: SDK_VERSION,
} as const;
