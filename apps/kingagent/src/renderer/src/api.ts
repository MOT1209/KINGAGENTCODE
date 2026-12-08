import type { KingApi } from "../../preload";

declare global {
  interface Window {
    king: KingApi;
  }
}

export const king = window.king;

export function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // Electron prefixes errors thrown in ipcMain handlers.
  return msg.replace(/^Error invoking remote method '[^']+': ([A-Za-z]*Error: )?/, "");
}

export function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}
