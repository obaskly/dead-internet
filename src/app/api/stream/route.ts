import { db, viewerOf } from "@/server/http";
import { getEvents, getStatus, latestEventSeq } from "@/server/queries/world";
import { unreadTotal } from "@/server/queries/messages";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Server-Sent Events: new public events as they happen, plus a heartbeat with the clock and AI state. Private data only for the signed-in viewer. */
export async function GET(req: Request) {
  const enc = new TextEncoder();
  const viewer = viewerOf(req);
  const d = db();
  let last = latestEventSeq(d);
  let lastDmCount = viewer ? unreadTotal(d, viewer.charId) : 0;
  let closed = false;
  let timers: NodeJS.Timeout[] = [];

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      send("hello", { seq: last, signedIn: !!viewer });
      const poll = setInterval(() => {
        try {
          const evs = getEvents(d, { after: last, limit: 60 });
          for (const e of evs) {
            last = Math.max(last, e.seq);
            send("world", e);
          }
          if (viewer) {
            const n = unreadTotal(d, viewer.charId);
            if (n !== lastDmCount) {
              send("dm", { unread: n, increased: n > lastDmCount });
              lastDmCount = n;
            }
          }
        } catch {
          /* transient (e.g. db busy): next tick */
        }
      }, 1200);
      const tick = setInterval(() => {
        try {
          const s = getStatus(d);
          send("tick", { sim: s.sim, mode: s.mode, ai: s.ai, residents: s.population.residents, activeRecently: s.population.activeRecently, posts: s.content.posts, events: s.content.events, workerAlive: s.scheduler.workerAlive });
        } catch {
          /* ignore */
        }
      }, 4000);
      const ping = setInterval(() => {
        if (!closed) controller.enqueue(enc.encode(`: ping\n\n`));
      }, 20000);
      timers = [poll, tick, ping];
      const close = () => {
        closed = true;
        timers.forEach(clearInterval);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener("abort", close);
    },
    cancel() {
      closed = true;
      timers.forEach(clearInterval);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
