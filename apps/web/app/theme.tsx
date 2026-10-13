"use client";
import { useEffect, useState } from "react";

export function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => { setDark(document.documentElement.classList.contains("dark")); }, []);
  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("irl-theme", next ? "dark" : "light");
    setDark(next);
  }
  return <button type="button" className="icon-btn" aria-label={dark ? "Use light theme" : "Use dark theme"} onClick={toggle}>
    {dark ? <Sun /> : <Moon />}
  </button>;
}

function Sun() {
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.2 3.2l1.3 1.3M11.5 11.5l1.3 1.3M12.8 3.2l-1.3 1.3M4.5 11.5l-1.3 1.3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
}

function Moon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.2 1.8A6.2 6.2 0 1 0 14.2 9 4.8 4.8 0 0 1 10.2 1.8Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>;
}
