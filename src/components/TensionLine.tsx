/** How the temperature between two people moved, message by message: red up for sharp words, green down for kind ones. */
export function TensionLine({ heat }: { heat: number[] }) {
  if (heat.length < 3) return null; // two bars say nothing
  const data = heat.slice(-90);
  const W = 640;
  const H = 70;
  const bw = Math.max(3, Math.min(14, (W / data.length) * 0.62));
  const gap = Math.min(bw * 0.45, 6);
  const x0 = (W - (data.length * bw + (data.length - 1) * gap)) / 2; // short histories sit in the middle instead of at the two edges
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label="How tense it was between them, message by message">
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="#3dffa0" strokeOpacity=".18" strokeDasharray="2 5" />
        {data.map((h, i) => {
          const x = x0 + i * (bw + gap);
          const len = Math.max(2, (Math.abs(h) / 2) * (H / 2 - 3));
          const up = h > 0;
          return <rect key={i} x={x} y={up ? H / 2 - len : H / 2} width={bw} height={h === 0 ? 2 : len} fill={h === 0 ? "#8a9a92" : up ? "#ff4d5e" : "#3dffa0"} opacity={h === 0 ? 0.5 : 0.85} />;
        })}
      </svg>
      <figcaption className="label mt-1.5 flex justify-between"><span>earliest</span><span>sharper ↑ &nbsp; kinder ↓</span><span>latest</span></figcaption>
    </figure>
  );
}
