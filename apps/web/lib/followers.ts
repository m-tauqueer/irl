import { load, type Loaded } from "./api";
import type { FollowerPage } from "./analytics";
import { apiQuery, type Selection } from "./range";

const PAGES = 5;
/** Follower change with up to 500 stored observations, read page by page at one pinned knowledge cutoff. */
export async function loadFollowers(scopeId: string, selection: Selection, start: string | null = null): Promise<Loaded<FollowerPage>> {
  const path = (cursor: string | null) => `/scopes/${encodeURIComponent(scopeId)}/audience?${apiQuery(selection, { limit: "100", cursor })}`;
  const first = await load<FollowerPage>(path(start));
  if (!first.ok) return first;
  const items = [...first.data.observations.items];
  let nextCursor = first.data.observations.nextCursor;
  for (let page = 1; page < PAGES && nextCursor; page += 1) {
    const more = await load<FollowerPage>(path(nextCursor));
    if (!more.ok) return more;
    items.push(...more.data.observations.items);
    nextCursor = more.data.observations.nextCursor;
  }
  return { ok: true, data: { ...first.data, observations: { items, nextCursor } } };
}
