import type { ModelMessage, ModelRequest } from "@cosmora/contracts";

export const TASK_COMPLETION_POLICY = `KOSMORA_TASK_COMPLETION_V1
Finish exactly the requested scope before claiming done. 'Fully' means all requirements and checks, not a plan, stub or partial result. Continue authorized work. Preserve output schemas and delegated scope. A brief answer can be complete. If blocked, cancelled or limited, report what remains honestly; never fake success, exceed permissions/budgets or loop on impossible blockers.`;

// UTF-8 bytes conservatively bound text tokens; include message framing.
export const TASK_COMPLETION_RESERVATION = Buffer.byteLength(TASK_COMPLETION_POLICY) + 8;

/** Injected-object identity, not a text marker, establishes trusted provenance. */
export class TaskCompletionPolicy {
  private readonly injected = new WeakMap<ModelMessage, ModelMessage | null>();

  contextualize(request: ModelRequest): ModelRequest {
    const previous = request.messages.filter((message) => this.injected.has(message));
    const messages = request.messages.flatMap((message) => {
      if (!this.injected.has(message)) return [message];
      const original = this.injected.get(message);
      return original ? [original] : [];
    });
    // Keep tool and multimodal transcript positions stable when a system turn
    // already exists. The original turn is retained by identity for reuse.
    const index = messages.findIndex(
      (message) =>
        message.role === "system" && !message.content.startsWith("KOSMORA_RUNTIME_CLOCK_V1\n")
    );
    const original = index < 0 ? null : messages[index]!;
    const instruction: ModelMessage = original
      ? { ...original, content: original.content + "\n\n" + TASK_COMPLETION_POLICY }
      : { role: "system", content: TASK_COMPLETION_POLICY };
    this.injected.set(instruction, original);
    if (index < 0) messages.unshift(instruction);
    else messages[index] = instruction;
    return {
      ...request,
      messages,
      routing: {
        ...request.routing,
        estimated_input_tokens:
          Math.max(
            0,
            request.routing.estimated_input_tokens - previous.length * TASK_COMPLETION_RESERVATION
          ) + TASK_COMPLETION_RESERVATION
      }
    };
  }
}
