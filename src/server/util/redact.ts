/**
 * Anything that might end up in a log line, an API response or an error message goes through
 * `redact()` first. Registered secrets (loaded API keys) are masked verbatim, and anything that
 * looks like an Anthropic key is masked by pattern.
 */
const registered = new Set<string>();
const KEY_PATTERN = /sk-ant-[A-Za-z0-9_\-]{6,}/g;
const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._\-]{12,}/gi;

export function registerSecret(secret: string | undefined | null): void {
  if (secret && secret.length >= 8) registered.add(secret);
}

export function redact(input: unknown): string {
  let s: string;
  if (typeof input === "string") s = input;
  else if (input instanceof Error) s = input.message;
  else {
    try {
      s = JSON.stringify(input);
    } catch {
      s = String(input);
    }
  }
  for (const secret of registered) {
    if (s.includes(secret)) s = s.split(secret).join("[redacted-key]");
  }
  return s.replace(KEY_PATTERN, "sk-ant-…[redacted]").replace(BEARER_PATTERN, "$1[redacted]");
}

export function resetRegisteredSecretsForTests(): void {
  registered.clear();
}
