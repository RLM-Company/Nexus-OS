import { randomUUID } from "node:crypto";
import { ScheduledDispatchStore, PolicyStore } from "@cosmora/db";
import type { PolicyIntent } from "@cosmora/contracts";
import { evaluatePolicy, getAppliedOverrideIds } from "@cosmora/policy-engine";
import type { ServiceAccounts } from "./oauth-runtime.js";
import type { Scope, GrantContext } from "./oauth-store.js";
import {
  asRecord,
  checkedLine,
  digest,
  findSlot,
  instant,
  local,
  readLetter,
  recipients
} from "./mail-agenda.js";
import { readBoundedDriveBody } from "../cloud-storage/google-drive.js";

export type Project = Pick<Scope, "projectId" | "ownerId">;
type ReadStep = {
  service: "gmail" | "google-calendar";
  operation: "search" | "read" | "list";
  args: Record<string, string>;
};
export type ProjectRead = (scope: Project, stage: string, steps: ReadStep[]) => Promise<unknown[]>;
export type MeetingForm = {
  message: string;
  wall: string;
  zone: string;
  guestZone: string;
  minutes: number;
  title: string;
  reply: string;
  guests: string;
  previous?: string;
};
type Payload = Omit<MeetingForm, "previous" | "guests"> & {
  guests: string[];
  start: number;
  end: number;
  gmail: string;
  calendar: string;
  source: string;
  file: string;
  from: string;
};
type State =
  "preview" | "checking" | "declined" | "conflict" | "cancelled" | "verified" | "uncertain";
type Row = {
  id: string;
  status: State;
  sealed: string;
  created_at: number;
  version: string;
  task_id: string | null;
  device_hash: string | null;
  opened_at: number | null;
};
const endpoint = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const eventId = (id: string) => "b3" + id.replaceAll("-", "");
const iso = (ts: number) => new Date(ts).toISOString();
const stale = (): never => {
  throw Error("SERVICE_PREVIEW_STALE");
};
const live = (row: Row) => row.status === "preview" || row.status === "conflict";

