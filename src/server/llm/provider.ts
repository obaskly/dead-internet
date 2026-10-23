import { wellFormed } from "../util/text";
import Anthropic from "@anthropic-ai/sdk";
import { redact } from "../util/redact";
import type { Effort, ThinkingMode } from "../config";

export interface LlmCallInput {
  model: string;
  system: { text: string; cache?: boolean }[];
  user: string;
  /** JSON schema for structured output (output_config.format). */
  schema?: Record<string, unknown>;
  /** Server tools, e.g. the web search tool. */
  tools?: Record<string, unknown>[];
  maxTokens: number;
  effort: Effort;
  thinking: ThinkingMode;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  thinkingTokens: number;
  /** number of web searches billed in this call */
  webSearches: number;
}

export const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, webSearches: 0 };

export interface LlmCallOutput {
  text: string;
  usage: LlmUsage;
  stopReason: string | null;
  requestId?: string;
  /** The model the API says actually served the request (as opposed to the one we asked for). */
  servedModel?: string;
  /** Parsed from rate-limit headers when present. */
  rateLimit?: { requestsRemaining?: number; resetAt?: number };
  /** Web sources consulted (titles + urls), when the web search tool ran. */
  sources?: { title: string; url: string }[];
  /** An error reported *inside* a search result block (the HTTP call still succeeded). */
  searchError?: string;
}

export type LlmErrorKind = "rate_limited" | "auth" | "server" | "timeout" | "bad_request" | "unknown";

export class LlmError extends Error {
  constructor(public kind: LlmErrorKind, message: string, public status?: number, public retryAfterMs?: number) {
    super(redact(message));
    this.name = "LlmError";
  }
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "server" || this.kind === "timeout";
  }
}

export interface LlmCallContext {
  apiKey: string;
  label: string;
  signal?: AbortSignal;
}

/** The single seam between the simulation and a model vendor. Swap this to change providers. */
export interface LlmProvider {
  name: string;
  complete(input: LlmCallInput, ctx: LlmCallContext): Promise<LlmCallOutput>;
}

function headerGet(headers: unknown, name: string): string | undefined {
  if (!headers) return undefined;
  const h = headers as { get?: (n: string) => string | null | undefined } & Record<string, unknown>;
  if (typeof h.get === "function") return h.get(name) ?? undefined;
  const v = h[name] ?? h[name.toLowerCase()];
  return typeof v === "string" ? v : undefined;
}

function parseRetryAfter(headers: unknown): number | undefined {
  const raw = headerGet(headers, "retry-after");
  if (!raw) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
}

type Block = { type: string; [k: string]: any };

/**
 * The exact request body for one call. Every string goes through `wellFormed` first: a lone UTF-16 surrogate (for
 * example an emoji cut in half by a truncation) serialises to an invalid JSON escape that the API rejects with a 400.
 */
export function buildRequestBody(input: LlmCallInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: input.model,
    max_tokens: input.maxTokens,
    system: input.system.map((s) => ({
      type: "text",
      text: wellFormed(s.text),
      ...(s.cache ? { cache_control: { type: "ephemeral" } } : {}),
    })),
    output_config: {
      effort: input.effort,
      ...(input.schema ? { format: { type: "json_schema", schema: input.schema } } : {}),
    },
    messages: [{ role: "user", content: wellFormed(input.user) }],
    // NOTE: temperature / top_p / top_k are intentionally omitted (not accepted by Haiku 5.5).
  };
  if (input.tools?.length) body.tools = input.tools;
  if (input.thinking === "disabled") body.thinking = { type: "disabled" };
  return body;
}

export class AnthropicProvider implements LlmProvider {
  name = "anthropic";
  private clients = new Map<string, Anthropic>();

  constructor(private timeoutMs = 60_000) {}

  private client(apiKey: string): Anthropic {
    let c = this.clients.get(apiKey);
    if (!c) {
      // retries are owned by our gateway (so a 429 moves to another key instead of hammering the same one)
      c = new Anthropic({ apiKey, maxRetries: 0, timeout: this.timeoutMs });
      this.clients.set(apiKey, c);
    }
    return c;
  }

