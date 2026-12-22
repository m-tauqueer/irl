import { Card } from "../ui";

export const metadata = { title: "Erased" };
export default async function ErasedPage({ searchParams }: { searchParams: Promise<{ signIn?: string }> }) {
  const { signIn } = await searchParams;
  return <Card>
    <h1>Erased</h1>
    <p>{signIn === "REMOVED" ? "Your Personal data and your sign-in record are gone from this installation, and you are signed out. Signing in again starts empty."
      : signIn === "KEPT" ? "Your Personal data is gone. Your new Personal workspace is empty. Your sign-in stays because a workspace or a personal limit still needs it."
        : "The workspace and everything in it are gone for every member."}</p>
    <p>Backups made earlier still hold the data until the operator deletes them. If one is restored, the data is erased again when the operator uses the erasure list.</p>
    <p><a className="btn" href={signIn === "REMOVED" ? "/login" : "/scopes"}>{signIn === "REMOVED" ? "Go to sign-in" : "Go to your workspaces"}</a></p>
  </Card>;
}
