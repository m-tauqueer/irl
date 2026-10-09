export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  const { returnTo } = await searchParams;
  const start = `/api/v1/auth/google/start${typeof returnTo === "string" ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`;
  return (
    <main>
      <h1>Sign in to irl</h1>
      <p>Use your company Google account. An email address from that domain is not enough on its own.</p>
      <p>
        <a href={start}>Continue with Google</a>
      </p>
    </main>
  );
}
