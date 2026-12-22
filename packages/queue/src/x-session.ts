import { openXSession, type XSessionOptions } from "@ca/identity";
import type { CollectionOptions } from "./collection.js";
import { record } from "./record.js";

/** Opens saved X logins for the worker. A refreshed token is single-use, so saving it is repeated while the database is away. */
export function xSessions(options: Omit<XSessionOptions, "persist">): NonNullable<CollectionOptions["openSession"]> {
  return (target) => openXSession({ ...options, persist: record }, target);
}
