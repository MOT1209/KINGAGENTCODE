// Desktop notifications: only while the window is in the background, and without any task content.
import { beforeEach, describe, expect, it } from "vitest";
import { setMainLanguage } from "../src/main/i18n";
import { createNotifier } from "../src/main/notify";
import { defaultSettings, normalizeSettings } from "../src/main/settings";

let shown: string[], focused: boolean, enabled: boolean;
const notifier = () => createNotifier({ enabled: () => enabled, focused: () => focused, show: (body) => shown.push(body) });
beforeEach(() => {
  shown = [];
  focused = false;
  enabled = true;
  setMainLanguage("en");
});

describe("desktop notifications", () => {
  it("says that a task is waiting for approval, without the command", () => {
    notifier().approval();
    expect(shown).toEqual(["The agent is waiting for your approval."]);
  });

  it("says how a task ended", () => {
    const n = notifier();
    n.done("completed", false);
    n.done("error", false);
    n.done("turn_limit", false);
    expect(shown).toEqual(["The agent finished the task.", "The task stopped with a problem.", "The task stopped with a problem."]);
  });

  it("stays quiet for a task the user cancelled, for delegated agents, in the foreground, or when turned off", () => {
    const n = notifier();
    n.done("cancelled", false);
    n.done("completed", true);
    focused = true;
    n.done("completed", false);
    n.approval();
    focused = false;
    enabled = false;
    n.approval();
    expect(shown).toEqual([]);
  });

  it("is on unless the user turned it off", () => {
    expect(normalizeSettings(defaultSettings()).notifications).toBeUndefined();
    expect(normalizeSettings({ ...defaultSettings(), notifications: false }).notifications).toBe(false);
  });
});
