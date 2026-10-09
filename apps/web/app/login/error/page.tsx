export default async function LoginErrorPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const reason = (await searchParams).reason;
  const message =
    reason === "domain"
      ? "That Google account is not on an approved company domain."
      : reason === "state"
        ? "The sign-in attempt expired or did not match this browser."
        : "Company sign-in is not available until Google is configured for this installation.";
  return (
    <main>
      <h1>Sign-in did not complete</h1>
      <p>{message}</p>
      <p>
        <a href="/login">Try again</a>
      </p>
    </main>
  );
}
