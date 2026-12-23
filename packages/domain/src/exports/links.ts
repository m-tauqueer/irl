/** What a post address identifies, the same however the address was written. Null when it is not a post of a known site. */
export function postLinkKey(url: string | null | undefined): string | null {
  if (!url || url.length > 2000) return null;
  let address: URL;
  try { address = new URL(url); } catch { return null; }
  const host = address.hostname.toLowerCase(), parts = address.pathname.split("/").filter(Boolean);
  const site = ["x", "twitter", "instagram", "linkedin"].find((name) => host === `${name}.com` || host.endsWith(`.${name}.com`));
  if (site === "x" || site === "twitter") return parts[1] === "status" && /^\d{1,20}$/.test(parts[2] ?? "") ? `x:${parts[2]}` : null;
  if (site === "instagram") {
    const at = parts.findIndex((part) => part === "p" || part === "reel" || part === "tv");
    const code = at === 0 || at === 1 ? parts[at + 1] ?? "" : "";
    // Private accounts add characters after the same eleven.
    return /^[A-Za-z0-9_-]{10,60}$/.test(code) ? `instagram:${code.slice(0, 11)}` : null;
  }
  if (site === "linkedin") {
    const last = (parts[0] === "posts" ? parts[1] : parts[0] === "feed" && parts[1] === "update" ? parts[2] : undefined) ?? "";
    // The three kinds have numbers of their own, so the kind is part of the key.
    const match = /(?:^|[-_:])(activity|share|ugcPost)[-:](\d{19})(?:-[\w-]{0,20})?$/.exec(last.slice(-120).replaceAll("%3A", ":"));
    return match ? `linkedin:${match[1]}:${match[2]}` : null;
  }
  return null;
}
