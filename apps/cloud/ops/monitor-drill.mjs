import { alertSender } from "../monitorAlerts.mjs";

const reports = {
  incident: { event: "incident", alerts: { workerOffline: 1 } },
  failed: { event: "checkFailed", alerts: {} },
  healthy: { event: "resolve", alerts: {} },
};

try {
  const { CARBON_DRILL_ALERT_URL: url, CARBON_DRILL_ALERT_TOKEN: token, CARBON_DRILL_APPROVE: approval, ...env } = process.env;
  const action = process.argv[2];
  const endpoint = new URL(url);
  if (process.argv.length !== 3 || !Object.hasOwn(reports, action) ||
      approval !== endpoint.origin ||
      Object.keys(env).some(key => env[key] && /^(CARBON_|BOAT_|GITHUB_|GH_|POLAR_|HOG_|POSTHOG_|RESEND_|DATABASE_URL$)/.test(key))) {
    throw new Error();
  }
  await alertSender(url, token, true)(reports[action]);
  console.log(JSON.stringify({ accepted: action, operatorVerified: false }));
} catch {
  console.error("Alert drill failed. Check the dedicated drill route, approval and receiver before continuing.");
  process.exitCode = 1;
}
