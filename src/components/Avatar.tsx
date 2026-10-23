import { hashString } from "@/server/util/rng";

const PALETTE = ["#3dffa0", "#5ad7ff", "#ffb020", "#c792ff", "#ff7a90", "#9cf26b", "#ffd36e", "#6ee7d8"];

/** A deterministic glyph per person: a mirrored 5×5 cell pattern in a chamfered frame. Pure SVG, no images. */
export function Avatar({ seed, size = 40, human = false, title }: { seed: string; size?: number; human?: boolean; title?: string }) {
  const h = hashString(seed || "x");
  const h2 = hashString(`${seed}#2`);
  const color = PALETTE[h % PALETTE.length];
  const accent = PALETTE[(h2 >>> 3) % PALETTE.length];
  const cells: [number, number][] = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (((h2 >>> (y * 3 + x)) & 1) === 1 || (x === 2 && (h >>> y) & 1)) {
    cells.push([x, y]);
    if (x < 2) cells.push([4 - x, y]);
  }
  const c = 5;
  return (
    <svg width={size} height={size} viewBox="0 0 50 50" role="img" aria-label={title ?? "avatar"} className="shrink-0">
      <defs>
        <clipPath id={`c${h}`}><polygon points="0,6 6,0 50,0 50,44 44,50 0,50" /></clipPath>
      </defs>
      <g clipPath={`url(#c${h})`}>
        <rect width="50" height="50" fill="#070c10" />
        <rect width="50" height="50" fill={color} opacity="0.07" />
        {cells.map(([x, y], i) => (
          <rect key={i} x={5 + x * 8} y={5 + y * 8} width={7} height={7} fill={i % 7 === 0 ? accent : color} opacity={0.92 - (i % 3) * 0.12} />
        ))}
      </g>
      <polygon points="0,6 6,0 50,0 50,44 44,50 0,50" fill="none" stroke={human ? "#ffb020" : color} strokeOpacity={human ? 0.9 : 0.45} strokeWidth="1.5" />
      {human ? <circle cx="44" cy="6" r="3" fill="#ffb020" /> : null}
      <rect width={c} height={c} fill="none" />
    </svg>
  );
}
