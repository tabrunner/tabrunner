/**
 * Passwords and keys an MCP client types by name. Its stdio proxy reads them from the user's own
 * secrets file and sends them with each direct-control request, so this side can keep every value
 * out of the transcript the panel shows and a later run replays to its model.
 */
export type Secrets = Record<string, string>;

// The daemon keeps a twin in packages/mcp/src/secrets.ts: that package ships alone.

/** The secrets a bridge request carries. Anything that is not a name with a value is dropped. */
export function secretsParam(value: unknown): Secrets {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (pair): pair is [string, string] => typeof pair[1] === "string" && pair[1] !== "",
    ),
  );
}

/** Swap each secret's value for its name. Longest first, so a value inside another stays hidden. */
export function maskSecrets(text: string, secrets: Secrets): string {
  const byLength = Object.entries(secrets).sort(([, a], [, b]) => b.length - a.length);
  for (const [name, value] of byLength) text = text.replaceAll(value, `<secret>${name}</secret>`);
  return text;
}

/** The same mask over a step's args, which can nest strings in arrays and objects. */
export function maskArgs(args: Record<string, unknown>, secrets: Secrets): Record<string, unknown> {
  const mask = (value: unknown): unknown => {
    if (typeof value === "string") return maskSecrets(value, secrets);
    if (Array.isArray(value)) return value.map(mask);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v)]));
    return value;
  };
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, mask(v)]));
}
