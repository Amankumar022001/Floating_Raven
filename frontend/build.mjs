import { fileURLToPath } from "node:url";
import { buildIslands } from "@framework/ui/vite/island";

await buildIslands({
  app: "raven_chat",
  root: fileURLToPath(new URL("../", import.meta.url)),
  entries: {
    "raven_chat.drawer": "frontend/index.mjs",
  },
  production: true,
});
