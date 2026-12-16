export async function planAlert(request, env, send = fetch) {
  const { ROLE, INVITE_ONLY, SHARED, MAIL_TOKEN, BOAT_ALERT_EMAIL } = env;
  if (ROLE !== "boat-api" || INVITE_ONLY !== true || request.method !== "POST" ||
      request.url !== "http://boat-alert.invalid/limit" || !MAIL_TOKEN || !SHARED?.CARBON_SPLIT_NAME ||
      typeof BOAT_ALERT_EMAIL !== "string" || !/^[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(BOAT_ALERT_EMAIL)) {
    return new Response(null, { status: 403 });
  }
  const day = new Date().toISOString().slice(0, 10);
  const result = await send("https://api.resend.com/emails", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(4000),
    headers: {
      Authorization: `Bearer ${MAIL_TOKEN}`, "Content-Type": "application/json",
      "Idempotency-Key": `boat-starts/${SHARED.CARBON_SPLIT_NAME}/${day}`,
    },
    body: JSON.stringify({
      from: "Carbon <alerts@carbonhq.sh>", to: [BOAT_ALERT_EMAIL],
      subject: "Carbon reached its Boat start limit — review your plan",
      text: "Carbon cannot start another sandbox because the included Boat starts are exhausted. Extra starts are blocked. No plan upgrade was made.\n\nSelect the Carbon organization in https://boat.dev/dashboard?tab=billing and review the plan. Upgrade for more starts, or wait for the limit to reset and retry.\n",
    }),
  });
  if (!result.ok || !(await result.json())?.id) throw new Error("Boat plan alert not accepted.");
  return new Response(null, { status: 204 });
}
