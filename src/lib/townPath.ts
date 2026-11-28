/**
 * Walking on the town's roads: the graph the server sends (points on the middle of the streets, and which pairs are joined) and the
 * shortest way from one point to another. Shared by the browser (people walk it) and the server (the cats pick where to go).
 */

export interface RoadGraph {
  nodes: [number, number][];
  /** for each node, who it is joined to and how far */
  adj: { to: number; w: number }[][];
}

export function roadGraph(nodes: [number, number][], edges: [number, number, number][]): RoadGraph {
  const adj: RoadGraph["adj"] = nodes.map(() => []);
  for (const [a, b] of edges) {
    const w = Math.hypot(nodes[a][0] - nodes[b][0], nodes[a][1] - nodes[b][1]);
    adj[a].push({ to: b, w });
    adj[b].push({ to: a, w });
  }
  return { nodes, adj };
}

/** A binary min-heap of [priority, node], so a route across the whole town costs a few hundred steps. */
class Heap {
  private a: [number, number][] = [];
  get size() {
    return this.a.length;
  }
  push(p: number, v: number) {
    const a = this.a;
    a.push([p, v]);
    let i = a.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (a[up][0] <= a[i][0]) break;
      [a[up], a[i]] = [a[i], a[up]];
      i = up;
    }
  }
  pop(): number {
    const a = this.a;
    const top = a[0][1];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/** The key of the edge between two nodes, either way round (for `blocked`). */
export function edgeKey(a: number, b: number, count: number): number {
  return Math.min(a, b) * count + Math.max(a, b);
}

/**
 * The nodes to walk through, both ends included. Empty when there is no way (the tests insist there always is one). `blocked` holds edges
 * (`edgeKey`) that may not be used: a road dug up for works, for a vehicle.
 */
export function findPath(g: RoadGraph, from: number, to: number, blocked?: ReadonlySet<number>): number[] {
  if (from === to) return [from];
  if (!g.nodes[from] || !g.nodes[to]) return [];
  const dist = new Float64Array(g.nodes.length).fill(Infinity);
  const prev = new Int32Array(g.nodes.length).fill(-1);
  const done = new Uint8Array(g.nodes.length);
  const [tx, tz] = g.nodes[to];
  const h = (n: number) => Math.hypot(g.nodes[n][0] - tx, g.nodes[n][1] - tz);
  const open = new Heap();
  dist[from] = 0;
  open.push(h(from), from);
  while (open.size) {
    const n = open.pop();
    if (done[n]) continue;
    if (n === to) break;
    done[n] = 1;
    for (const e of g.adj[n]) {
      if (blocked && blocked.size && blocked.has(edgeKey(n, e.to, g.nodes.length))) continue;
      const d = dist[n] + e.w;
      if (d < dist[e.to]) {
        dist[e.to] = d;
        prev[e.to] = n;
        open.push(d + h(e.to), e.to);
      }
    }
  }
  if (prev[to] < 0) return [];
  const out: number[] = [];
  for (let n = to; n >= 0; n = prev[n]) out.push(n);
  return out.reverse();
}

/** How many nodes can be reached from this one: the whole graph, when the roads are all joined up. */
export function reachable(g: RoadGraph, from: number, blocked?: ReadonlySet<number>): number {
  const seen = new Uint8Array(g.nodes.length);
  const stack = [from];
  seen[from] = 1;
  let n = 0;
  while (stack.length) {
    const c = stack.pop()!;
    n++;
    for (const e of g.adj[c]) if (!seen[e.to] && !(blocked && blocked.has(edgeKey(c, e.to, g.nodes.length)))) {
      seen[e.to] = 1;
      stack.push(e.to);
    }
  }
  return n;
}
