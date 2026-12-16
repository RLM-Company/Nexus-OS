"use strict";
const { randomUUID, randomBytes, createHash } = require("node:crypto");

function createComputerApiClient({ identity, getSession, recovery = null }) {
  let beginning = false;
  async function request(route, { method = "GET", body, token, signal, expected } = {}) {
    if (
      !route.startsWith("/api/v1/") ||
      route.includes("?") ||
      route.includes("#") ||
      route.includes("\\")
    )
      throw Error("COMPUTER_ROUTE_INVALID");
    const deadline = AbortSignal.timeout(130000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    combined.throwIfAborted();
    const current = await identity();
    combined.throwIfAborted();
    if (!current) throw Error("COMPUTER_OWNER_UNVERIFIED");
    if (expected && (current.origin !== expected.origin || current.owner !== expected.owner))
      throw Error("COMPUTER_IDENTITY_CHANGED");
    const url = current.origin + route;
    const response = await getSession().fetch(url, {
      method,
      redirect: "manual",
      cache: "no-store",
      credentials: "include",
      bypassCustomProtocolHandlers: true,
      headers: {
        "content-type": "application/json",
        ...(token ? { "x-kosmora-computer-token": token } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: combined
    });
    if (combined.aborted) {
      await response.body?.cancel().catch(() => {});
      combined.throwIfAborted();
    }
    if (
      response.redirected ||
      (response.url !== "" && response.url !== url) ||
      response.status < 200 ||
      (response.status >= 300 && response.status < 400) ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")
    ) {
      void response.body?.cancel().catch(() => {});
      throw Error(response.status === 404 ? "COMPUTER_API_UNAVAILABLE" : "COMPUTER_REQUEST_FAILED");
    }
    if (!response.body) throw Error("COMPUTER_RESPONSE_INVALID");
    const reader = response.body.getReader(),
      chunks = [];
    let size = 0;
    try {
      for (;;) {
        combined.throwIfAborted();
        const { done, value } = await reader.read();
        combined.throwIfAborted();
        if (done) break;
        size += value.byteLength;
        if (size > 200000) throw Error("COMPUTER_RESPONSE_TOO_LARGE");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const after = await identity();
    combined.throwIfAborted();
    if (!after || after.origin !== current.origin || after.owner !== current.owner)
      throw Error("COMPUTER_IDENTITY_CHANGED");
    let result;
    try {
      result = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
      );
    } catch {
      // Invalid bytes must not silently replace source text or expose body fragments.
      throw Error("COMPUTER_RESPONSE_INVALID");
    }
    if (response.status >= 400) {
      const allowed = new Set([
        "COMPUTER_SESSION_STOPPED",
        "COMPUTER_SESSION_NOT_FOUND",
        "COMPUTER_POLICY_BLOCKED",
        "COMPUTER_BUSY",
        "COMPUTER_OUTPUT_INVALID",
        "COMPUTER_REFERENCE_CONFLICT",
        "COMPUTER_OUTPUT_INCOMPLETE",
        "COMPUTER_RUNTIME_UNAVAILABLE",
        "COMPUTER_ROUTE_UNAVAILABLE",
        "COMPUTER_SESSION_RECOVERY_REQUIRED",
        "OWNER_BUDGET_LIMIT",
        "USAGE_LIMIT"
      ]);
      throw Error(
        allowed.has(result?.error?.code)
          ? result.error.code
          : response.status === 404
            ? "COMPUTER_API_UNAVAILABLE"
            : "COMPUTER_REQUEST_FAILED"
      );
    }
    return result;
  }
  const root = (project) => `/api/v1/projects/${encodeURIComponent(project)}/computer-sessions`;
  async function stopSession(session, project, { keepMissing = false } = {}) {
    if (!session) return;
    let receipt;
    try {
      receipt = await request(`${root(project)}/${encodeURIComponent(session.id)}`, {
        method: "DELETE",
        token: session.token,
        expected: session,
        signal: AbortSignal.timeout(5000)
      });
      if (receipt?.stopped !== true) throw Error("COMPUTER_RESPONSE_INVALID");
    } catch (error) {
      if (error.message !== "COMPUTER_SESSION_NOT_FOUND") throw error;
      if (keepMissing) return;
    }
    recovery?.clear(session, session.id);
    return receipt;
  }
  return {
    request,
    async begin({ project, goal, maxSteps, context, signal, executionMode = "computer" }) {
      if (beginning) throw Error("COMPUTER_BUSY");
      beginning = true;
      try {
        signal?.throwIfAborted();
        const previous = recovery?.read(context);
        if (previous) {
          try {
            await stopSession(previous, previous.project);
          } catch {
            throw Error("COMPUTER_SESSION_RECOVERY_UNAVAILABLE");
          }
        }
        signal?.throwIfAborted();
        const verified = await identity();
        signal?.throwIfAborted();
        if (verified?.origin !== context.origin || verified?.owner !== context.owner)
          throw Error("COMPUTER_IDENTITY_CHANGED");
        const token = randomBytes(32).toString("base64url"),
          id = randomUUID();
        const session = { id, token, origin: context.origin, owner: context.owner };
        recovery?.save(session, project);
        try {
          const result = await request(root(project), {
            method: "POST",
            body: {
              client_request_id: id,
              client_secret: token,
              goal,
              max_steps: maxSteps,
              ...(executionMode !== "computer" ? { execution_mode: executionMode } : {})
            },
            expected: session,
            signal
          });
          if (result.id !== id) throw Error("COMPUTER_RESPONSE_INVALID");
          if (result.planner?.kind !== "model_gateway" || result.planner.mode !== "provider")
            throw Error("COMPUTER_LIVE_MODEL_REQUIRED");
          if (executionMode !== "computer" && result.execution_mode !== executionMode)
            throw Error("COMPUTER_LIVE_MODEL_REQUIRED");
          if (result.supports_browser_text_reads === true)
            session.supports_browser_text_reads = true;
          if (result.supports_browser_text_find === true) session.supports_browser_text_find = true;
          if (result.supports_work_reference === true) session.supports_work_reference = true;
          if (result.supports_work_corrections === true) session.supports_work_corrections = true;
          if (result.supports_workspace_text_reads === true)
            session.supports_workspace_text_reads = true;
          if (result.supports_workspace_read_lines === true)
            session.supports_workspace_read_lines = true;
          if (result.supports_workspace_office_pages === true)
            session.supports_workspace_office_pages = true;
          if (result.supports_workspace_office_edits === true)
            session.supports_workspace_office_edits = true;
          if (result.supports_workspace_documents === true)
            session.supports_workspace_documents = true;
          if (result.supports_workspace_pdf_reads === true)
            session.supports_workspace_pdf_reads = true;
          if (result.supports_workspace_document_reads === true)
            session.supports_workspace_document_reads = true;
          return session;
        } catch (error) {
          // Cancellation is safe even when the create response was lost; never recreate or retry.
          await stopSession(session, project, { keepMissing: true }).catch(() => {});
          throw error;
        }
      } finally {
        beginning = false;
      }
    },
    async next({ session, project, step, observation, previousResult, workReference, signal }) {
      if (workReference && session.supports_work_reference !== true)
        throw Error("COMPUTER_REFERENCE_UNSUPPORTED");
      if (
        workReference?.format === "koswork.confirmed-correction.v1" &&
        session.supports_work_corrections !== true
      )
        throw Error("COMPUTER_REFERENCE_UNSUPPORTED");
      const result = await request(`${root(project)}/${encodeURIComponent(session.id)}/step`, {
        method: "POST",
        token: session.token,
        expected: session,
        signal,
        body: {
          step,
          observation,
          previous_result: previousResult,
          ...(workReference ? { work_reference: workReference } : {})
        }
      });
      const source = result?.decision_source;
      if (
        !source ||
        source.kind !== "model_gateway" ||
        source.mode !== "provider" ||
        source.provider_id === "mock" ||
        source.session_id !== session.id ||
        source.step !== step ||
        typeof source.run_id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(source.run_id) ||
        typeof source.provider_id !== "string" ||
        !source.provider_id ||
        source.provider_id.length > 160 ||
        typeof source.model_id !== "string" ||
        !source.model_id ||
        source.model_id.length > 240
      )
        throw Error("COMPUTER_DECISION_SOURCE_INVALID");
      return result;
    },
    authorize({ session, project, step, action, signal }) {
      return request(`${root(project)}/${encodeURIComponent(session.id)}/authorize-action`, {
        method: "POST",
        token: session.token,
        expected: session,
        signal,
        body: {
          step,
          action_hash: createHash("sha256").update(JSON.stringify(action)).digest("hex")
        }
      });
    },
    end({ session, project }) {
      return stopSession(session, project);
    }
  };
}
module.exports = { createComputerApiClient };
