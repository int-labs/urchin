// The databank UI's one door to the server: window.urchin.databank, from the preload.
// Main forwards each call to server/ after checking the role, so this file never sees a URL.

export type FieldType = "string" | "text" | "enum" | "ref" | "refs" | "int" | "number" | "date" | "boolean" | "list" | "json";

export interface Field {
  name: string;
  type: FieldType;
  required: boolean;
  nullable: boolean;
  writable: boolean;
  options?: string[];
  ref?: string | null;
  fields?: Field[];
}

export interface CollectionSchema {
  name: string;
  label: string;
  group: string;
  titleField: string;
  versionOf?: string;
  readOnly?: boolean;
  fields: Field[];
}

export type Doc = { _id: string } & Record<string, unknown>;
export type Action = "create" | "read" | "update" | "delete";

export interface Access {
  role: "admin" | "member";
  memberCreate: string[];
}

interface Bridge {
  databank: {
    request: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
    access: () => Promise<Access>;
  };
  openInterview: () => Promise<void>;
}

declare global {
  interface Window {
    urchin?: Bridge;
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly details: unknown;

  constructor(status: number, message: string, details: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function bridge(): Bridge {
  if (!window.urchin) throw new ApiError(0, "Open this page in the urchin app: the databank is reached through Electron", null);
  return window.urchin;
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { status, body: data } = await bridge().databank.request(method, path, body);
  if (status >= 400) {
    const error = (data ?? {}) as { error?: string; details?: unknown };
    throw new ApiError(status, error.error ?? `Request failed (${status})`, error.details);
  }
  return data as T;
}

export const getAccess = () => bridge().databank.access();
export const openInterview = () => bridge().openInterview();

// Mirrors the main process's rules, only to hide what would be refused anyway
export function can(access: Access | null, action: Action, collection: string): boolean {
  if (!access) return false;
  if (access.role === "admin") return true;
  if (action === "read") return !["audit_log", "interview_snapshot"].includes(collection);
  if (action === "create") return access.memberCreate.includes(collection);
  return false;
}

// --- Where each collection lives on the server ---

const LIBRARY = ["rules", "role_objectives", "context_entry", "scenario", "scoring_framework"];
const PATHS: Record<string, string> = {
  persona: "/personas",
  persona_version: "/persona-versions",
  databank: "/databanks",
  databank_version: "/databank-versions",
  audit_log: "/audit-log",
  interview_snapshot: "/interview-snapshots",
};

export const isLibrary = (collection: string) => LIBRARY.includes(collection);
export const basePath = (collection: string) => (isLibrary(collection) ? `/library/${collection}` : PATHS[collection] ?? `/${collection}`);

export const list = (collection: string) => call<Doc[]>("GET", basePath(collection));
export const getOne = (collection: string, id: string) => call<Doc>("GET", `${basePath(collection)}/${id}`);
export const update = (collection: string, id: string, changes: Record<string, unknown>) =>
  call<Doc>("PATCH", `${basePath(collection)}/${id}`, changes);
export const remove = (collection: string, id: string) => call<null>("DELETE", `${basePath(collection)}/${id}`);
export const reorder = (collection: string, ids: string[]) => call<Doc[]>("PUT", `${basePath(collection)}/order`, { ids });

// A version is created under its parent: POST /personas/:id/versions
export function create(schema: CollectionSchema, values: Record<string, unknown>): Promise<Doc> {
  if (schema.versionOf) {
    const parentField = `${schema.versionOf}_id`;
    const { [parentField]: parentId, ...rest } = values;
    return call<Doc>("POST", `${PATHS[schema.versionOf]}/${String(parentId)}/versions`, rest);
  }
  return call<Doc>("POST", basePath(schema.name), values);
}

export const newDraftFrom = (schema: CollectionSchema, version: Doc) =>
  call<Doc>("POST", `${PATHS[schema.versionOf ?? ""]}/${String(version[`${schema.versionOf}_id`])}/versions`, { from_version_id: version._id });

export const publish = (collection: string, id: string) => call<Doc>("POST", `${basePath(collection)}/${id}/publish`);
export const archive = (collection: string, id: string) => call<Doc>("POST", `${basePath(collection)}/${id}/archive`);

export interface PromptPreview {
  status: string;
  text: string;
  hash: string;
  problems: string[];
}
export const promptPreview = (id: string) => call<PromptPreview>("GET", `/databank-versions/${id}/prompt`);

// --- Interviews: transcripts and the observer's scores ---

export interface Turn {
  _id: string;
  item_id: string;
  speaker: "ai" | "subject";
  text: string;
  seq: number;
  at: string;
}

export interface CriterionScore {
  criterion: string;
  weight: number;
  score: number;
  enough_evidence: boolean;
  reasoning: string;
  evidence: { quote: string; found: boolean }[];
}

export interface Evaluation {
  status: "pending" | "done" | "failed";
  model: string;
  scores?: CriterionScore[];
  total?: number | null;
  stage_reached?: string | null;
  summary?: string | null;
  error?: string | null;
  created_at: string;
  finished_at?: string | null;
}

export interface InterviewRow {
  _id: string;
  started_at: string;
  // When the call connected, after any reading time
  conversation_started_at?: string | null;
  ended_at?: string | null;
  databank_name?: string;
  turn_count: number;
  evaluation?: Evaluation | null;
}

export interface InterviewDetail extends InterviewRow {
  stages: string[];
  turns: Turn[];
  evaluation: Evaluation | null;
  subject_brief?: string | null;
  reading_minutes?: number | null;
  conversation_minutes?: number | null;
}

export const listInterviews = () => call<InterviewRow[]>("GET", "/interviews");
export const getInterview = (id: string) => call<InterviewDetail>("GET", `/interviews/${id}`);
export const evaluateAgain = (id: string) => call<{ evaluating: boolean }>("POST", `/interviews/${id}/evaluate`);
