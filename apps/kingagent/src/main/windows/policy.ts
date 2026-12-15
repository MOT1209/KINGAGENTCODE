/** Computer permission policy (Phase 5): per-action approval, protected areas.
 * Never automate credential entry, payment, security or recovery interfaces. */
import type { ComputerAction, UiElement, WindowInfo } from "../../shared/computer";

export const COMPUTER_CAPABILITIES = [
  "computer.list_windows","computer.inspect_window","computer.capture_screen",
  "computer.inspect_ui","computer.click","computer.type",
  "computer.keyboard_shortcut","computer.scroll","computer.execute_workflow",
] as const;

/** Read-only inventory is restricted-read; everything else needs approval. */
export function approvalRequired(action: ComputerAction): boolean {
  return action.kind !== "list_windows";
}

const PROTECTED_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /password|passwd|credential|sign[\s-]?in|log[\s-]?in|authenticat|two[\s-]?factor|otp|كلمة المرور|تسجيل الدخول|passwort|anmeldung/i, reason: "authentication" },
  { re: /payment|checkout|pay now|credit card|bank|transfer money|دفع|بطاقة ائتمان|zahlung|kreditkarte/i, reason: "payment" },
  { re: /account recovery|reset password|security settings|windows security|antivirus|firewall|استرداد الحساب|إعدادات الأمان|sicherheitseinstellungen/i, reason: "security" },
  { re: /user account control|permission.*(grant|allow)|administrator|التحكم في حساب المستخدم/i, reason: "permission_escalation" },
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

const ALLOWED_SHORTCUTS = new Set(["ctrl+c","ctrl+v","ctrl+x","ctrl+z","ctrl+y","ctrl+a","ctrl+s","ctrl+f","tab","shift+tab","enter","escape","arrowup","arrowdown","arrowleft","arrowright","home","end","pageup","pagedown"]);
export function shortcutAllowed(keys: string[]): boolean {
  return ALLOWED_SHORTCUTS.has(keys.map((k) => k.toLowerCase()).join("+"));
}

export const MAX_WORKFLOW_STEPS = 50;
export const MAX_TYPE_LENGTH = 4000;
export function validateAction(action: ComputerAction): string | undefined {
  if (action.kind === "type" && action.text.length > MAX_TYPE_LENGTH) return "text_too_long";
  if (action.kind === "keyboard_shortcut" && !shortcutAllowed(action.keys)) return "shortcut_not_allowed";
  if (action.kind === "scroll" && (!Number.isFinite(action.deltaY) || Math.abs(action.deltaY) > 10000)) return "scroll_out_of_range";
  return undefined;
}
