import { Mark } from "../icons";
import { Card } from "../ui";

export const metadata = { title: "Sign in" };
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  const { returnTo } = await searchParams;
  const start = `/api/v1/auth/google/start${typeof returnTo === "string" ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`;
  return <Card>
    <span className="login-mark"><Mark /></span>
    <h1>Sign in to irl</h1>
    <p>Use your company Google account. An email address from that domain is not enough on its own.</p>
    <p><a className="btn btn-primary" href={start}>Continue with Google</a></p>
    <p className="muted small">Signing in opens your private Personal workspace. Joining a shared one needs an invitation.</p>
  </Card>;
}
