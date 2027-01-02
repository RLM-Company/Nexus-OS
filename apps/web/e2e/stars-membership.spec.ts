import type {
  OrganizationMembership,
  OrganizationMemoryEntry,
  StarsOrganization
} from "@cosmora/contracts";
import { expect, test } from "@playwright/test";

for (const width of [1440, 390]) {
  test(
    "Stars rechecks shared knowledge and membership on return at " + width,
    async ({ browser, request, baseURL }, info) => {
      test.setTimeout(120000);
      if (!baseURL) throw Error("Missing test web origin");
      const teammate = await browser.newContext({
        baseURL,
        viewport: { width, height: 844 },
        extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" }
      });
      try {
        const account = "e2e-chat-owner-b";
        const organizations = "/api/v1/stars/organizations";
        const memberships = "/api/v1/stars/organization-memberships";
        const seed = await request.post(organizations, {
          data: {
            client_request_id: crypto.randomUUID(),
            configuration: {
              name: "Совместная проверка " + width,
              autonomy: "A2",
              departments: [{ id: "d", name: "Редакция", autonomy: "A2", parent_id: null }],
              participants: [
                { id: "human", name: "Коллега", kind: "human", autonomy: "A2" },
                { id: "other", name: "Редактор", kind: "human", autonomy: "A2" }
              ],
              assignments: ["human", "other"].map((id, i) => ({
                id: "a" + i,
                participant_id: id,
                department_id: "d",
                manager_assignment_id: null,
                role: "executor",
                title: i ? "Редактор" : "Наблюдатель",
                autonomy: "A2"
              }))
            }
          }
        });
        expect(seed.ok(), await seed.text()).toBe(true);
        const org = (await seed.json()) as StarsOrganization;
        const base = organizations + "/" + encodeURIComponent(org.team_scope);
        const invite = await request.post(base + "/members", {
          data: { account_id: account, expected_version: org.version, assignment_id: "a0" }
        });
        expect(invite.ok(), await invite.text()).toBe(true);
        const invited = (await invite.json()) as OrganizationMembership;
        const link = memberships + "/" + invited.id;
        const send = async (assignment_id: string, text: string) => {
          const res = await request.post(base + "/messages", {
            data: {
              client_request_id: crypto.randomUUID(),
              expected_version: org.version,
              target: { kind: "direct", assignment_id },
              text
            }
          });
          expect(res.ok(), await res.text()).toBe(true);
        };
        await send("a0", "До принятия приглашения");
        expect((await teammate.request.get(link + "/workspace")).status()).toBe(404);
        const view = await teammate.newPage();
        await view.goto("/stars/organizations/members");
        await view.getByRole("button", { name: "Обновить приглашения" }).click();
        const invitation = view
          .getByRole("heading", { name: org.configuration.name + " · Наблюдатель" })
          .locator("..");
        await invitation.getByRole("button", { name: "Принять приглашение" }).click();
        await expect(invitation.getByRole("button", { name: "Открыть должность" })).toBeVisible();
        await send("a0", "Доступное сообщение");
        await send("a1", "Личное письмо редактору");
        const entry = {
          kind: "decision",
          title: "Общие расчёты",
          content: "Проверить единицы измерения",
          expected_organization_version: org.version,
          shared_membership_ids: [invited.id]
        };
        const record = async (overrides: Partial<typeof entry>) => {
          const res = await request.post(base + "/memory", {
            data: {
              ...entry,
              ...overrides,
              client_request_id: crypto.randomUUID(),
              scope: { kind: "assignment", assignment_id: "a0" }
            }
          });
          expect(res.ok(), await res.text()).toBe(true);
          return (await res.json()) as OrganizationMemoryEntry;
        };
        const shared = await record({});
        await record({ title: "Личная запись владельца", shared_membership_ids: [] });
        expect((await teammate.request.get(base + "/memory")).status()).toBe(404);
        await invitation.getByRole("button", { name: "Открыть должность" }).click();
        await view.getByRole("button", { name: "Обновить доступные знания" }).click();
        await expect(view.getByText("Общие расчёты", { exact: true })).toBeVisible();
        await expect(view.getByText("Доступное сообщение", { exact: true })).toBeVisible();
        for (const text of [
          "Личная запись владельца",
          "До принятия приглашения",
          "Личное письмо редактору"
        ])
          await expect(view.getByText(text, { exact: true })).toHaveCount(0);
        await view.screenshot({ path: info.outputPath("member-active.png") });
        const revokedMemory = await request.put(base + "/memory/" + shared.id, {
          data: { ...entry, expected_version: shared.version, shared_membership_ids: [] }
        });
        expect(revokedMemory.ok(), await revokedMemory.text()).toBe(true);
        const focus = () => view.evaluate(() => window.dispatchEvent(new Event("focus")));
        await focus();
        await expect(view.getByText("Общие расчёты", { exact: true })).toHaveCount(0);
        await expect(view.getByText("Доступное сообщение", { exact: true })).toBeVisible();
        const removed = await request.delete(base + "/members/" + invited.id);
        expect(removed.ok(), await removed.text()).toBe(true);
        await focus();
        await expect(
          view.getByRole("alert").filter({ hasText: "Доступ к должности" })
        ).toContainText("Доступ к должности больше недоступен");
        await expect(view.getByText("Доступное сообщение", { exact: true })).toHaveCount(0);
        await expect(view.getByRole("button", { name: "Открыть должность" })).toHaveCount(0);
        for (const path of ["/workspace", "/memory"])
          expect((await teammate.request.get(link + path)).status()).toBe(404);
        await view.screenshot({ path: info.outputPath("member-revoked.png") });
      } finally {
        await teammate.close();
      }
    }
  );
}
