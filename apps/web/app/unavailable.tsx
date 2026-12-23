import { Empty } from "./ui";

/** Why a page has no data. An unknown, foreign or removed record gives the same answer, so it confirms nothing. */
export function Unavailable({ code, title, section = false }: { code: string; title: string; /** Part of a page that already has its heading. */ section?: boolean }) {
  const Heading = section ? "h2" : "h1";
  if (code === "UNAUTHENTICATED") return <><Heading>{title}</Heading><Empty title="Sign in to continue" action={<a className="btn btn-primary" href="/login">Sign in</a>}>Your session has ended or you have not signed in.</Empty></>;
  if (code === "SERVICE_UNAVAILABLE" || code === "INTERNAL_ERROR") return <><Heading>{title}</Heading><Empty title="The service did not answer" action={<a className="btn" href="">Try again</a>}>Stored data is not lost. Wait a moment, then reload this page.</Empty></>;
  if (code === "VALIDATION_ERROR") return <><Heading>{title}</Heading><Empty title="That request is not valid" action={<a className="btn" href="/scopes">Choose a workspace</a>}>The address or the selected range could not be used, or it holds too much to read at once. Choose a shorter range or one account. Ranges cover at most 366 days and cannot end in the future.</Empty></>;
  return <><Heading>{title}</Heading><Empty title="Not available" action={<a className="btn" href="/scopes">Choose a workspace</a>}>This record or workspace does not exist, or you do not have access to it.</Empty></>;
}
