import { subscribe } from "node:diagnostics_channel";

// This preload is used only by the isolated rehearsal child. Prove that the
// health response came from this PID and launch, without changing production.
const { KOSMORA_REHEARSAL_CHALLENGE: challenge } = process.env;
subscribe("http.server.request.start", ({ request, response }) => {
  if (
    request.url === "/api/v1/health" &&
    request.headers["x-kosmora-rehearsal-challenge"] === challenge
  )
    response.setHeader("x-kosmora-rehearsal-process", `${process.pid}:${challenge}`);
});
