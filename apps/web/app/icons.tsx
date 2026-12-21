/** Icons drawn for irl on a 20px grid. No icon library or third-party asset is used. */
const PATHS = {
  overview: "M3.5 10.5h5v6h-5zM11.5 3.5h5v13h-5zM3.5 3.5h5v4h-5z",
  posts: "M4 4.5h12M4 8.5h12M4 12.5h8M4 16.5h5",
  audience: "M7.5 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 16.5c.3-3 2.2-4.5 5-4.5s4.7 1.5 5 4.500M13 4a2.7 2.7 0 0 1 0 5.200M15 12.400c1.5.7 2.3 2.1 2.5 4.1",
  analyst: "M3.5 4.500h13v9h-7l-3.5 3v-3H3.500zM7 9h.01M10 9h.01M13 9h.01",
  accounts: "M8.5 11.5 11.5 8.500M9.5 6.200l1.7-1.700a3 3 0 0 1 4.3 4.300l-1.7 1.700M10.5 13.800l-1.7 1.700a3 3 0 0 1-4.3-4.300l1.7-1.7",
  settings: "M3.5 6h7M14.5 6h2M12.5 4v4M3.5 14h2M9.5 14h7M7.5 12v4",
  menu: "M3.5 5.500h13M3.5 10h13M3.5 14.500h13",
  chevron: "m6 8 4 4 4-4",
  check: "m4.5 10.5 3.5 3.5 7.5-8",
  warn: "M10 3.5 17.5 16.500h-15zM10 8.500v3.500M10 14.200h.01",
  bad: "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM7.5 7.500l5 5M12.5 7.500l-5 5",
  info: "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM10 9.200v4M10 6.700h.01",
  clock: "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM10 6v4.200l2.7 1.8",
  sun: "M10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM10 2.500v1.500M10 16v1.500M2.5 10H4M16 10h1.500M4.7 4.700l1 1M14.3 14.300l1 1M15.3 4.700l-1 1M5.7 14.300l-1 1",
  moon: "M16.5 11.800A7 7 0 0 1 8.2 3.500a7 7 0 1 0 8.3 8.300Z",
  user: "M10 9.500a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.400ZM3.8 17c.5-3.2 2.7-5 6.2-5s5.7 1.8 6.2 5",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** The irl mark: three observations at uneven times, not evenly spaced samples. */
export function Mark() {
  return <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true" focusable="false"><path d="M5 23 11 17 25 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /><circle cx="5" cy="23" r="3" fill="currentColor" /><circle cx="11" cy="17" r="3" fill="currentColor" /><circle cx="25" cy="7" r="3" fill="currentColor" /></svg>;
}
