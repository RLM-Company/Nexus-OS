import { readBoundedDriveBody } from "../cloud-storage/google-drive.js";
import { integrationArgumentHash } from "../integration-request-key.js";
import type { ServiceAccounts } from "./oauth-runtime.js";
import type { GrantContext } from "./oauth-store.js";

export type WriteSnapshot = { value: boolean; revision: string };

export function googleWriteAdapter(
  accounts: ServiceAccounts,
  context: GrantContext,
  targetId: string
) {
  const gmail = context.service === "gmail";
  if (!gmail && context.service !== "google-calendar") throw Error("SERVICE_NOT_FOUND");
  const resource = new URL(
    gmail
      ? `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(targetId)}`
      : `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(targetId)}`
  );
  const readUrl = new URL(resource);
  if (gmail) {
    readUrl.searchParams.set("format", "minimal");
    readUrl.searchParams.set("fields", "id,labelIds");
  } else
    readUrl.searchParams.set(
      "fields",
      "id,etag,transparency,eventType,status,organizer(self),attendees(self),attendeesOmitted,recurrence,recurringEventId,locked"
    );

  return {
    async read(): Promise<WriteSnapshot> {
      const response = await accounts.requestWriteResource(context, readUrl, {});
      if (!response.ok || response.redirected) {
        await response.body?.cancel();
        throw Error(
          response.status === 401 ? "SERVICE_RECONNECT_REQUIRED" : "SERVICE_TARGET_UNAVAILABLE"
        );
      }
      const result = JSON.parse(
        (await readBoundedDriveBody(response, 16_384)).toString("utf8")
      ) as Record<string, unknown> | null;
      accounts.assertWriteContext(context);
      if (result?.id !== targetId) throw Error("SERVICE_TARGET_UNAVAILABLE");
      if (gmail) {
        const labels = result.labelIds ?? [];
        if (!Array.isArray(labels) || !labels.every((label) => typeof label === "string"))
          throw Error("SERVICE_TARGET_UNAVAILABLE");
        if (labels.includes("DRAFT") || labels.includes("TRASH"))
          throw Error("SERVICE_TARGET_NOT_ALLOWED");
        return {
          value: labels.includes("STARRED"),
          revision: integrationArgumentHash([...labels].sort())
        };
      }
      if (
        typeof result.etag !== "string" ||
        !/^"[\x21\x23-\x7e]{1,256}"$/u.test(result.etag) ||
        result.eventType !== "default" ||
        result.status !== "confirmed" ||
        (result.organizer as { self?: unknown } | undefined)?.self !== true ||
        (result.attendees !== undefined &&
          (!Array.isArray(result.attendees) || result.attendees.length > 0)) ||
        result.attendeesOmitted ||
        result.recurrence ||
        result.recurringEventId ||
        result.locked ||
        ![undefined, "opaque", "transparent"].includes(result.transparency as string | undefined)
      )
        throw Error("SERVICE_TARGET_NOT_ALLOWED");
      return { value: result.transparency !== "transparent", revision: result.etag };
    },
    async apply(value: boolean, snapshot: WriteSnapshot, beforeDispatch: () => void) {
      const url = new URL(resource);
      if (gmail) url.pathname += "/modify";
      else url.searchParams.set("sendUpdates", "none");
      const response = await accounts.requestWriteResource(
        context,
        url,
        {
          method: gmail ? "POST" : "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(gmail ? {} : { "If-Match": snapshot.revision })
          },
          body: JSON.stringify(
            gmail
              ? value
                ? { addLabelIds: ["STARRED"] }
                : { removeLabelIds: ["STARRED"] }
              : { transparency: value ? "opaque" : "transparent" }
          )
        },
        beforeDispatch
      );
      // These responses are read-only acknowledgements. Verification uses a separate GET.
      await response.body?.cancel().catch(() => undefined);
      if (response.ok && !response.redirected) return;
      if ([400, 401, 403, 404, 409, 412, 422, 429].includes(response.status))
        throw Error(response.status === 412 ? "SERVICE_PREVIEW_STALE" : "SERVICE_PROVIDER_REFUSED");
      throw Error("SERVICE_WRITE_UNCERTAIN");
    }
  };
}
