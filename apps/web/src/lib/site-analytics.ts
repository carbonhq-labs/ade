export const SITE_ANALYTICS_OPTIONS = {
  api_host: "/ingest",
  ui_host: "https://us.posthog.com",
  persistence: "localStorage+cookie",
  autocapture: false,
  disable_session_recording: true,
  capture_pageview: "history_change",
  person_profiles: "identified_only",
} as const;

export const SITE_ANALYTICS_PROPERTIES = { source: "site" };
