"use client";
import { Empty } from "./ui";
export default function ErrorPage() {
  return <><h1>This page could not be shown</h1><Empty title="Something went wrong" action={<button type="button" className="btn" onClick={() => window.location.reload()}>Reload</button>}>Stored data is not affected. Reload the page to try again.</Empty></>;
}
