import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { finalizeIngestEvent } from "../src/DuckBug/finalizeIngestEvent";
import { logLevel } from "../src/SDK/LogLevel";
import { SDK_IDENTITY, SDK_NAME, SDK_VERSION } from "../src/sdkIdentity";

type BuiltSdkModule = {
  finalizeIngestEvent: typeof finalizeIngestEvent;
  logLevel: typeof logLevel;
};

type EventSdk = { name?: string; version?: string };

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf8"),
) as { name: string; version: string };

let isBuilt = false;

function ensureBuilt(): void {
  if (isBuilt) {
    return;
  }
  const result = spawnSync(process.execPath, ["run", "build"], {
    cwd: rootDir,
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const output = result.stderr || result.stdout;
    throw new Error(`Build failed (status ${result.status}): ${output}`);
  }
  isBuilt = true;
}

describe("sdkIdentity", () => {
  it("matches name and version from package.json", () => {
    expect(SDK_NAME).toBe(packageJson.name);
    expect(SDK_VERSION).toBe(packageJson.version);
    expect(SDK_IDENTITY).toEqual({
      name: packageJson.name,
      version: packageJson.version,
    });
  });

  it("attaches package.json version to finalized events", () => {
    const event = finalizeIngestEvent({
      time: 1,
      level: logLevel.INFO,
      message: "version check",
    });
    expect(event.sdk).toEqual({
      name: packageJson.name,
      version: packageJson.version,
    });
  });

  it("injects version into built ESM artifact", async () => {
    ensureBuilt();
    const esmUrl = pathToFileURL(join(rootDir, "dist/esm/index.js")).href;
    const esmModule = (await import(esmUrl)) as BuiltSdkModule;
    const event = esmModule.finalizeIngestEvent({
      time: 1,
      level: esmModule.logLevel.INFO,
      message: "esm version check",
    });
    const sdk = event.sdk as EventSdk | undefined;
    expect(sdk?.version).not.toBe("0.0.0");
    expect(sdk).toEqual({
      name: packageJson.name,
      version: packageJson.version,
    });
  }, 30_000);

  it("injects version into built CJS artifact", () => {
    ensureBuilt();
    const cjsRequire = createRequire(import.meta.url);
    const cjsPath = join(rootDir, "dist/cjs/index.cjs");
    const cjsModule = cjsRequire(cjsPath) as BuiltSdkModule;
    const event = cjsModule.finalizeIngestEvent({
      time: 1,
      level: cjsModule.logLevel.INFO,
      message: "cjs version check",
    });
    const sdk = event.sdk as EventSdk | undefined;
    expect(sdk?.version).not.toBe("0.0.0");
    expect(sdk).toEqual({
      name: packageJson.name,
      version: packageJson.version,
    });
  }, 30_000);

  it("replaces build-time version macro in both ESM and CJS artifacts", () => {
    ensureBuilt();
    const expectedLiteral = JSON.stringify(packageJson.version);
    for (const relPath of [
      "dist/esm/sdkIdentity.js",
      "dist/cjs/sdkIdentity.cjs",
    ]) {
      const compiled = readFileSync(join(rootDir, relPath), "utf8");
      expect(compiled).not.toContain("__DUCKBUG_SDK_VERSION__");
      expect(compiled).toContain(expectedLiteral);
    }
  }, 30_000);
});
