// Read-only inventory on an isolated authenticated API. Never dispatch a model,
// enable capabilities or infer that a configured service actually works.
export async function releaseBatchReadiness(inspect) {
  const media = await inspect("/api/v1/media/capabilities");
  const research = await inspect("/api/v1/research/status");
  const usage = await inspect("/api/v1/personal-settings/usage");
  if (!Array.isArray(usage.rows) || usage.rows.length !== 0)
    throw Error("RELEASE_BATCH_UNEXPECTED_USAGE");
  if (!media.capabilities || typeof research.available !== "boolean")
    throw Error("RELEASE_BATCH_INVALID_CAPABILITIES");
  return {
    format: "kosmora.release-batch-readiness.v1",
    phase: "before_stars_dispatch",
    generated_at: new Date().toISOString(),
    scope: "isolated synthetic owner; read-only capability inventory, not external acceptance",
    paid_requests_before_stars: 0,
    approved_max_stars_requests: 6,
    capabilities: {
      image_generation_ready: media.capabilities.image_generation?.ready === true,
      speech_ready: media.capabilities.speech?.ready === true,
      transcription_ready: media.capabilities.transcription?.ready === true,
      search_configured: research.available,
      synthesis_configured: research.model_usage === "accounted_gateway"
    },
    remaining: [
      {
        id: "I03",
        status: "additional_live_evidence_required",
        limitation: "Independent real accounts and live retry/cancel require separate evidence"
      },
      {
        id: "I04",
        status: "external_evidence_required",
        limitation: "Disposable repository, separately reviewed Draft PR and physical Windows"
      },
      {
        id: "I05",
        status: "external_evidence_required",
        limitation: "Seven live Studio artifact roundtrips; media credentials remain separate"
      },
      {
        id: "I06",
        status: "external_evidence_required",
        limitation: "Verified search sources and authorized external integration scopes"
      },
      {
        id: "I07",
        status: "deferred",
        limitation: "Physical microphone, STT/TTS and owner-deferred Jarvis"
      },
      {
        id: "I08",
        status: "external_evidence_required",
        limitation: "Verified rates, invoice reconciliation and test merchant receipt"
      },
      {
        id: "I09",
        status: "external_evidence_required",
        limitation: "Real account login, external backup and incident delivery"
      },
      {
        id: "I10",
        status: "pending",
        limitation: "Exact final CI, live matrix, independent review and operator approval"
      }
    ]
  };
}
