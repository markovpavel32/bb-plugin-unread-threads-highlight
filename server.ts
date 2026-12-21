// Unread Threads Highlight runs entirely in the app window: the sidebar data it
// needs is client state. The backend entry exists because a plugin must have
// one, and it only logs its lifecycle.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function plugin(bb: BbPluginApi) {
  bb.log.info("unread-threads-highlight loaded");
  bb.onDispose(() => {
    bb.log.info("unread-threads-highlight disposed");
  });
}
