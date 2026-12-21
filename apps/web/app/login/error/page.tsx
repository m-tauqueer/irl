import { Card } from "../../ui";

export const metadata = { title: "Sign-in did not complete" };
export default async function LoginErrorPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const reason = (await searchParams).reason;
  const message =
    reason === "domain"
      ? "That Google account is not on an approved company domain."
      : reason === "state"
        ? "The sign-in attempt expired or did not match this browser."
        : "Sign-in is not available right now. Try again; if it keeps failing, the operator may need to check the sign-in configuration.";
  return <Card>
    <h1>Sign-in did not complete</h1>
    <p>{message}</p>
    <p><a className="btn" href="/login">Try again</a></p>
  </Card>;
}
