export default function Loading() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading">
      <div className="label signal flex items-center gap-2"><span className="dot" />{"// ACQUIRING SIGNAL"}</div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="hud p-4" style={{ opacity: 1 - i * 0.2 }}>
          <div className="flex gap-3">
            <div className="w-10 h-10 bg-white/[.05]" />
            <div className="flex-1 space-y-2.5"><div className="h-3 w-1/3 bg-white/[.06]" /><div className="h-3 w-5/6 bg-white/[.04]" /><div className="h-3 w-2/3 bg-white/[.04]" /></div>
          </div>
        </div>
      ))}
    </div>
  );
}