  async complete(input: LlmCallInput, ctx: LlmCallContext): Promise<LlmCallOutput> {
    const { messages: firstMessages, ...body } = buildRequestBody(input);

    const usage: LlmUsage = { ...ZERO_USAGE };
    const sources = new Map<string, string>();
    let text = "";
    let searchError: string | undefined;
    let stopReason: string | null = null;
    let requestId: string | undefined;
    let servedModel: string | undefined;
    let rateLimit: LlmCallOutput["rateLimit"];
    let messages: unknown[] = firstMessages as unknown[];

    try {
      // Server tools can pause a long turn (`pause_turn`); continue by echoing the assistant content back (max 3 rounds).
      for (let round = 0; round < 3; round++) {
        const { data, response } = await this.client(ctx.apiKey).messages
          .create({ ...body, messages } as unknown as Anthropic.MessageCreateParamsNonStreaming, { signal: ctx.signal })
          .withResponse();
        const content = data.content as unknown as Block[];
        for (const b of content) {
          if (b.type === "text") {
            text += b.text;
            for (const c of (b.citations ?? []) as Block[]) if (c.url) sources.set(c.url, c.title ?? c.url);
          } else if (b.type === "web_search_tool_result") {
            if (Array.isArray(b.content)) {
              for (const r of b.content as Block[]) if (r.url) sources.set(r.url, r.title ?? r.url);
            } else if (b.content?.type === "web_search_tool_result_error") {
              searchError = String(b.content.error_code ?? "error");
            }
          }
        }
        const u = data.usage as unknown as Record<string, any>;
        usage.inputTokens += Number(u.input_tokens ?? 0);
        usage.outputTokens += Number(u.output_tokens ?? 0);
        usage.cacheReadTokens += Number(u.cache_read_input_tokens ?? 0);
        usage.cacheWriteTokens += Number(u.cache_creation_input_tokens ?? 0);
        usage.thinkingTokens += Number(u.output_tokens_details?.thinking_tokens ?? 0);
        usage.webSearches += Number(u.server_tool_use?.web_search_requests ?? 0);
        stopReason = data.stop_reason ?? null;
        requestId = (data as unknown as { id?: string }).id;
        servedModel = (data as unknown as { model?: string }).model ?? servedModel;
        const remaining = Number(headerGet(response.headers, "anthropic-ratelimit-requests-remaining"));
        const resetRaw = headerGet(response.headers, "anthropic-ratelimit-requests-reset");
        const resetAt = resetRaw ? Date.parse(resetRaw) : NaN;
        rateLimit = { requestsRemaining: Number.isFinite(remaining) ? remaining : undefined, resetAt: Number.isFinite(resetAt) ? resetAt : undefined };
        if (stopReason === "pause_turn") {
          messages = [...messages, { role: "assistant", content }];
          continue;
        }
        break;
      }
      return {
        text,
        stopReason,
        requestId,
        servedModel,
        usage,
        rateLimit,
        sources: [...sources].map(([url, title]) => ({ url, title })),
        searchError,
      };
    } catch (e) {
      throw mapError(e);
    }
  }
}

export function mapError(e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new LlmError("timeout", "request timed out");
  if (e instanceof Anthropic.APIUserAbortError) return new LlmError("timeout", "request aborted");
  if (e instanceof Anthropic.APIConnectionError) return new LlmError("server", `connection error: ${redact((e as Error).message)}`);
  if (e instanceof Anthropic.APIError) {
    const status = e.status ?? 0;
    const msg = `${status} ${redact(e.message)}`;
    if (status === 429) return new LlmError("rate_limited", msg, status, parseRetryAfter(e.headers));
    if (status === 401 || status === 403 || status === 402) return new LlmError("auth", msg, status);
    if (status === 400 || status === 404 || status === 413 || status === 422) return new LlmError("bad_request", msg, status);
    if (status === 408 || status === 409 || status >= 500) return new LlmError("server", msg, status, parseRetryAfter(e.headers));
    return new LlmError("unknown", msg, status);
  }
  return new LlmError("unknown", redact(e));
}