export class MailMeetings {
  private readonly db;
  private readonly tasks;
  private readonly policy;
  constructor(
    private readonly accounts: ServiceAccounts,
    private readonly read: ProjectRead,
    private readonly now = Date.now
  ) {
    this.db = accounts.store.db;
    this.tasks = new ScheduledDispatchStore(this.db, () => iso(now()));
    this.policy = new PolicyStore(this.db);
  }
  private row(p: Project, id: string) {
    const row = this.db
      .prepare(
        "SELECT * FROM kosmora_work_mail_meetings WHERE id=? AND owner_id=? AND project_id=?"
      )
      .get(id, p.ownerId, p.projectId) as Row | undefined;
    if (!row) throw Error("SERVICE_MEETING_NOT_FOUND");
    return row;
  }
  private unpack(p: Project, row: Row) {
    const data = this.accounts.store.meeting(p, row.id).open(row.sealed) as Payload;
    if (digest(JSON.stringify([row.id, data])) !== row.version) return stale();
    return data;
  }
  private assertLinks(p: Project, data: Payload) {
    if (
      this.accounts.store.context({ ...p, service: "gmail" }).connectionId !== data.gmail ||
      this.accounts.store.context({ ...p, service: "google-calendar" }).connectionId !==
        data.calendar
    )
      throw Error("SERVICE_CONNECTION_CHANGED");
  }
  private inviteAllowed(p: Project, row: Row) {
    const profile = this.policy.getProfile(p.projectId);
    if (!profile) return false;
    const evaluatedAt = iso(this.now());
    const intent: PolicyIntent = {
      operation_id: row.id,
      project_id: p.projectId,
      actor_id: p.ownerId,
      capability_ids: ["external.communicate", "integration.private.use"],
      object_ids: [
        p.projectId,
        "service:google-calendar",
        "meeting:" + row.id,
        "version:" + row.version
      ],
      purpose: "Invite guests to a reviewed Google Calendar meeting",
      idempotency_key: "meeting:" + row.id
    };
    const verdict = evaluatePolicy({ intent, profile, permissionContracts: [] }, { evaluatedAt });
    // This route consumes the owner's explicit per-version confirmation only.
    // It cannot account for limited-use exceptions or evaluate extra conditions.
    const applied = getAppliedOverrideIds(profile, intent, evaluatedAt);
    if (profile.overrides.some((o) => applied.includes(o.override_id) && o.remaining_uses !== null))
      return false;
    return (
      ["ALLOW", "ALLOW_WITH_LIMITS", "NEEDS_CONFIRMATION"].includes(verdict.verdict) &&
      verdict.evaluated_capabilities.every(
        (cap) =>
          !cap.scope.length &&
          !cap.conditions.length &&
          (cap.mode === "AUTONOMOUS" ||
            cap.mode === "FULL" ||
            cap.mode === "CONFIRM" ||
            (cap.capability_id === "integration.private.use" && cap.mode === "SCOPED"))
      )
    );
  }
  private summary(p: Project, row: Row) {
    const data = this.unpack(p, row);
    const task = row.task_id ? this.tasks.get(row.task_id, p.ownerId) : null;
    const due = data.start - 900000;
    return {
      id: row.id,
      status: row.status,
      version: row.version,
      start: data.start,
      end: data.end,
      zone: data.zone,
      expires_at: Math.min(data.start, row.created_at + 900000),
      detached:
        this.accounts.store.row({ ...p, service: "gmail" })?.connection_id !== data.gmail ||
        this.accounts.store.row({ ...p, service: "google-calendar" })?.connection_id !==
          data.calendar,
      task: row.task_id
        ? {
            due,
            state: row.opened_at
              ? "opened"
              : !task || task.status === "cancelled"
                ? "cancelled"
                : this.now() >= due
                  ? "waiting_device"
                  : "scheduled"
          }
        : null
    };
  }
  list(p: Project) {
    return (
      this.db
        .prepare(
          "SELECT * FROM kosmora_work_mail_meetings WHERE owner_id=? AND project_id=? AND status NOT IN ('cancelled','declined') ORDER BY created_at DESC LIMIT 50"
        )
        .all(p.ownerId, p.projectId) as Row[]
    ).map((row) => this.summary(p, row));
  }
  view(p: Project, id: string) {
    const row = this.row(p, id);
    const data = this.unpack(p, row);
    this.assertLinks(p, data);
    const { message, wall, zone, guestZone, minutes, title, reply, guests, file, from } = data;
    return {
      ...this.summary(p, row),
      message,
      wall,
      zone,
      guestZone,
      minutes,
      title,
      reply,
      guests,
      file,
      from,
      can_invite: this.accounts.writeEnabled({ ...p, service: "google-calendar" }),
      policy_allows_invite: this.inviteAllowed(p, row),
      sha256: digest(file)
    };
  }
  async search(p: Project, query: string) {
    const [page] = await this.read(p, "search", [
      { service: "gmail", operation: "search", args: { query } }
    ]);
    const data = asRecord(asRecord(page).data);
    if (data.error || (data.messages !== undefined && !Array.isArray(data.messages)))
      throw Error("SERVICE_INVALID_RESPONSE");
    return ((data.messages ?? []) as unknown[])
      .map((x) => asRecord(x).id)
      .filter((id): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,256}$/u.test(id))
      .slice(0, 20);
  }
  private async observe(
    p: Project,
    stage: string,
    message: string,
    start: number,
    minutes: number
  ) {
    const [mail, calendar] = await this.read(p, stage, [
      { service: "gmail", operation: "read", args: { id: message } },
      {
        service: "google-calendar",
        operation: "list",
        args: {
          time_min: iso(start),
          time_max: iso(start + minutes * 60000)
        }
      }
    ]);
    return { letter: readLetter(mail, message), calendar };
  }
  async prepare(p: Project, form: MeetingForm) {
    const startAt = instant(form.wall, form.zone);
    if (
      startAt <= this.now() ||
      startAt > this.now() + 366 * 86400000 ||
      ![15, 30, 45, 60, 90].includes(form.minutes)
    )
      throw Error("SERVICE_INVALID_TIME");
    local(startAt, form.guestZone);
    const gmail = this.accounts.store.context({ ...p, service: "gmail" }).connectionId;
    const calendar = this.accounts.store.context({ ...p, service: "google-calendar" }).connectionId;
    const sourceKey = digest(form.message);
    const old = this.db
      .prepare(
        "SELECT * FROM kosmora_work_mail_meetings WHERE owner_id=? AND project_id=? AND source_key=? AND status NOT IN ('declined','cancelled')"
      )
      .get(p.ownerId, p.projectId, sourceKey) as Row | undefined;
    if (old && (!live(old) || form.previous !== old.version)) throw Error("SERVICE_MEETING_EXISTS");
    if (!old && form.previous) return stale();
    const { letter, calendar: events } = await this.observe(
      p,
      "preview",
      form.message,
      startAt,
      480
    );
    const guests = recipients(form.guests || letter.address);
    const title = checkedLine(form.title || letter.subject);
    const reply = checkedLine(form.reply);
    const { start, end } = findSlot(events, startAt, form.zone, form.minutes);
    const when = (zone: string) =>
      [local(start, zone), local(end, zone)].join(" — ") + " (" + zone + ")";
    const file = [
      letter.memo,
      "",
      "Предлагаемая встреча",
      title,
      when(form.zone),
      when(form.guestZone),
      "Гости: " + guests.join(", "),
      "Текст приглашения: " + reply
    ].join("\n");
    const payload: Payload = {
      message: form.message,
      wall: form.wall,
      zone: form.zone,
      guestZone: form.guestZone,
      minutes: form.minutes,
      title,
      reply,
      guests,
      start,
      end,
      file,
      from: letter.from,
      gmail,
      calendar,
      source: letter.source
    };
    this.assertLinks(p, payload);
    const id = randomUUID(),
      version = digest(JSON.stringify([id, payload]));
    const sealed = this.accounts.store.meeting(p, id).seal(payload);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (old && !this.change(old, "cancelled")) stale();
      this.db
        .prepare(
          "INSERT INTO kosmora_work_mail_meetings(id,owner_id,project_id,source_key,version,sealed,status,created_at) VALUES(?,?,?,?,?,?,'preview',?)"
        )
        .run(id, p.ownerId, p.projectId, sourceKey, version, sealed, this.now());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.view(p, id);
  }
  private change(row: Row, status: State) {
    return (
      this.db
        .prepare(
          "UPDATE kosmora_work_mail_meetings SET status=? WHERE id=? AND version=? AND status=?"
        )
        .run(status, row.id, row.version, row.status).changes === 1
    );
  }
  private current(p: Project, id: string, version: string) {
    const row = this.row(p, id);
    if (row.version !== version) return stale();
    return row;
  }
  cancel(p: Project, id: string, version: string) {
    const row = this.current(p, id, version);
    if (!live(row) || !this.change(row, "cancelled")) throw Error("SERVICE_CANNOT_CANCEL");
    return { status: "cancelled" };
  }
  private async verify(p: Project, row: Row, ctx: GrantContext, data: Payload) {
    const res = await this.accounts.requestWriteResource(
      ctx,
      new URL(endpoint + "/" + eventId(row.id)),
      {}
    );
    if (res.status !== 200 || res.redirected) {
      await res.body?.cancel();
      throw Error("SERVICE_UNVERIFIED");
    }
    const event = asRecord(JSON.parse((await readBoundedDriveBody(res, 65536)).toString("utf8")));
    this.accounts.assertWriteContext(ctx);
    if (
      event.id !== eventId(row.id) ||
      event.status !== "confirmed" ||
      event.summary !== data.title ||
      event.description !== data.reply ||
      Date.parse(String(asRecord(event.start).dateTime)) !== data.start ||
      Date.parse(String(asRecord(event.end).dateTime)) !== data.end ||
      event.attendeesOmitted ||
      !Array.isArray(event.attendees) ||
      JSON.stringify(
        (event.attendees as unknown[]).map((a) => String(asRecord(a).email).toLowerCase()).sort()
      ) !== JSON.stringify([...data.guests].sort())
    )
      throw Error("SERVICE_UNVERIFIED");
    this.change(row, "verified");
    return this.view(p, row.id);
  }
  async reconcile(p: Project, id: string, version: string) {
    const row = this.current(p, id, version),
      data = this.unpack(p, row);
    this.assertLinks(p, data);
    if (!["checking", "uncertain", "verified"].includes(row.status)) return stale();
    const ctx = this.accounts.writeContext({ ...p, service: "google-calendar" });
    try {
      return await this.verify(p, row, ctx, data);
    } catch (error) {
      if (row.status === "verified" && this.change(row, "uncertain")) return this.view(p, id);
      if (error instanceof Error && error.message === "SERVICE_UNVERIFIED") return this.view(p, id);
      throw error;
    }
  }
  async confirm(p: Project, id: string, version: string, sha: string) {
    const row = this.current(p, id, version),
      data = this.unpack(p, row);
    const fresh = () => {
      if (
        row.status !== "preview" ||
        this.now() >= Math.min(data.start, row.created_at + 900000) ||
        digest(data.file) !== sha
      )
        stale();
      if (!this.inviteAllowed(p, row)) throw Error("SERVICE_INVITE_FORBIDDEN");
    };
    fresh();
    this.assertLinks(p, data);
    const ctx = this.accounts.writeContext({ ...p, service: "google-calendar" });
    const { letter, calendar } = await this.observe(
      p,
      "confirm:" + version,
      data.message,
      data.start,
      data.minutes
    );
    if (letter.source !== data.source) return stale();
    try {
      findSlot(calendar, data.start, data.zone, data.minutes, true);
    } catch (error) {
      if (error instanceof Error && error.message === "SERVICE_CALENDAR_BUSY")
        this.change(row, "conflict");
      throw error;
    }
    const url = new URL(endpoint);
    url.searchParams.set("sendUpdates", "all");
    const invitation = {
      id: eventId(id),
      summary: data.title,
      description: data.reply,
      start: { dateTime: iso(data.start), timeZone: data.zone },
      end: { dateTime: iso(data.end), timeZone: data.zone },
      attendees: data.guests.map((email) => ({ email })),
      guestsCanInviteOthers: false,
      guestsCanSeeOtherGuests: false
    };
    const claimed = { ...row, status: "checking" as const };
    let sent = false;
    try {
      const res = await this.accounts.requestWriteResource(
        ctx,
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(invitation)
        },
        () => {
          fresh();
          this.assertLinks(p, data);
          if (!this.change(row, "checking")) stale();
          sent = true;
        }
      );
      await res.body?.cancel();
      if ([400, 401, 403, 404, 422].includes(res.status)) {
        this.change(claimed, "declined");
        throw Error("SERVICE_PROVIDER_REFUSED");
      }
      if (!res.ok || res.redirected) throw Error("SERVICE_UNVERIFIED");
      return await this.verify(p, claimed, ctx, data);
    } catch (error) {
      if (!sent) throw error;
      if (this.change(claimed, "uncertain")) return this.view(p, id);
      throw error;
    }
  }
  async device(
    p: Project,
    id: string,
    version: string,
    key: string,
    action: "schedule" | "opened",
    sha: string
  ) {
    const row = this.current(p, id, version),
      data = this.unpack(p, row);
    this.assertLinks(p, data);
    if (row.status !== "verified" || digest(data.file) !== sha) return stale();
    const due = data.start - 900000;
    if (action === "schedule" && !row.task_id) {
      // Re-read the event after the gap between sending and choosing a reminder.
      // A changed or unavailable event cannot authorize a new scheduled action.
      const current = await this.reconcile(p, id, version);
      if (current.status !== "verified") return current;
      if (current.task) {
        const latest = this.current(p, id, version);
        if (latest.device_hash !== digest(key)) throw Error("SERVICE_OTHER_DEVICE");
        return current;
      }
      this.assertLinks(p, data);
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const task = this.tasks.create({
          ownerId: p.ownerId,
          projectId: p.projectId,
          chatId: null,
          clientRequestId: id,
          kind: "message",
          mode: "once",
          dueAt: iso(due),
          requireFuture: true,
          payload: {
            text: "Koswork · откройте памятку к встрече на выбранном ПК в плане проекта.",
            automatic: "reminder",
            time_zone: data.zone
          }
        });
        if (
          !this.db
            .prepare(
              "UPDATE kosmora_work_mail_meetings SET device_hash=?,task_id=? WHERE id=? AND status='verified' AND task_id IS NULL"
            )
            .run(digest(key), task.id, id).changes
        )
          stale();
        this.db.exec("COMMIT");
      } catch {
        this.db.exec("ROLLBACK");
        throw Error("SERVICE_SCHEDULE_FAILED");
      }
    } else if (row.device_hash !== digest(key)) throw Error("SERVICE_OTHER_DEVICE");
    else if (action === "opened") {
      if (this.summary(p, row).task?.state !== "waiting_device") return stale();
      this.db
        .prepare(
          "UPDATE kosmora_work_mail_meetings SET opened_at=? WHERE id=? AND opened_at IS NULL"
        )
        .run(this.now(), id);
    }
    return this.view(p, id);
  }
}
