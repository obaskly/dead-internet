import { db, viewerOf } from "@/server/http";
import { unreadTotal } from "@/server/queries/messages";
import { clientKey } from "@/server/ratelimit";
import { getLiveHub } from "@/server/live";

const open = new Map<string, number>();
const MAX_STREAMS_PER_CLIENT = 8;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Server-Sent Events: new public events as they happen, plus a heartbeat with the clock and AI state. Private data only for the
 * signed-in viewer. The world itself is read once per tick by the shared LiveHub, not once per connection.
 */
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
  const hub = getLiveHub();
  let lastDmCount = viewer ? unreadTotal(d, viewer.charId) : 0;
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  let ping: NodeJS.Timeout | null = null;

  const shutdown = (controller?: ReadableStreamDefaultController) => {
    closed = true;
    release();
    unsubscribe?.();
    unsubscribe = null;
    if (ping) clearInterval(ping);
    ping = null;
    try {
      controller?.close();
    } catch {
      /* already closed */
    }
  };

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
      unsubscribe = hub.subscribe({
        onEvent: (e) => send("world", e),
        onTick: (s) => send("tick", { sim: s.sim, mode: s.mode, ai: { message: s.aiMessage }, residents: s.residents, activeRecently: s.activeRecently, posts: s.posts, events: s.events, workerAlive: s.workerAlive }),
        onPoll: viewer
          ? () => {
              const n = unreadTotal(d, viewer.charId);
              if (n !== lastDmCount) {
                send("dm", { unread: n, increased: n > lastDmCount });
                lastDmCount = n;
              }
            }
          : undefined,
      });
      send("hello", { seq: hub.seq, signedIn: !!viewer });
      ping = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(`: ping\n\n`));
        } catch {
          closed = true;
        }
      }, 20000);
      req.signal.addEventListener("abort", () => shutdown(controller));
    },
    cancel() {
      shutdown();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
