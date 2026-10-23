import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Short, prefixed, lowercase-alnum id, e.g. `pst_k3f9a1xz`. Readable inside prompts. */
export function newId(prefix: string, len = 8): string {
  const bytes = randomBytes(len);
  let s = "";
  for (const b of bytes) s += ALPHABET[b % 36];
  return `${prefix}_${s}`;
}

export const ID = {
  character: () => newId("chr"),
  post: () => newId("pst"),
  event: () => newId("evt"),
  message: () => newId("msg"),
  conversation: () => newId("cnv"),
  community: () => newId("com"),
  storyline: () => newId("str"),
  memory: () => newId("mem"),
  goal: () => newId("gol"),
  claim: () => newId("clm"),
  job: () => newId("job"),
  action: () => newId("act"),
  notification: () => newId("ntf"),
  user: () => newId("usr"),
  correlation: () => newId("cor", 6),
};
