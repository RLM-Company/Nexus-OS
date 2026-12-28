import type { DatabaseSync } from "node:sqlite";
import {
  CHAT_SKILLS_MAX_COUNT,
  CHAT_SKILLS_MAX_BYTES,
  type ChatSkillReference,
  type ChatSkillSnapshot,
  type ChatSkillSelection
} from "@cosmora/contracts";

export class ChatSkillError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string
  ) {
    super(message);
  }
}

/** Selection is versioned; accepted runs retain text independently of the mutable catalog. */
export class ChatSkillStore {
  constructor(private readonly sql: DatabaseSync) {}
  private assertChat(chatId: string, ownerId: string) {
    if (
      !this.sql
        .prepare("SELECT 1 FROM general_chats WHERE id=? AND owner_id=?")
        .get(chatId, ownerId)
    )
      throw new ChatSkillError(404, "Чат не найден.");
  }
  get(chatId: string, ownerId: string): ChatSkillSelection {
    this.assertChat(chatId, ownerId);
    const current = this.sql
      .prepare("SELECT version,updated_at FROM chat_skill_settings WHERE chat_id=?")
      .get(chatId) as { version: number; updated_at: string } | undefined;
    const items = this.sql
      .prepare(
        `SELECT s.skill_id,s.version,v.name,v.summary,v.instructions,'chat' AS scope
      FROM chat_skill_selections s JOIN owner_skill_versions v ON v.skill_id=s.skill_id AND v.version=s.version
      WHERE s.chat_id=? AND v.owner_id=? ORDER BY s.position`
      )
      .all(chatId, ownerId) as unknown as ChatSkillSnapshot[];
    return { version: current?.version ?? 0, updated_at: current?.updated_at ?? null, items };
  }
  update(
    chatId: string,
    ownerId: string,
    expectedVersion: number,
    refs: ChatSkillReference[]
  ): ChatSkillSelection {
    if (
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 0 ||
      expectedVersion >= Number.MAX_SAFE_INTEGER ||
      !Array.isArray(refs) ||
      refs.length > CHAT_SKILLS_MAX_COUNT ||
      new Set(refs.map((x) => x.skill_id)).size !== refs.length
    )
      throw new ChatSkillError(400, "Выберите до трёх разных Skills.");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const current = this.get(chatId, ownerId);
      if (
        this.sql
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(ownerId)
      )
        throw new ChatSkillError(409, "Данные аккаунта временно недоступны для изменения.");
      if (
        this.sql
          .prepare(
            "SELECT 1 FROM general_chat_runs WHERE chat_id=? AND status IN ('queued','running')"
          )
          .get(chatId)
      )
        throw new ChatSkillError(409, "Остановите ответ перед изменением Skills.");
      if (current.version !== expectedVersion)
        throw new ChatSkillError(
          409,
          "Skills чата изменены в другой вкладке. Загрузите сохранённый выбор."
        );
      const items = refs.map((ref) => {
        const row = this.sql
          .prepare(
            `SELECT skill_id,version,name,summary,instructions,'chat' AS scope FROM owner_skill_versions
          WHERE skill_id=? AND version=? AND owner_id=?`
          )
          .get(ref.skill_id, ref.version, ownerId) as ChatSkillSnapshot | undefined;
        if (!row) throw new ChatSkillError(404, "Выбранный Skill или его версия недоступны.");
        return row;
      });
      if (new TextEncoder().encode(JSON.stringify(items)).length > CHAT_SKILLS_MAX_BYTES)
        throw new ChatSkillError(
          400,
          "Выбранные инструкции превышают общий размер 16 КБ. Сократите их или выберите меньше Skills."
        );
      this.sql
        .prepare(
          `INSERT INTO chat_skill_settings(chat_id,version,updated_at) VALUES(?,?,?)
        ON CONFLICT(chat_id) DO UPDATE SET version=excluded.version,updated_at=excluded.updated_at`
        )
        .run(chatId, current.version + 1, new Date().toISOString());
      this.sql.prepare("DELETE FROM chat_skill_selections WHERE chat_id=?").run(chatId);
      const insert = this.sql.prepare(
        "INSERT INTO chat_skill_selections(chat_id,skill_id,version,position) VALUES(?,?,?,?)"
      );
      items.forEach((item, i) => insert.run(chatId, item.skill_id, item.version, i));
      const result = this.get(chatId, ownerId);
      this.sql.exec("COMMIT");
      return result;
    } catch (cause) {
      this.sql.exec("ROLLBACK");
      throw cause;
    }
  }
  /** Read only bounded, completed turns from this owner's current, non-private conversation. */
  experience(runId: string, owner: string) {
    return this.sql
      .prepare(
        `SELECT r.id,substr(u.content,1,4000) AS question,substr(a.content,1,8000) AS answer,
        COALESCE(s.skills_json,'[]') AS skills, c.project_id AS project
      FROM general_chat_runs target
      JOIN general_chats c ON c.id=target.chat_id
      JOIN general_chat_runs r ON r.chat_id=c.id AND r.rowid<=target.rowid
      JOIN general_chat_messages u ON u.run_id=r.id AND u.role='user' AND u.chat_id=c.id
      JOIN general_chat_messages a ON a.run_id=r.id AND a.role='assistant' AND a.chat_id=c.id
      LEFT JOIN chat_run_skill_snapshots s ON s.run_id=r.id
      WHERE target.id=? AND c.owner_id=? AND c.confidential=0 AND c.project_id IS NULL
        AND u.owner_id=c.owner_id AND a.owner_id=c.owner_id AND r.status='succeeded'
        AND length(a.content)<=8000 AND a.status='completed' AND u.status='completed' AND u.attachments_json='[]'
        AND u.web_search=0 AND u.text_action_json IS NULL
      ORDER BY r.rowid DESC LIMIT 12`
      )
      .all(runId, owner) as unknown as Array<{
      id: string;
      question: string;
      answer: string;
      skills: string;
      project: string | null;
    }>;
  }
  /** Only single-skill turns can be attributed. Bound the read before loading message bodies. */
  reviewSamples(chatId: string, owner: string) {
    this.assertChat(chatId, owner);
    return this.sql
      .prepare(
        `
      WITH recent AS MATERIALIZED (
        SELECT r.id FROM general_chat_runs r JOIN general_chats c ON c.id=r.chat_id
        WHERE c.id=? AND c.owner_id=? AND c.confidential=0 AND c.project_id IS NULL
          AND r.status='succeeded' ORDER BY r.rowid DESC LIMIT 40
      )
      SELECT substr(u.content,1,512) AS question,a.content AS answer,s.skills_json AS skills
      FROM recent r JOIN chat_run_skill_snapshots s ON s.run_id=r.id
      JOIN general_chat_messages u ON u.run_id=r.id AND u.role='user'
      JOIN general_chat_messages a ON a.run_id=r.id AND a.role='assistant'
      WHERE json_array_length(s.skills_json)=1 AND length(a.content) BETWEEN 1 AND 20000
        AND u.status='completed' AND a.status='completed' AND u.chat_id=? AND a.chat_id=?
        AND u.attachments_json='[]' AND u.web_search=0 AND u.text_action_json IS NULL
    `
      )
      .all(chatId, owner, chatId, chatId) as unknown as Array<{
      question: string;
      answer: string;
      skills: string;
    }>;
  }
  matchesTask(runId: string, owner: string, refs: ChatSkillReference[] = []) {
    const pinned = this.forRun(runId, owner)?.items.filter((item) => item.scope === "task") ?? [];
    return (
      refs.length === pinned.length &&
      refs.every(
        (ref, index) =>
          ref.skill_id === pinned[index]?.skill_id && ref.version === pinned[index]?.version
      )
    );
  }
  /** Called only inside the same transaction that accepts the message and run. */
  snapshotRun(
    runId: string,
    chatId: string,
    ownerId: string,
    refs: ChatSkillReference[] = []
  ): void {
    const selection = this.get(chatId, ownerId);
    if (refs.length) {
      const ids = new Set(refs.map((ref) => ref.skill_id));
      if (ids.size !== refs.length || ids.size > CHAT_SKILLS_MAX_COUNT)
        throw new ChatSkillError(400, "Выберите до трёх разных инструментов.");
      const task = refs.map((ref) => {
        const row = this.sql
          .prepare(
            `SELECT v.skill_id,v.version,v.name,v.summary,v.instructions,'task' AS scope
          FROM owner_skill_versions v JOIN owner_skills s ON s.id=v.skill_id AND s.owner_id=v.owner_id AND s.current_version=v.version
          WHERE v.skill_id=? AND v.version=? AND v.owner_id=?`
          )
          .get(ref.skill_id, ref.version, ownerId) as ChatSkillSnapshot | undefined;
        if (!row)
          throw new ChatSkillError(409, "Инструмент изменён или удалён. Выберите его заново.");
        return row;
      });
      selection.items = [...task, ...selection.items.filter((item) => !ids.has(item.skill_id))];
      if (
        selection.items.length > CHAT_SKILLS_MAX_COUNT ||
        new TextEncoder().encode(JSON.stringify(selection.items)).length > CHAT_SKILLS_MAX_BYTES
      )
        throw new ChatSkillError(
          400,
          "Вместе с навыками чата доступно до трёх инструментов и 16 КБ инструкций."
        );
    }
    const inserted = this.sql
      .prepare(
        `INSERT INTO chat_run_skill_snapshots(run_id,selection_version,skills_json)
      SELECT r.id,?,? FROM general_chat_runs r JOIN general_chats c ON c.id=r.chat_id
      WHERE r.id=? AND r.chat_id=? AND c.owner_id=?`
      )
      .run(selection.version, JSON.stringify(selection.items), runId, chatId, ownerId);
    if (Number(inserted.changes) !== 1) throw new ChatSkillError(404, "Ответ не найден.");
  }
  forRun(
    runId: string,
    ownerId: string
  ): { selection_version: number; items: ChatSkillSnapshot[] } | null {
    const row = this.sql
      .prepare(
        `SELECT s.selection_version,s.skills_json FROM general_chat_runs r
      JOIN general_chats c ON c.id=r.chat_id LEFT JOIN chat_run_skill_snapshots s ON s.run_id=r.id
      WHERE r.id=? AND c.owner_id=?`
      )
      .get(runId, ownerId) as
      { selection_version: number | null; skills_json: string | null } | undefined;
    if (!row) return null;
    // Runs accepted before migration had no Skills. Never resolve their selection retroactively.
    return {
      selection_version: row.selection_version ?? 0,
      items: row.skills_json ? (JSON.parse(row.skills_json) as ChatSkillSnapshot[]) : []
    };
  }
  copy(sourceId: string, targetId: string, ownerId: string): void {
    this.assertChat(sourceId, ownerId);
    this.assertChat(targetId, ownerId);
    this.sql
      .prepare(
        `INSERT INTO chat_skill_settings(chat_id,version,updated_at)
      SELECT ?,version,updated_at FROM chat_skill_settings WHERE chat_id=?`
      )
      .run(targetId, sourceId);
    this.sql
      .prepare(
        `INSERT INTO chat_skill_selections(chat_id,skill_id,version,position)
      SELECT ?,skill_id,version,position FROM chat_skill_selections WHERE chat_id=?`
      )
      .run(targetId, sourceId);
  }
}
