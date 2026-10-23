import { db, viewerOf } from "@/server/http";
import { getEvents, getLiveSnapshot, latestEventSeq } from "@/server/queries/world";
import { unreadTotal } from "@/server/queries/messages";
import { clientKey } from "@/server/ratelimit";

const open = new Map<string, number>();
const MAX_STREAMS_PER_CLIENT = 8;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Server-Sent Events: new public events as they happen, plus a heartbeat with the clock and AI state. Private data only for the signed-in viewer. */
export async function GET(req: Request) {
  const ip = clientKey(req);
  if ((open.get(ip) ?? 0) >= MAX_STREAMS_PER_CLIENT) return new Response("Too many open live connections.", { status: 429, headers: { "Retry-After": "15" } });
  open.set(ip, (open.get(ip) ?? 0) + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const n = (open.get(ip) ?? 1) - 1;
    if (n <= 0) open.delete(ip);
    else open.set(ip, n);
  };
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
          const s = getLiveSnapshot(d);
          send("tick", { sim: s.sim, mode: s.mode, ai: { message: s.aiMessage }, residents: s.residents, activeRecently: s.activeRecently, posts: s.posts, events: s.events, workerAlive: s.workerAlive });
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
        release();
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
      release();
      timers.forEach(clearInterval);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
