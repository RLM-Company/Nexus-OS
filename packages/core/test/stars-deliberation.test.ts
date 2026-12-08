import { describe, expect, it } from "vitest";
import {
  addClaim,
  addObjection,
  conclude,
  createDeliberation,
  decide,
  DeliberationError,
  followUpTasks
} from "../src/stars-deliberation.js";

const at = (n: number) => `2026-12-08T10:0${n}:00.000Z`;

const conference = () =>
  createDeliberation({
    meeting_id: "meeting-1",
    topic: "Менять ли поставщика",
    moderator_id: "chief",
    participants: [
      { id: "chief", role: "moderator" },
      { id: "researcher", role: "agent", agent_id: "agent-r" },
      { id: "executor", role: "agent", agent_id: "agent-e" },
      { id: "observer", role: "observer" }
    ]
  });

describe("Stars conference deliberation", () => {
  it("requires a moderator, keeps fact/hypothesis separate and refuses shallow agreement", () => {
    expect(() =>
      createDeliberation({
        meeting_id: "m",
        topic: "t",
        moderator_id: "chief",
        participants: [{ id: "chief", role: "agent" }]
      })
    ).toThrow(DeliberationError);
    let state = conference();
    state = addClaim(state, {
      participant_id: "researcher",
      kind: "fact",
      text: "Текущий поставщик срывает срок 3 раза",
      at: at(0)
    });
    state = addClaim(state, {
      participant_id: "researcher",
      kind: "hypothesis",
      text: "Новый поставщик может быть быстрее",
      at: at(1)
    });
    expect(state.claims.map((c) => c.kind)).toEqual(["fact", "hypothesis"]);
    expect(() =>
      addObjection(state, {
        participant_id: "executor",
        target_claim_id: state.claims[1]!.id,
        weak_point: "",
        proposal: "проверить",
        at: at(2)
      })
    ).toThrow("INVALID_DELIBERATION");
    expect(() =>
      addClaim(state, {
        participant_id: "observer",
        kind: "fact",
        text: "я просто согласен",
        at: at(2)
      })
    ).toThrow("NOT_MODERATOR");
  });

  it("records an objection with a weak point, then changes the decision with a basis", () => {
    let state = conference();
    state = addClaim(state, {
      participant_id: "researcher",
      kind: "argument_for",
      text: "Смена поставщика ускорит доставку",
      at: at(0)
    });
    const target = state.claims[0]!.id;
    state = addObjection(state, {
      participant_id: "executor",
      target_claim_id: target,
      weak_point: "нет теста совместимости с текущим API",
      proposal: "прогнать пилот на неделю до смены",
      at: at(1)
    });
    expect(state.objections[0]!.proposal).toContain("пилот");
    expect(() =>
      decide(state, {
        moderator_id: "researcher",
        text: "решено",
        basis: target,
        at: at(2)
      })
    ).toThrow("NOT_MODERATOR");
    state = decide(state, {
      moderator_id: "chief",
      text: "Сменить поставщика сразу",
      basis: target,
      at: at(2)
    });
    const first = state.decisions[0]!;
    state = decide(state, {
      moderator_id: "chief",
      text: "Сначала пилот, затем смена",
      basis: `${target} ${state.objections[0]!.id}`,
      changed_from: first.id,
      at: at(3)
    });
    expect(state.decisions[1]!.changed_from).toBe(first.id);
    expect(state.decisions[1]!.basis).toContain(state.objections[0]!.id);
    state = conclude(state, "chief");
    expect(state.status).toBe("concluded");
    expect(() =>
      addClaim(state, {
        participant_id: "researcher",
        kind: "fact",
        text: "поздно",
        at: at(4)
      })
    ).toThrow("CLOSED");
  });

  it("builds stable idempotency keys for follow-up assignments", () => {
    let state = conference();
    state = addClaim(state, {
      participant_id: "researcher",
      kind: "fact",
      text: "есть риск",
      at: at(0)
    });
    state = decide(state, {
      moderator_id: "chief",
      text: "Провести пилот",
      basis: state.claims[0]!.id,
      at: at(1)
    });
    const args = {
      decision_id: state.decisions[0]!.id,
      target_agent: "executor",
      task: "Подготовить пилот",
      mission_id: "m-1",
      node_id: "n-1",
      created_at: at(2)
    };
    const first = followUpTasks(state, args)[0]!;
    const replay = followUpTasks(state, args)[0]!;
    expect(replay.idempotency_key).toBe(first.idempotency_key);
    expect(first.target_agent).toBe("agent-e");
    expect(first.mission_id).toBe("m-1");
    expect(() => followUpTasks(state, { ...args, target_agent: "observer" })).toThrow(
      "UNKNOWN_PARTICIPANT"
    );
  });
});
