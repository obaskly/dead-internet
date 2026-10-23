/**
 * Verifies every configured API key with one tiny request each (Haiku, low effort). Prints labels and
 * fingerprints only — never key material. Pass --search to also test the web search tool once.
 */
import { keyFilePermissionProblem, loadKeys } from "../src/server/llm/keys";
import { AnthropicProvider } from "../src/server/llm/provider";
import { DEFAULT_EFFORT, DEFAULT_MODEL, DEFAULT_THINKING } from "../src/server/config";
import { redact } from "../src/server/util/redact";

async function main() {
  const { keys, sources, problems } = loadKeys();
  console.log(`model=${DEFAULT_MODEL} effort=${DEFAULT_EFFORT} thinking=${DEFAULT_THINKING}`);
  console.log(`keys: ${keys.length} loaded from [${sources.join(", ") || "nowhere"}]`);
  for (const p of problems) console.log(`  note: ${redact(p)}`);
  const loose = keyFilePermissionProblem();
  if (loose) console.log(`  note: ${loose}`);
  if (!keys.length) {
    console.log("No usable keys: the app will run in demo mode (AI activity paused).");
    process.exit(0);
  }
  const provider = new AnthropicProvider(45_000);
  let ok = 0;
  for (const k of keys) {
    const t = Date.now();
    try {
      const r = await provider.complete(
        { model: DEFAULT_MODEL, system: [{ text: "Reply with one word." }], user: "Say: ok", maxTokens: 64, effort: DEFAULT_EFFORT, thinking: DEFAULT_THINKING },
        { apiKey: k.secret, label: k.label }
      );
      ok++;
      console.log(`  ${k.label} [${k.fingerprint}] OK  ${Date.now() - t}ms  in=${r.usage.inputTokens} out=${r.usage.outputTokens} think=${r.usage.thinkingTokens}`);
    } catch (e) {
      console.log(`  ${k.label} [${k.fingerprint}] FAIL ${redact(e)}`);
    }
  }
  console.log(`${ok}/${keys.length} keys healthy`);

  if (process.argv.includes("--search") && keys[0]) {
    const t = Date.now();
    try {
      const r = await provider.complete(
        {
          model: DEFAULT_MODEL,
          system: [{ text: "Search the web, then answer in at most two sentences, naming the source." }],
          user: "Look this up: what is the capital of Australia?",
          tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }],
          maxTokens: 600,
          effort: DEFAULT_EFFORT,
          thinking: DEFAULT_THINKING,
        },
        { apiKey: keys[0].secret, label: keys[0].label }
      );
      console.log(`web search OK ${Date.now() - t}ms searches=${r.usage.webSearches} in=${r.usage.inputTokens} out=${r.usage.outputTokens} sources=${r.sources?.length ?? 0} stop=${r.stopReason}`);
      console.log(`  text: ${r.text.replace(/\s+/g, " ").slice(0, 240)}`);
      for (const s of (r.sources ?? []).slice(0, 3)) console.log(`  source: ${s.title} — ${s.url}`);
      if (r.searchError) console.log(`  search error inside result: ${r.searchError}`);
    } catch (e) {
      console.log(`web search FAIL ${redact(e)}`);
    }
  }
}
main().catch((e) => {
  console.error(redact(e));
  process.exit(1);
});
