"use client";
import { useEffect, useState } from "react";
import { Icon } from "./icons";

export function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => { setDark(document.documentElement.classList.contains("dark")); }, []);
  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try { localStorage.setItem("irl-theme", next ? "dark" : "light"); } catch { /* The choice lasts for this page only. */ }
    setDark(next);
  }
  const label = dark ? "Use light theme" : "Use dark theme";
  return <button type="button" className="btn btn-icon" aria-label={label} title={label} onClick={toggle}><Icon name={dark ? "sun" : "moon"} /></button>;
}
