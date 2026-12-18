import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

/**
 * Passwords and keys a client can type by name. The model only ever holds the name: the value
 * goes from this client's own stdio proxy to the browser field, and every answer masks it.
 * The same idea as Playwright MCP's `--secrets` file, so a dotenv file works for both.
 */
export type Secrets = Record<string, string>;

// The extension keeps a twin in apps/extension/src/modules/bridge/secrets.ts: this package ships alone.

/** Where the proxy puts its secrets on each tool call. `_meta` never reaches the model. */
export const SECRETS_META = "app.tabrunner/secrets";

/** Read TABRUNNER_SECRETS_FILE once, at proxy start. A wrong path stops the server with the fix. */
export function loadSecrets(path = process.env.TABRUNNER_SECRETS_FILE): Secrets {
  if (!path) return {};
  const file = resolve(path);
  try {
    return onlyValues(parseEnv(readFileSync(file, "utf8")));
  } catch (error) {
    throw new Error(
      `TABRUNNER_SECRETS_FILE could not be read (${file}): ${error instanceof Error ? error.message : String(error)}. Fix the path in this MCP server's config and restart the MCP client.`,
      { cause: error },
    );
  }
}

/** The secrets a tool call carries. Anything that is not a name with a value is dropped. */
export function secretsFrom(meta: Record<string, unknown> | undefined): Secrets {
  const value = meta?.[SECRETS_META];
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
