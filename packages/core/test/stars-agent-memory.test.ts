import { describe, expect, it } from "vitest";
import {
  AgentContextError,
  AgentMemoryError,
  assertTwoProjectsIsolated,
  buildAgentContext,
  createMemoryCheckpoint,
  requirementsFingerprint,
  resumeFromCheckpoint,
  verifyContinuation,
  type AgentContextRequest,
  type AgentKnowledge
} from "../src/index.js";

const NOW = "2026-12-08T10:00:00.000Z";
const base = (
  id: string,
  kind: AgentKnowledge["kind"],
  text: string,
  scope: AgentKnowledge["scope"],
  owner: string,
  project: string,
  extra: Partial<AgentKnowledge> & { source_id?: string } = {}
): AgentKnowledge => ({
  id,
  kind,
  text,
  title: id,
  scope,
  version: 1,
  updated_at: NOW,
  ...extra,
  origin: {
    owner_id: owner,
    business_id: `${owner}-biz`,
    project_id: project,
    ...(extra.origin ?? {}),
    ...(extra.source_id ? { source_id: extra.source_id } : {})
  }
});

const request = (over: Partial<AgentContextRequest> = {}): AgentContextRequest => ({
  agent_id: "agent-a",
  owner_id: "owner",
  business_id: "owner-biz",
  project_id: "project-1",
  step: "step-3",
  query: "compare suppliers",
  max_bytes: 20_000,
  allowed_scopes: ["team", "business", "project"],
  now: NOW,
  ...over
});

describe("Stars agent context: per-step selection and isolation", () => {
  it("keeps requirements, drops revoked/expired and refuses a foreign project", () => {
    const knowledge: AgentKnowledge[] = [
      base(
        "constraint-1",
        "constraint",
        "Use only catalogued suppliers",
        "team",
        "owner",
        "project-1",
        {
          priority: true
        }
      ),
      base("decision-1", "decision", "Owner chose supplier A", "business", "owner", "project-1"),
      base("fact-1", "fact", "Old price 100", "project", "owner", "project-1", {
        source_id: "src-revoked",
        revoked: true
      }),
      base("fact-2", "fact", "Expired note", "project", "owner", "project-1", {
        expires_at: "2026-12-07T00:00:00.000Z"
      }),
      base("foreign-1", "decision", "Other project decision", "project", "owner", "project-2"),
      base("personal-1", "fact", "Agent private note", "personal", "owner", "project-1", {
        origin: { owner_id: "owner", agent_id: "agent-b" }
      })
    ];
    const bundle = buildAgentContext(knowledge, request());
    const ids = bundle.items.map((item) => item.id);
    expect(ids).toContain("constraint-1");
    expect(ids).toContain("decision-1");
    expect(ids).not.toContain("fact-1");
    expect(ids).not.toContain("fact-2");
    expect(ids).not.toContain("foreign-1");
    expect(ids).not.toContain("personal-1");
    expect(bundle.revoked_refused).toBe(1);
    expect(bundle.denied).toBeGreaterThanOrEqual(2);
    expect(bundle.requirements_sha256).toBe(
      requirementsFingerprint(
        bundle.items.filter((i) => i.kind === "decision" || i.kind === "constraint")
      )
    );
    expect(bundle.bytes).toBeLessThanOrEqual(bundle.budget_bytes);
  });

  it("proves two projects stay isolated and personal knowledge is never auto-shared", () => {
    const knowledge: AgentKnowledge[] = [
      base(
        "shared-constraint",
        "constraint",
        "Never invent sources",
        "team",
        "owner",
        "project-1",
        {
          priority: true
        }
      ),
      base("p1", "decision", "Project 1 decision", "project", "owner", "project-1"),
      base("p2", "decision", "Project 2 decision", "project", "owner", "project-2"),
      base("private", "fact", "Private", "personal", "owner", "project-1", {
        origin: { owner_id: "owner", agent_id: "agent-a" }
      })
    ];
    const a = buildAgentContext(knowledge, request({ project_id: "project-1" }));
    const b = buildAgentContext(
      knowledge,
      request({ project_id: "project-2", agent_id: "agent-b" })
    );
    expect(a.items.map((i) => i.id)).toContain("p1");
    expect(a.items.map((i) => i.id)).not.toContain("p2");
    expect(b.items.map((i) => i.id)).toContain("p2");
    expect(a.items.map((i) => i.id)).not.toContain("private");
    expect(assertTwoProjectsIsolated(a, b)).toBeUndefined();
    expect(() =>
      assertTwoProjectsIsolated(
        a,
        buildAgentContext(knowledge, request({ project_id: "project-1" }))
      )
    ).toThrow(AgentContextError);
  });

  it("applies only accepted corrections", () => {
    const knowledge: AgentKnowledge[] = [
      base("skill-owner", "skill", "Owner style", "team", "owner", "project-1", {
        origin: { owner_id: "owner", provenance: "owner", accepted: true }
      }),
      base("skill-correction", "correction", "Draft correction", "team", "owner", "project-1", {
        origin: { owner_id: "owner", provenance: "owner_correction", accepted: false }
      }),
      base("skill-accepted", "correction", "Accepted correction", "team", "owner", "project-1", {
        origin: { owner_id: "owner", provenance: "owner", accepted: true }
      })
    ];
    const ids = buildAgentContext(knowledge, request()).items.map((i) => i.id);
    expect(ids).toContain("skill-owner");
    expect(ids).toContain("skill-accepted");
    expect(ids).not.toContain("skill-correction");
  });
});

