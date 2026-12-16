/** Computer permission policy (Phase 5): per-action approval, protected areas.
 * Never automate credential entry, payment, security or recovery interfaces. */
import type { ComputerAction, UiElement, WindowInfo } from "../../shared/computer";

export const COMPUTER_CAPABILITIES = [
  "computer.list_windows","computer.inspect_window","computer.capture_screen",
  "computer.inspect_ui","computer.click","computer.type",
  "computer.keyboard_shortcut","computer.scroll","computer.execute_workflow",
] as const;

/** Inventory and waiting follow the computerUse setting; screen capture and every input always ask. */
export function approvalRequired(action: Pick<ComputerAction, "kind">): boolean {
  return action.kind !== "list_windows" && action.kind !== "wait";
}

/** Actions that change the desktop: verified afterwards and refused in Plan mode. */
export const CONSEQUENTIAL = new Set<ComputerAction["kind"]>(["focus", "click", "type", "keyboard_shortcut", "scroll"]);

const PROTECTED_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /password|passwd|credential|sign[\s-]?in|log[\s-]?in|authenticat|two[\s-]?factor|otp|كلمة المرور|تسجيل الدخول|passwort|anmeldung/i, reason: "authentication" },
  { re: /payment|checkout|pay now|credit card|bank|transfer money|دفع|بطاقة ائتمان|zahlung|kreditkarte/i, reason: "payment" },
  { re: /account recovery|reset password|security settings|windows security|antivirus|firewall|استرداد الحساب|إعدادات الأمان|sicherheitseinstellungen/i, reason: "security" },
  { re: /user account control|permission.*(grant|allow)|administrator|التحكم في حساب المستخدم/i, reason: "permission_escalation" },
  { re: /keepass|1password|bitwarden|lastpass|dashlane|keeper|credential manager|credentialuibroker|windows hello|authenticator|paypal|wallet|مدير كلمات المرور|kennwortverwaltung/i, reason: "credential_store" },
  { re: /^(consent|lsass|logonui|credwiz)$/i, reason: "permission_escalation" },
  { re: /delete.*(permanent|all)|format (disk|drive)|factory reset|حذف نهائي/i, reason: "destructive" },
];

export function protectedReason(text: string): string | undefined {
  for (const p of PROTECTED_PATTERNS) if (p.re.test(text)) return p.reason;
  return undefined;
}

/** Block interaction with protected windows/elements; pause for the user. */
export function checkProtected(action: ComputerAction, window?: WindowInfo, element?: UiElement): string | undefined {
  if (action.kind === "list_windows") return undefined;
  if (element?.isPassword) return "password_field";
  const texts = [window?.title ?? "", window?.appName ?? "", element?.name ?? "", element?.role ?? ""];
  for (const t of texts) { const r = protectedReason(t); if (r) return r; }
  return undefined;
}

const ALLOWED_SHORTCUTS = new Set(["ctrl+c","ctrl+v","ctrl+x","ctrl+z","ctrl+y","ctrl+a","ctrl+s","ctrl+f","tab","shift+tab","enter","escape","arrowup","arrowdown","arrowleft","arrowright","home","end","pageup","pagedown","ctrl+tab","ctrl+home","ctrl+end"]);
export function shortcutAllowed(keys: string[]): boolean {
  return ALLOWED_SHORTCUTS.has(keys.map((k) => k.toLowerCase()).join("+"));
}

/* ---------- Phase 5.3: risk tiers (after Freefall's safety gate) ---------- */

/** A target named like this may send, delete, pay, confirm or install: it always asks. */
const RISKY_NAME = /send|submit|delete|remove|erase|discard|pay|buy|purchase|order|checkout|confirm|post\b|publish|share|transfer|install|uninstall|run\b|allow|accept|agree|yes\b|ok\b|apply|save|overwrite|reply|sign|إرسال|ارسال|أرسل|ارسل|حذف|احذف|إزالة|ازالة|دفع|ادفع|شراء|اشتر|تأكيد|تاكيد|أكد|نشر|انشر|مشاركة|تثبيت|موافق|نعم|حفظ|senden|löschen|entfernen|bezahlen|kaufen|bestellen|bestätigen|veröffentlichen|teilen|installieren|speichern|zustimmen|übernehmen/i;
/** Keys that only move focus, select, copy, search or undo. Enter (may send), paste, cut and save are not here. */
const LOW_RISK_KEYS = new Set(["tab","shift+tab","escape","arrowup","arrowdown","arrowleft","arrowright","home","end","pageup","pagedown","ctrl+tab","ctrl+home","ctrl+end","ctrl+c","ctrl+a","ctrl+f","ctrl+z","ctrl+y"]);

/** Input that cannot send, delete, pay or sign in: allowed without a prompt when the user set computerUse to allow.
 * `element` is the inspected target of a click/type. Unnamed elements and anything with a risky name ask. */
export function lowRiskInput(action: ComputerAction, element?: Pick<UiElement, "name" | "role" | "isPassword">): boolean {
  switch (action.kind) {
    case "focus":
    case "scroll":
      return true;
    case "keyboard_shortcut":
      return LOW_RISK_KEYS.has(action.keys.map((k) => k.toLowerCase()).join("+"));
    case "click":
    case "type": {
      const name = element?.name.trim() ?? "";
      if (!element || !name || element.isPassword || RISKY_NAME.test(name) || protectedReason(name)) return false;
      if (action.kind === "click") return true;
      // One plain line into an ordinary edit field: a line break would press Enter mid-text.
      return element.role === "edit" && !/[\r\n\u2028\u2029]/.test(action.text) && !protectedReason(action.text);
    }
    default:
      return false;
  }
}

export const MAX_WORKFLOW_STEPS = 50;
export const MAX_TYPE_LENGTH = 4000;
export const MAX_WAIT_MS = 10_000;
export function validateAction(action: ComputerAction): string | undefined {
  if ("windowId" in action && !/^\d{1,12}$/.test(action.windowId)) return "invalid_window_id";
  if (action.kind === "wait" && (!Number.isInteger(action.ms) || action.ms < 0 || action.ms > MAX_WAIT_MS)) return "wait_out_of_range";
  if (action.kind === "type" && action.text.length > MAX_TYPE_LENGTH) return "text_too_long";
  if (action.kind === "keyboard_shortcut" && !shortcutAllowed(action.keys)) return "shortcut_not_allowed";
  if (action.kind === "scroll" && (!Number.isFinite(action.deltaY) || Math.abs(action.deltaY) > 10000)) return "scroll_out_of_range";
  return undefined;
}
