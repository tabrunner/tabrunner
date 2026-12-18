import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

/**
 * Passwords and keys move between the page and the project by name. The model only ever holds
 * the name: values travel in `_meta`, which no model sees, and every answer masks them.
 * The project's own `.env` is the store, because the client starts this proxy in the project.
 */
export type Secrets = Record<string, string>;

// The extension keeps a twin in apps/extension/src/lib/secrets.ts: this package ships alone.

/** Where a call carries the values the extension needs to type. */
export const SECRETS_META = "app.tabrunner/secrets";
/** Where the broker hands a saved value back to the proxy, which writes it. */
export const SAVED_META = "app.tabrunner/saved-secret";
/** How a task, a note or an answer names a secret for TabRunner's agent to type. */
export const MARKER = /<secret>([\w-]+)<\/secret>/g;
/** What the extension names a key it found on the page. Only the extension knows its value. */
export const HIDDEN = /^hidden-\d+$/;
/** A name a .env line can hold. */
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The project's `.env`, read on each use, so a value saved or edited mid-session is there. */
export function projectEnvFile(): string {
  return join(process.cwd(), ".env");
}

export function readEnv(file = projectEnvFile()): Secrets {
  return existsSync(file) ? onlyValues(parseEnv(readFileSync(file, "utf8"))) : {};
}

/** Add or replace `NAME=value`, keeping every other line as it was. New files are owner-only. */
export function saveToEnv(name: string, value: string, file = projectEnvFile()): void {
  if (/[\r\n]/.test(value)) throw new Error("A value with a line break can't go in a .env line.");
  const quote = value.includes("'") ? '"' : "'";
  if (value.includes(quote)) throw new Error("A value with both ' and \" can't go in a .env line.");
  const line = `${name}=${quote}${value}${quote}`;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const existing = new RegExp(`^(?:export\\s+)?${name}\\s*=.*$`, "m");
  const next = existing.test(text)
    ? text.replace(existing, () => line)
    : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
  writeFileSync(file, next, { mode: 0o600 });
}

/** A git repo that would commit this file gets a warning. Outside a repo there is nothing to say. */
export function committable(file: string): boolean {
  const check = Bun.spawnSync(["git", "check-ignore", "-q", file], { cwd: process.cwd() });
  return check.exitCode === 1;
}

/** The values a tool call carries. Anything that is not a name with a value is dropped. */
export function secretsFrom(
  meta: Record<string, unknown> | undefined,
  key = SECRETS_META,
): Secrets {
  const value = meta?.[key];
  return value && typeof value === "object" && !Array.isArray(value) ? onlyValues(value) : {};
}

/** Swap each secret's value for its name. Longest first, so a value inside another stays hidden. */
export function maskSecrets(text: string, secrets: Secrets): string {
  const byLength = Object.entries(secrets).sort(([, a], [, b]) => b.length - a.length);
  for (const [name, value] of byLength) text = text.replaceAll(value, `<secret>${name}</secret>`);
  return text;
}

function onlyValues(entries: object): Secrets {
  return Object.fromEntries(
    Object.entries(entries).filter(
      (pair): pair is [string, string] => typeof pair[1] === "string" && pair[1] !== "",
    ),
  );
}
