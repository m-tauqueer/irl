import { Empty } from "./ui";

/** Why a page has no data. An unknown, foreign or removed record gives the same answer, so it confirms nothing. */
export function Unavailable({ code, title }: { code: string; title: string }) {
  if (code === "UNAUTHENTICATED") return <><h1>{title}</h1><Empty title="Sign in to continue" action={<a className="btn btn-primary" href="/login">Sign in</a>}>Your session has ended or you have not signed in.</Empty></>;
  if (code === "SERVICE_UNAVAILABLE" || code === "INTERNAL_ERROR") return <><h1>{title}</h1><Empty title="The service did not answer" action={<a className="btn" href="">Try again</a>}>Stored data is not lost. Wait a moment, then reload this page.</Empty></>;
  if (code === "VALIDATION_ERROR") return <><h1>{title}</h1><Empty title="That request is not valid" action={<a className="btn" href="/scopes">Choose a scope</a>}>The address or the selected range could not be used. Ranges cover at most 366 days and cannot end in the future.</Empty></>;
  return <><h1>{title}</h1><Empty title="Not available" action={<a className="btn" href="/scopes">Choose a scope</a>}>This record or scope does not exist, or you do not have access to it.</Empty></>;
}
