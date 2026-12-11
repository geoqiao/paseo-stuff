import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveDshHome(value: string | undefined, cwd = process.cwd(), userHome = homedir()): string {
  const trimmed = value?.trim();
  if (!trimmed) return join(userHome, ".dsh");
  if (trimmed === "~") return userHome;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return join(userHome, trimmed.slice(2));
  return resolve(cwd, trimmed);
}
