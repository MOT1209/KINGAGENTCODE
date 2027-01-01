// Desktop notifications for a window in the background. Fixed texts only: a notification shows on
// the lock screen and stays in the system's history, so no commands, paths or task content.
import { tm } from "./i18n";

export function createNotifier(deps: { enabled: () => boolean; focused: () => boolean; show: (body: string) => void }) {
  const say = (body: () => string) => {
    if (deps.enabled() && !deps.focused()) deps.show(body());
  };
  return {
    approval: () => say(() => tm("main.notify.approval")),
    /** `delegated` agents report to their parent task, which notifies when it ends. */
    done: (reason: string, delegated: boolean) => {
      if (delegated || reason === "cancelled") return;
      say(() => tm(reason === "completed" ? "main.notify.done" : "main.notify.problem"));
    },
  };
}
