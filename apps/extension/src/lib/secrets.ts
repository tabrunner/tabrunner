/**
 * Passwords and keys an MCP client moves between pages and its project by name. The client's
 * bridge keeps the values; everything its runs and direct sessions return or store shows
 * `<secret>NAME</secret>` instead, so no model, chat or panel history holds them.
 */
export type Secrets = Record<string, string>;

// The daemon keeps a twin of secretsParam and maskSecrets in packages/mcp/src/secrets.ts: that
// package ships alone.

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

/**
 * Key shapes a site shows right after it creates one. ponytail: fixed patterns, so a short
 * password in plain text gets through (the client flags it with save_secret's value),
 * and a long mixed-case id, like a document id in a link, gets hidden. Add a vendor's shape here
 * when it slips past.
 */
const KEY_SHAPE = new RegExp(
  [
    /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
    /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/, // JWT
    /\bSG\.[\w-]{16,}\.[\w-]{16,}/, // SendGrid
    /\b(?:dop_v1_[a-f0-9]{64}|key-[a-f0-9]{32})\b/, // DigitalOcean, Mailgun
    // Anything else long that mixes upper case, lower case and digits: Stripe, OpenAI,
    // Anthropic, GitHub, Slack, npm, Hugging Face, Resend and most generated keys.
    /\b(?=[\w-]*[A-Z])(?=[\w-]*[a-z])(?=[\w-]*\d)[\w-]{32,}/,
  ]
    .map((shape) => shape.source)
    .join("|"),
  "g",
);

/**
 * What a direct session lets out: each value it knows becomes its name, and each new key-shaped
 * string becomes hidden-N, remembered in `session` so the client can save or type it by name.
 */
export function hideSecrets(text: string, session: Map<string, string>): string {
  const masked = maskSecrets(text, Object.fromEntries(session));
  return masked.replace(KEY_SHAPE, (key) => {
    let name = [...session].find(([, value]) => value === key)?.[0];
    if (!name) {
      name = `hidden-${[...session.keys()].filter((k) => k.startsWith("hidden-")).length + 1}`;
      session.set(name, key);
    }
    return `<secret>${name}</secret>`;
  });
}

/** A tool's result as a model and the transcript may see it. */
export function hideResult<T extends { data?: unknown; error?: string }>(
  result: T,
  session: Map<string, string>,
): T {
  return {
    ...result,
    data: hideDeep(result.data, session),
    ...(result.error ? { error: hideSecrets(result.error, session) } : {}),
  };
}

/** Text a model wrote with `<secret>NAME</secret>` in it, with the real values put back. */
export function revealSecrets(text: string, session: Map<string, string>): string {
  return text.replace(
    /<secret>([\w-]+)<\/secret>/g,
    (marker, name: string) => session.get(name) ?? marker,
  );
}

/** A step's args as the transcript keeps them. */
export function hideArgs(
  args: Record<string, unknown>,
  session: Map<string, string>,
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, hideDeep(v, session)]));
}

/** The same over a result, which nests strings in arrays and objects. */
export function hideDeep(value: unknown, session: Map<string, string>): unknown {
  if (typeof value === "string") return hideSecrets(value, session);
  if (Array.isArray(value)) return value.map((item) => hideDeep(item, session));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideDeep(v, session)]));
  return value;
}
