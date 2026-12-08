import { expect, it } from "vitest";
import { ChatService, ManagerService } from "../src/index.js";

const options = {
  preferredProvider: "mock",
  preferredModelAlias: "chat",
  fallbackAllowed: false
};

it("enables the visual reply contract only for explicitly selected human chat paths", () => {
  const chat = new ChatService(options);
  const chatBase = { chatId: "chat", runId: "run", messages: [] };
  const chatPlain = chat.buildRequest(chatBase);
  const chatVisual = chat.buildRequest({ ...chatBase, visualResponses: true });
  expect(chatPlain.messages[0]?.content).not.toContain("kosmora-view");
  expect(chatVisual.messages[0]?.content).toContain("kosmora-view");
  expect(chatVisual.routing.estimated_input_tokens).toBeGreaterThan(
    chatPlain.routing.estimated_input_tokens
  );

  const manager = new ManagerService(options);
  const managerBase = { projectId: "project", runId: "run", messages: [] };
  const managerPlain = manager.buildRequest(managerBase);
  const managerVisual = manager.buildRequest({ ...managerBase, visualResponses: true });
  expect(managerPlain.messages[0]?.content).not.toContain("kosmora-view");
  expect(managerVisual.messages[0]?.content).toContain("kosmora-view");
  expect(managerVisual.routing.estimated_input_tokens).toBeGreaterThan(
    managerPlain.routing.estimated_input_tokens
  );
});
