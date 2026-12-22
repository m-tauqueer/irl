import { Suspense, type ReactNode } from "react";
import { cookies } from "next/headers";
import { Skeleton } from "../../ui";

/**
 * A loading picture while the page is read. The page then arrives in pieces that a script puts in place, so a browser
 * that has not shown that it runs scripts gets the whole page at once instead of a picture that never goes away.
 */
export default async function ScopeLayout({ children }: { children: ReactNode }) {
  return (await cookies()).has("irl_js") ? <Suspense fallback={<Skeleton label="Loading this workspace" />}>{children}</Suspense> : children;
}