describe("Stars agent memory: restart, replacement, revocation", () => {
  const knowledge: AgentKnowledge[] = [
    base(
      "constraint",
      "constraint",
      "Never repeat an external effect",
      "team",
      "owner",
      "project-1",
      {
        priority: true,
        source_id: "src-constraint"
      }
    ),
    base("decision", "decision", "Use supplier A", "business", "owner", "project-1"),
    base("fact", "fact", "Price 100", "project", "owner", "project-1", { source_id: "src-fact" }),
    base("handoff", "handoff", "Continue from step 3", "team", "owner", "project-1", {
      handoff_to: "agent-b",
      origin: { owner_id: "owner", agent_id: "agent-a" }
    })
  ];

  it("survives restart with requirements intact and honest byte accounting", () => {
    const checkpoint = createMemoryCheckpoint({
      id: "cp-1",
      mission_id: "mission-1",
      step: "step-3",
      from_agent: "agent-a",
      to_agent: "agent-b",
      owner_id: "owner",
      business_id: "owner-biz",
      project_id: "project-1",
      knowledge,
      created_at: NOW
    });
    const before = buildAgentContext(knowledge, request());
    const after = resumeFromCheckpoint({
      checkpoint,
      replacement_agent_id: "agent-b",
      request: request({ agent_id: "agent-b", replacing_agent_id: "agent-b" })
    });
    expect(after.requirements_sha256).toBe(checkpoint.requirements_sha256);
    expect(after.items.map((i) => i.id)).toContain("handoff");
    const report = verifyContinuation({ before, after, maxGrowthRatio: 1.5 });
    expect(report.ok).toBe(true);
    expect(report.requirements_preserved).toBe(true);
    expect(report.growth_ratio).toBeLessThanOrEqual(1.5);
  });

  it("refuses a foreign checkpoint and never promotes personal knowledge", () => {
    const checkpoint = createMemoryCheckpoint({
      id: "cp-2",
      mission_id: "mission-1",
      step: "step-3",
      from_agent: "agent-a",
      to_agent: "agent-b",
      owner_id: "owner",
      business_id: "owner-biz",
      project_id: "project-1",
      knowledge,
      created_at: NOW
    });
    expect(() =>
      resumeFromCheckpoint({
        checkpoint,
        replacement_agent_id: "agent-c",
        request: request({ agent_id: "agent-c" })
      })
    ).toThrow(AgentMemoryError);
    const personal = base("private", "fact", "Private", "personal", "owner", "project-1", {
      origin: { owner_id: "owner", agent_id: "agent-a" }
    });
    const withPersonal = createMemoryCheckpoint({
      id: "cp-3",
      mission_id: "mission-1",
      step: "step-3",
      from_agent: "agent-a",
      to_agent: "agent-b",
      owner_id: "owner",
      business_id: "owner-biz",
      project_id: "project-1",
      knowledge: [...knowledge, personal],
      created_at: NOW
    });
    expect(JSON.stringify(withPersonal)).not.toContain("Private");
    expect(() =>
      resumeFromCheckpoint({
        checkpoint: withPersonal,
        replacement_agent_id: "agent-b",
        request: request({ agent_id: "agent-a", allowed_scopes: ["personal", "team"] })
      })
    ).toThrow("FOREIGN_CHECKPOINT");
    const after = resumeFromCheckpoint({
      checkpoint: withPersonal,
      replacement_agent_id: "agent-b",
      request: request({ agent_id: "agent-b", replacing_agent_id: "agent-b" })
    });
    expect(after.items.map((i) => i.id)).not.toContain("private");
  });

  it("keeps personal notes only on same-agent restarts and checks the named recipient", () => {
    const privateNote = base("personal", "fact", "private note", "personal", "owner", "project-1", {
      origin: { owner_id: "owner", agent_id: "agent-a" }
    });
    const checkpoint = createMemoryCheckpoint({
      id: "restart",
      mission_id: "mission-1",
      step: "step-3",
      from_agent: "agent-a",
      to_agent: "agent-a",
      owner_id: "owner",
      business_id: "owner-biz",
      project_id: "project-1",
      knowledge: [
        ...knowledge,
        privateNote,
        base("foreign", "fact", "unrelated", "team", "owner", "project-1", {
          origin: { owner_id: "owner", business_id: "other-business" }
        })
      ],
      created_at: NOW
    });
    expect(checkpoint.knowledge.map((item) => item.id)).toContain("personal");
    expect(checkpoint.knowledge.map((item) => item.id)).not.toContain("handoff");
    expect(checkpoint.knowledge.map((item) => item.id)).not.toContain("foreign");
    const restart = {
      checkpoint,
      replacement_agent_id: "agent-a",
      request: request({ allowed_scopes: ["personal", "team", "business", "project"] })
    };
    expect(resumeFromCheckpoint(restart).items.map((item) => item.id)).toContain("personal");
    expect(() =>
      resumeFromCheckpoint({
        ...restart,
        request: request({ replacing_agent_id: "agent-b" })
      })
    ).toThrow("FOREIGN_CHECKPOINT");
    expect(() =>
      resumeFromCheckpoint({
        ...restart,
        request: request({ allowed_scopes: ["project"] })
      })
    ).toThrow("REQUIREMENT_LOST");
  });

  it("revokes a source after checkpoint publication and stops using it", () => {
    const checkpoint = createMemoryCheckpoint({
      id: "cp-4",
      mission_id: "mission-1",
      step: "step-3",
      from_agent: "agent-a",
      to_agent: "agent-b",
      owner_id: "owner",
      business_id: "owner-biz",
      project_id: "project-1",
      knowledge,
      created_at: NOW
    });
    const after = resumeFromCheckpoint({
      checkpoint,
      replacement_agent_id: "agent-b",
      request: request({ agent_id: "agent-b", replacing_agent_id: "agent-b" })
    });
    expect(after.items.map((i) => i.id)).toContain("fact");
    // The source receipt is revoked after the checkpoint was created.
    const revoked = resumeFromCheckpoint({
      checkpoint,
      replacement_agent_id: "agent-b",
      request: request({ agent_id: "agent-b", replacing_agent_id: "agent-b" }),
      revoked_sources: ["src-fact"]
    });
    expect(revoked.items.map((i) => i.id)).not.toContain("fact");
    expect(revoked.revoked_refused).toBe(1);
    expect(revoked.requirements_sha256).toBe(checkpoint.requirements_sha256);
    // Revoking a required constraint is a requirement loss: fail closed.
    expect(() =>
      resumeFromCheckpoint({
        checkpoint,
        replacement_agent_id: "agent-b",
        request: request({ agent_id: "agent-b", replacing_agent_id: "agent-b" }),
        revoked_sources: ["src-constraint"]
      })
    ).toThrow(AgentMemoryError);
  });
});
