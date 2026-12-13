import { mountVueIsland } from "@framework/ui/island";
import { setConfig } from "frappe-ui";
import Drawer from "./components/Drawer.vue";
import "./styles/drawer.css";
setConfig("requestHeaders", () => ({
  "X-Frappe-CSRF-Token": frappe.csrf_token,
}));

export const mount = (element, context) =>
  mountVueIsland(element, { ...context, component: Drawer });
