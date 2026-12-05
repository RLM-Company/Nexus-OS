export type ModelFile = { name: string; bytes: number; sha256: string; data: string };
export type ModelAnalysis = {
  coordinate_system: string;
  unit: string;
  vertices: number;
  triangles: number;
  bounds: { min: number[]; max: number[]; size: number[] };
  warnings: string[];
  limitations: string;
};
export type ModelRecord = {
  id: string;
  created_at: string;
  source: string;
  source_sha256: string;
  engine: string;
  files: ModelFile[];
  analysis?: ModelAnalysis;
  assessment?: {
    summary: string;
    preview_used: boolean;
    dimensions_checked: boolean;
    source_sha256: string;
    chat_id: string;
  };
};
export type FormaAgentState = {
  id: string;
  status: string;
  phase: string;
  message: string;
  calls: number;
  builds: number;
  can_resume: boolean;
  preview_used: boolean;
  chat_id?: string;
  started_at?: string;
  goal?: string;
  dimensions?: number[];
};
export type FormaReply = {
  ok: boolean;
  message?: string;
  installed?: boolean;
  records?: ModelRecord[];
  record?: ModelRecord;
  agent_supported?: boolean;
  agent?: FormaAgentState | null;
};
export type FormaBridge = {
  request(input: {
    action: string;
    scope?: string;
    id?: string;
    source?: string;
    goal?: string;
    dimensions?: number[];
  }): Promise<FormaReply>;
};
