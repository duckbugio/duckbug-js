import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { finalizeIngestEvent } from "../src/DuckBug/finalizeIngestEvent";
import { logLevel } from "../src/SDK/LogLevel";
import { SDK_IDENTITY, SDK_NAME, SDK_VERSION } from "../src/sdkIdentity";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(
  readFileSync(join(rootDir, "package.json"), "utf8"),
) as { name: string; version: string };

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
});
