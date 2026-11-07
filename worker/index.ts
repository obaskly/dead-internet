/**
 * The simulation worker: the only process that talks to the model provider.
 * It owns the scheduler, the API-key manager and the (optional) bucket backups. The web app only reads/writes
 * the shared database, so the world keeps living whether or not anyone has a browser open.
 */
import { closeDb, getDb, isFresh } from "../src/server/db";
import { PATHS, DEFAULT_MODEL } from "../src/server/config";
import { readClock, simNow } from "../src/server/clock";
import { secretWarnings } from "../src/server/operatorCookie";
import { getSettings } from "../src/server/settings";
import { KeyManager, keyFilePermissionProblem, loadKeys } from "../src/server/llm/keys";
import { LlmGateway } from "../src/server/llm/gateway";
import { AnthropicProvider } from "../src/server/llm/provider";
import { Engine } from "../src/server/sim/engine";
import { reconcileOnStart } from "../src/server/sim/reconcile";
import { ensureWorldId, seedWorld } from "../src/server/seed/world";
import { applyArchetypes } from "../src/server/seed/archetypes";
import { applyNewcomers } from "../src/server/seed/newcomers";
import { applyTownLife } from "../src/server/seed/townlife";
import { applyKin } from "../src/server/seed/kin";
import { applyBank } from "../src/server/seed/bank";
import { ensureHomes } from "../src/server/town/homes";
import { getFlag, setFlag } from "../src/server/settings";
import { generateResidents } from "../src/server/seed/generator";
import { objectStoreFromEnv } from "../src/server/storage/bucket";
import { BackupService } from "../src/server/storage/backup";
import { NewsService } from "../src/server/news/service";
import { logger } from "../src/server/util/log";
import { redact } from "../src/server/util/redact";

const log = logger("worker");

async function main() {
  const db = getDb();
  log.info("database ready", { path: PATHS.dbPath });

  if (isFresh(db)) {
    const r = seedWorld(db);
    log.info("seeded a new world", r as unknown as Record<string, unknown>);
  }
  ensureWorldId(db);
  const wild = applyArchetypes(db);
  if (wild.applied) log.info("gave the wild residents their quirks", wild as unknown as Record<string, unknown>);
  const newcomers = applyNewcomers(db);
  if (newcomers.added.length) log.info("welcomed newcomers to the town", newcomers as unknown as Record<string, unknown>);
  const homes = ensureHomes(db);
  if (homes) log.info("gave residents their addresses", { homes });
  const townLife = applyTownLife(db);
  if (townLife.applied) log.info("introduced neighbours and workmates", townLife as unknown as Record<string, unknown>);
  const bank = applyBank(db);
  if (bank.applied) log.info("opened the bank and gave it an analyst");
  const kin = applyKin(db);
  if (kin.applied) log.info("gave residents their children, a baby on the way and a wedding", kin as unknown as Record<string, unknown>);
  const generation = process.env.WORLD_GENERATION?.trim();
  if (generation && !getFlag(db, "world.generation")) setFlag(db, "world.generation", generation); // this world was born under it (prestart wiped anything older)

  const loaded = loadKeys();
  for (const p of loaded.problems) log.warn(`key file note: ${redact(p)}`);
  for (const w of secretWarnings()) log.warn(`security note: ${w}`);
  const loose = keyFilePermissionProblem();
  if (loose) log.warn(`key file note: ${loose}`);
  const keys = new KeyManager(loaded.keys, { perKeyConcurrency: () => getSettings(db)["llm.perKeyConcurrency"] });
  const gateway = new LlmGateway({ db, provider: new AnthropicProvider(), keys });
  gateway.persistKeyStatus();
  if (!loaded.keys.length) log.warn("No usable API keys found: running in DEMO MODE (the seeded world is browsable; autonomous AI activity is paused).");
  else log.info(`${loaded.keys.length} API key(s) loaded from [${loaded.sources.join(", ")}]`, { model: getSettings(db)["llm.model"] || DEFAULT_MODEL, effort: getSettings(db)["llm.effort"] });

  const store = objectStoreFromEnv();
  const backup = store ? new BackupService(db, store) : null;
  log.info(store ? `bucket backups enabled (${store.describe()})` : "bucket backups not configured (set BUCKET_* variables to enable)");

  const engine = new Engine({ db, gateway, populate: (n) => generateResidents(db, n), background: backup, news: new NewsService(db) });
  const lock = await engine.acquireLock();
  if (!lock.ok) {
    log.error("another worker is already running against this database; exiting");
    process.exit(1);
  }
  const rec = reconcileOnStart(db, Date.now(), lock.previousHeartbeat);
  const clock = readClock(db);
  const offsetS = Math.round((simNow(db) - Date.now()) / 1000);
  if (clock.speed === 1) log.info(Math.abs(offsetS) <= 2 ? "world clock = real UTC" : `world clock is NOT real UTC: ${offsetS}s off`, { speed: clock.speed, running: !!clock.running });
  else log.info(`world clock is compressed (x${clock.speed}): its date drifts from the real one`, { speed: clock.speed });
  if (rec.offlineMs > 60_000) log.info("reconciled after downtime", rec as unknown as Record<string, unknown>);
  engine.start();

  let closing = false;
  const shutdown = async (sig: string) => {
    if (closing) return;
    closing = true;
    log.info(`received ${sig}`);
    await engine.stop();
    await backup?.finalFlush();
    closeDb();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { err: redact(e) }));
}

main().catch((e) => {
  console.error(redact(e));
  process.exit(1);
});
