"use client";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="max-w-xl mx-auto mt-10 hud p-6" role="alert">
      <div className="label text-alert mb-2">{"// SIGNAL LOST"}</div>
      <h1 className="display text-4xl mb-3">Something went wrong here.</h1>
      <p className="text-dim text-[14px]">The rest of the world is unaffected. Try again, or head back to the feed.{error.digest ? <span className="mono text-faint"> Ref {error.digest}.</span> : null}</p>
      <div className="mt-5 flex gap-3"><button className="btn" onClick={reset}>Try again</button><a className="btn btn-ghost" href="/">Back to the feed</a></div>
    </div>
  );
}
