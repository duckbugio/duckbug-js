import { readFileSync } from "node:fs";

const packageJson = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

const define = {
  __DUCKBUG_SDK_VERSION__: JSON.stringify(packageJson.version),
  "typeof __DUCKBUG_SDK_VERSION__": JSON.stringify("string"),
};

export default {
  lib: [
    {
      format: "esm",
      syntax: "es2022",
      source: {
        tsconfigPath: "./tsconfig.esm.json",
        define,
      },
      output: {
        distPath: {
          root: "dist/esm",
        },
      },
    },
    {
      format: "cjs",
      syntax: "es2022",
      source: {
        tsconfigPath: "./tsconfig.cjs.json",
        define,
      },
      output: {
        distPath: {
          root: "dist/cjs",
        },
      },
    },
  ],
  bundle: false,
  dts: true,
  output: {
    target: "node",
  },
};
