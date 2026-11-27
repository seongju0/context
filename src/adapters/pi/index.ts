import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerContext } from "./register.ts";

export default function contextExtension(pi: ExtensionAPI) {
  registerContext(pi);
}
