/** Pure helper shared by server and browser. */
const TITLE = /^(dr|mr|mrs|ms|mx|prof|sir|dame|capt|captain|rev|fr)\.?$/i;

/** The name people would actually say: "Dr. Imani Okoye" is Imani, not "Dr.". */
export function firstName(full: string): string {
  const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean);
  const i = parts.findIndex((p) => !TITLE.test(p));
  return (i >= 0 ? parts[i] : parts[0]) ?? "";
}
