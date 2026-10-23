import { redact } from "./redact";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
/** Read each time (not once at import) so the level can be changed while running, and raised for a single test. */
const threshold = () => ORDER[(process.env.LOG_LEVEL as Level) ?? "info"] ?? 20;
const json = process.env.LOG_FORMAT === "json";

function emit(level: Level, scope: string, msg: string, fields?: Record<string, unknown>) {
  if (ORDER[level] < threshold()) return;
  const ts = new Date().toISOString();
  let line: string;
  if (json) {
    line = JSON.stringify({ ts, level, scope, msg, ...fields });
  } else {
    const extra = fields && Object.keys(fields).length ? " " + JSON.stringify(fields) : "";
    line = `${ts.slice(11, 23)} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}${extra}`;
  }
  line = redact(line);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function logger(scope: string, base: Record<string, unknown> = {}) {
  return {
    debug: (m: string, f?: Record<string, unknown>) => emit("debug", scope, m, { ...base, ...f }),
    info: (m: string, f?: Record<string, unknown>) => emit("info", scope, m, { ...base, ...f }),
    warn: (m: string, f?: Record<string, unknown>) => emit("warn", scope, m, { ...base, ...f }),
    error: (m: string, f?: Record<string, unknown>) => emit("error", scope, m, { ...base, ...f }),
    child: (extra: Record<string, unknown>) => logger(scope, { ...base, ...extra }),
  };
}
export type Logger = ReturnType<typeof logger>;
