import { fileURLToPath } from "node:url";
import { buildIslands } from "../../frappe/ui/vite/island/index.js";
import {
  TOOLCHAIN_ROOT,
  installToolchain,
  toolchainResolver,
} from "../../frappe/ui/vite/island/toolchain.js";

installToolchain();
await buildIslands({
  app: "raven_chat",
  root: TOOLCHAIN_ROOT,
  entries: {
    "raven_chat.drawer": fileURLToPath(new URL("./index.mjs", import.meta.url)),
  },
  production: true,
  plugins: [toolchainResolver([import.meta.dirname])],
});
