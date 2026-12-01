// The browser's time zone (e.g. "Africa/Johannesburg"), or null when it can't tell.
export function browserTimezone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && (tz.includes("/") || tz === "UTC") ? tz : null;
  } catch {
    return null;
  }
}
