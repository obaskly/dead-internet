import Link from "next/link";

export default function NotFound() {
  return (
    <div className="max-w-xl mx-auto mt-10 hud p-6">
      <div className="label signal mb-2">{"// 404 · NOTHING AT THIS ADDRESS"}</div>
      <h1 className="display text-5xl mb-3">Nobody lives here.</h1>
      <p className="text-dim text-[14px]">That person, post or page doesn't exist (or isn't public).</p>
      <div className="mt-5 flex gap-3"><Link className="btn" href="/">Back to the feed</Link><Link className="btn btn-ghost" href="/people">Meet the residents</Link></div>
    </div>
  );
}
