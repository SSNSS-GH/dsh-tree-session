/**
 * dsh-tree-session — host tree service for tree-shaped DSH sessions.
 *
 * Owns the logical tree metadata (roots and user branches) on top of the
 * normal Session/Agent stack, discovers subagent and child-session nodes from
 * logs, and exposes a small RPC surface used by the client UI:
 *   - readTree / watchTree / listTrees
 *   - createBranch / promptBranch / deleteBranch
 *
 * It never changes the session log format and never gives branches reduced
 * permissions: every branch is an ordinary Session created through the
 * official sessionController.fork() path.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Service } from "@deepseek-ai/cordis";
import { TypertRemoteService, RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { defineTool } from "@deepseek-ai/dsh-tools";

const REMOTE_METHODS_KEY = "@deepseek-ai/dsh-typert-protocol/remote-methods";
const WATCH_TIMEOUT_MS = 10_000;
const MAX_TEXT = 4000;

const nonNegative = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const treeRecordSchema = z.object({
  treeId: z.string().min(1),
  rootSessionId: z.string().min(1),
  createdAt: nonNegative,
  updatedAt: nonNegative,
}).strict();
const nodeRecordSchema = z.object({
  nodeId: z.string().min(1),
  treeId: z.string().min(1),
  kind: z.enum(["root", "branch"]),
  sessionId: z.string().min(1),
  parentNodeId: z.string().min(1).nullable(),
  parentSessionId: z.string().min(1).nullable(),
  anchorTurn: nonNegative.optional(),
  anchorSeq: nonNegative.optional(),
  ordinal: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  label: z.string().optional(),
  createdAt: nonNegative,
  updatedAt: nonNegative,
  deletedAt: nonNegative.optional(),
}).strict();

const treeSessionDomainSpec = defineDomain({
  name: "tree_session",
  version: 0,
  tables: {
    trees: domainTable(treeRecordSchema),
    nodes: domainTable(nodeRecordSchema),
  },
});

function contentText(content) {
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const part of content) {
    if (part === null || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") out += part.text;
  }
  return out;
}

function truncateText(text, max = 160) {
  const normalized = String(text ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return normalized.slice(0, Math.max(0, max - 1)) + "…";
}

function responseTextOfMessageEvent(event) {
  if (event?.type !== "assistant/message") return "";
  const content = event.data?.message?.content;
  return contentText(content);
}

/** Extract the title from the last session/title event in a full event list. */
function titleOfEvents(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === "session/title" && typeof event.data?.title === "string" && event.data.title.trim() !== "") return event.data.title.trim();
  }
  return undefined;
}

/**
 * Condense one session's own suffix events into Q&A turn cards.
 * Turns are keyed by the durable `turn` number in turn/start and turn/end.
 */
function extractOwnTurns(ownEvents) {
  const turns = [];
  let current = undefined;
  const ensure = (turn, startEvent) => {
    if (current?.turn === turn) return current;
    const existing = turns.find((candidate) => candidate.turn === turn);
    if (existing !== undefined) {
      current = existing;
      return current;
    }
    current = {
      turn,
      turnStartSeq: startEvent?.seq ?? 0,
      turnEndSeq: undefined,
      startTime: startEvent?.time ?? 0,
      endTime: undefined,
      userTexts: [],
      assistantTexts: [],
      status: "incomplete",
      errorText: undefined,
    };
    turns.push(current);
    return current;
  };
  for (const event of ownEvents) {
    if (event.type === "turn/start") {
      ensure(event.data.turn, event);
      continue;
    }
    if (event.type === "turn/end") {
      if (event.data?.reason?.kind === "forked" && current?.turn !== event.data?.turn) continue;
      const turn = ensure(event.data.turn, undefined);
      turn.turnEndSeq = event.seq;
      turn.endTime = event.time;
      const kind = event.data?.reason?.kind;
      turn.status = kind === "completed" ? "complete" : kind === "aborted" ? "aborted" : "error";
      if (turn.status === "error" && turn.errorText === undefined) {
        const reasonError = event.data?.reason?.error;
        turn.errorText = typeof reasonError?.message === "string" ? reasonError.message : typeof event.data?.reason?.message === "string" ? event.data.reason.message : "turn error";
      }
      current = undefined;
      continue;
    }
    if (current === undefined) continue;
    if (event.type === "user/message") {
      const sourceKind = event.data?.source?.kind;
      const text = contentText(event.data?.content ?? event.data?.message?.content);
      if (text.trim() !== "" && (sourceKind === undefined || sourceKind === "user")) current.userTexts.push(text);
    } else if (event.type === "assistant/message") {
      const text = responseTextOfMessageEvent(event);
      if (text.trim() !== "") current.assistantTexts.push(text);
    } else if (event.type === "turn/error") {
      current.status = "error";
      current.errorText = typeof event.data?.message === "string" ? event.data.message : typeof event.data?.error === "string" ? event.data.error : "turn error";
    }
  }
  return turns.map((turn) => {
    const userText = truncateText(turn.userTexts.filter((t) => t.trim() !== "").at(-1) ?? "", MAX_TEXT);
    const assistantText = truncateText(turn.assistantTexts.filter((t) => t.trim() !== "").at(-1) ?? "", MAX_TEXT);
    return {
      turn: turn.turn,
      turnStartSeq: turn.turnStartSeq,
      turnEndSeq: turn.turnEndSeq,
      startTime: turn.startTime,
      endTime: turn.endTime,
      userText,
      assistantText,
      status: turn.status,
      errorText: turn.errorText,
    };
  }).sort((left, right) => left.turn - right.turn);
}

function lastTurnEndAtOrAfter(events, atSeq) {
  for (const event of events) {
    if (event.type === "turn/end" && event.seq >= atSeq) return event;
  }
  return undefined;
}

function turnNumberAtSeq(events, seq) {
  let turn;
  for (const event of events) {
    if (event.seq > seq) break;
    if (event.type === "turn/start") turn = event.data?.turn;
  }
  return turn;
}

function anchorForDeltaChild(parentEvents, cut) {
  const prefix = parentEvents.slice(0, cut);
  for (let i = prefix.length - 1; i >= 0; i--) {
    const event = prefix[i];
    if (event.type === "turn/end") {
      const turn = event.data?.turn;
      if (Number.isSafeInteger(turn)) return { turn, seq: event.seq };
    }
  }
  return null;
}

function anchorForCatalogEvent(parentEvents, catalogSeq) {
  let turn;
  let turnStartSeq;
  for (const event of parentEvents) {
    if (event.seq > catalogSeq) break;
    if (event.type === "turn/start") {
      turn = event.data?.turn;
      turnStartSeq = event.seq;
    }
  }
  if (!Number.isSafeInteger(turn)) return null;
  return { turn, seq: turnStartSeq ?? catalogSeq };
}

function isNotFoundError(error) {
  if (error === null || typeof error !== "object") return false;
  const code = error.code;
  return code === "SESSION_QUERY_SESSION_NOT_FOUND" || code === "session/not-found" || error.name === "SessionPersistenceNotFoundError";
}

function remoteError(code, message, details = {}) {
  return new RemoteError(code, message, details);
}

function questionAbortError(message, code = "ASK_ABORTED") {
  const error = new Error(message);
  error.name = "UserQuestionError";
  error.code = code;
  return error;
}

function questionValidationError(message) {
  return questionAbortError(message, "BAD_REQUEST");
}

/** Validate and normalize the model-facing branch_question parameter batch. */
function normalizeQuestionBatch(rawQuestions) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw questionValidationError("branch_question requires at least one question");
  }
  return rawQuestions.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw questionValidationError(`branch_question question ${index} must be an object`);
    }
    const id = typeof item.id === "string" ? item.id : "";
    const question = typeof item.question === "string" ? item.question : "";
    if (id.trim() === "") throw questionValidationError(`branch_question question ${index} requires a non-empty id`);
    if (question.trim() === "") throw questionValidationError(`branch_question question ${index} requires a non-empty question`);
    let options;
    if (Array.isArray(item.options)) {
      options = item.options.map((option, optionIndex) => {
        if (option === null || typeof option !== "object" || Array.isArray(option)) {
          throw questionValidationError(`branch_question question ${index} option ${optionIndex} must be an object`);
        }
        const label = typeof option.label === "string" ? option.label : "";
        if (label.trim() === "") throw questionValidationError(`branch_question question ${index} option ${optionIndex} requires a non-empty label`);
        return {
          label,
          ...(typeof option.description === "string" ? { description: option.description } : {}),
        };
      });
    }
    return {
      id,
      question,
      ...(typeof item.header === "string" && item.header.length > 0 ? { header: item.header } : {}),
      ...(options !== undefined && options.length > 0 ? { options } : {}),
      ...(item.multi_select === true ? { multiSelect: true } : {}),
    };
  });
}

/** Normalize one submitted answer batch against the pending question definitions. */
function normalizeAnswerBatch(entry, rawAnswers) {
  return Array.isArray(rawAnswers) ? rawAnswers.map((answer) => {
    const id = typeof answer?.id === "string" ? answer.id : String(answer?.id ?? "");
    const question = entry.questions.find((candidate) => candidate.id === id);
    const selected = Array.isArray(answer?.selected) ? answer.selected.filter((value) => typeof value === "string") : [];
    const custom = typeof answer?.custom === "string" && answer.custom.length > 0 ? answer.custom : undefined;
    return {
      id,
      selected: custom !== undefined && question?.multiSelect !== true ? [] : selected,
      ...(custom === undefined ? {} : { custom }),
    };
  }) : [];
}

/** Host tree service exposed as the `treeSession` Remote namespace. */
class TreeSessionService extends TypertRemoteService {
  static inject = ["storageDomain", "sessionController", "sessionPersistence", "agents", "sessions", "tools"];

  domain;
  trees;
  nodes;
  revision = Date.now() * 1000;
  waiters = new Set();
  notifyTimer;
  disposed = false;
  pendingQuestions = new Map();
  snapshotCache = new Map();

  constructor(ctx) {
    super(ctx, "treeSession");
  }

  async [Service.init]() {
    this.domain = await this.ctx.storageDomain.open(treeSessionDomainSpec);
    this.trees = this.domain.table("trees");
    this.nodes = this.domain.table("nodes");
    this.registerBranchQuestionTool();
    this.ctx.effect(() => async () => {
      this.disposed = true;
      if (this.notifyTimer !== undefined) clearTimeout(this.notifyTimer);
      for (const waiter of [...this.waiters]) waiter.release();
      this.waiters.clear();
      for (const entry of this.pendingQuestions.values()) {
        try { entry.reject(questionAbortError("dsh-tree-session was disposed before branch_question was answered")); } catch {}
      }
      this.pendingQuestions.clear();
      await this.domain?.close();
    }, "tree-session: domain close");
    const schedule = () => this.scheduleBump();
    this.ctx.on("session/event", (session, event) => {
      if (event.type === "turn/start" || event.type === "turn/end" || event.type === "subagent/catalog" || event.type === "session/title" || event.type === "turn/error") schedule();
    }, { global: true });
    this.ctx.on("agent/status", schedule, { global: true });
    this.ctx.on("api-session/added", schedule, { global: true });
    this.ctx.on("api-session/removed", schedule, { global: true });
  }

  assertReady() {
    if (this.trees === undefined || this.nodes === undefined) throw remoteError("tree/not-ready", "tree session metadata is not initialized", {});
  }

  scheduleBump() {
    if (this.disposed || this.notifyTimer !== undefined) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      this.bumpRevision();
    }, 120);
  }

  bumpRevision() {
    this.revision = Math.max(this.revision + 1, Date.now() * 1000);
    this.snapshotCache.clear();
    for (const waiter of [...this.waiters]) waiter.release();
  }

  waitForRevision(afterRevision) {
    if (this.revision > afterRevision) return Promise.resolve();
    return new Promise((resolve) => {
      let timer;
      const waiter = {
        release: () => {
          if (timer !== undefined) clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve();
        },
      };
      timer = setTimeout(() => waiter.release(), WATCH_TIMEOUT_MS);
      this.waiters.add(waiter);
    });
  }

  questionView(entry) {
    return {
      questionId: entry.questionId,
      treeId: entry.treeId,
      rootSessionId: entry.rootSessionId,
      sessionId: entry.sessionId,
      questions: entry.questions,
      status: "pending",
      createdAt: entry.createdAt,
    };
  }

  questionsForTree(treeId) {
    const out = [];
    for (const entry of this.pendingQuestions.values()) {
      if (entry.treeId === treeId) out.push(this.questionView(entry));
    }
    out.sort((left, right) => left.createdAt - right.createdAt);
    return out;
  }

  enqueueQuestion(record) {
    const questionId = `bq-${randomUUID()}`;
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    const entry = {
      ...record,
      questionId,
      status: "pending",
      createdAt: Date.now(),
      resolve,
      reject,
    };
    this.pendingQuestions.set(questionId, entry);
    return { questionId, promise, entry };
  }

  rejectQuestion(questionId, reason) {
    const entry = this.pendingQuestions.get(questionId);
    if (entry === undefined) return false;
    this.pendingQuestions.delete(questionId);
    entry.status = "cancelled";
    try { entry.reject(reason); } catch {}
    this.bumpRevision();
    return true;
  }

  async listQuestions(request) {
    this.assertReady();
    const sessionId = typeof request?.sessionId === "string" && request.sessionId.length > 0 ? request.sessionId : undefined;
    if (this.pendingQuestions.size === 0) return { questions: [] };
    let treeId;
    if (sessionId !== undefined) {
      const found = await this.findTreeForSession(sessionId).catch(() => undefined);
      treeId = found?.tree?.treeId;
      if (treeId === undefined) return { questions: [] };
    }
    const questions = [];
    for (const entry of this.pendingQuestions.values()) {
      if (treeId !== undefined && entry.treeId !== treeId) continue;
      questions.push(this.questionView(entry));
    }
    questions.sort((left, right) => left.createdAt - right.createdAt);
    return { questions };
  }

  async answerQuestion(request) {
    this.assertReady();
    const questionId = typeof request?.questionId === "string" && request.questionId.length > 0 ? request.questionId : undefined;
    if (questionId === undefined) throw remoteError("tree/bad-request", "answerQuestion requires questionId", {});
    const entry = this.pendingQuestions.get(questionId);
    if (entry === undefined) throw remoteError("tree/question-not-found", "pending branch question was not found", { questionId });
    const answers = normalizeAnswerBatch(entry, request?.answers);
    this.pendingQuestions.delete(questionId);
    entry.status = "answered";
    entry.resolve(answers);
    this.bumpRevision();
    return { questionId, answered: true, remaining: this.pendingQuestions.size };
  }

  async cancelQuestion(request) {
    this.assertReady();
    const questionId = typeof request?.questionId === "string" && request.questionId.length > 0 ? request.questionId : undefined;
    if (questionId === undefined) throw remoteError("tree/bad-request", "cancelQuestion requires questionId", {});
    const entry = this.pendingQuestions.get(questionId);
    if (entry === undefined) throw remoteError("tree/question-not-found", "pending branch question was not found", { questionId });
    this.pendingQuestions.delete(questionId);
    entry.status = "cancelled";
    entry.reject(questionAbortError("the user cancelled branch_question", "ASK_CANCELLED"));
    this.bumpRevision();
    return { questionId, cancelled: true, remaining: this.pendingQuestions.size };
  }

  normalizeQuestionBatch(rawQuestions) {
    return normalizeQuestionBatch(rawQuestions);
  }

  registerBranchQuestionTool() {
    const service = this;
    const tools = this.ctx.tools ?? this.ctx.get("tools");
    if (tools === undefined || typeof tools.register !== "function") {
      console.warn("[dsh-tree-session] tools service unavailable; branch_question was not registered");
      return;
    }
    const definition = defineTool({
      name: "branch_question",
      description: "Ask the user a concise question when you need confirmation, a choice, or missing information before proceeding. Send one or more questions, each with a stable id that will be echoed in the answer.",
      parameters: { questions: {
        type: "array",
        required: true,
        description: "Questions to ask the user before continuing.",
        items: {
          type: "object",
          additionalProperties: true,
          properties: {
            id: {
              type: "string",
              required: true,
              description: "Stable id for this question; echoed in the answer.",
            },
            question: {
              type: "string",
              required: true,
              description: "The specific question to ask the user.",
            },
            header: {
              type: "string",
              description: "Optional short heading for the question, such as \"Confirm\" or \"Choose Mode\".",
            },
            options: {
              type: "array",
              description: "Optional choices to show the user. If you recommend one, put it first and append \"(Recommended)\" to that label.",
              items: {
                type: "object",
                additionalProperties: true,
                properties: {
                  label: {
                    type: "string",
                    required: true,
                    description: "Short user-facing option label.",
                  },
                  description: {
                    type: "string",
                    description: "One sentence explaining the tradeoff or impact.",
                  },
                },
              },
            },
            multi_select: {
              type: "boolean",
              description: "Whether the user may select more than one option. Defaults to false.",
            },
          },
        },
      } },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: { answers: {
            type: "array",
            required: true,
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string", required: true },
                selected: { type: "array", required: true, items: { type: "string" } },
                custom: { type: "string" },
              },
            },
          } },
        },
        render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        const agent = exec?.agent;
        const sessionId = agent?.session?.id !== undefined
          ? String(agent.session.id)
          : exec?.sessionId !== undefined
            ? String(exec.sessionId)
            : "";
        if (sessionId === "") throw new Error("branch_question requires a calling session");
        const questions = service.normalizeQuestionBatch(args?.questions);
        const found = await service.findTreeForSession(sessionId).catch(() => undefined);
        const treeId = found?.tree?.treeId ?? sessionId;
        const rootSessionId = found?.tree?.rootSessionId ?? sessionId;
        const { questionId, promise } = service.enqueueQuestion({ treeId, rootSessionId, sessionId, questions });
        service.bumpRevision();
        const signal = exec?.signal;
        const onAbort = () => {
          service.rejectQuestion(questionId, questionAbortError("branch_question was aborted before the user answered", "ASK_ABORTED"));
        };
        if (signal?.aborted === true) onAbort();
        else if (signal !== undefined && typeof signal.addEventListener === "function") signal.addEventListener("abort", onAbort, { once: true });
        try {
          const answers = await promise;
          return { answers: answers.map((answer) => ({
            id: answer.id,
            selected: [...answer.selected],
            ...(answer.custom !== undefined ? { custom: answer.custom } : {}),
          })) };
        } finally {
          if (signal !== undefined && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", onAbort);
        }
      },
    });
    this.branchQuestionDefinition = definition;
    tools.register(definition);
    if (typeof this.ctx.on === "function") {
      this.ctx.on("agent/created", ({ agent }) => { this.installAgentQuestionTool(agent); });
    }
  }

  /**
   * Register branch_question in each agent own tool layer as well as globally.
   * A child agent toolFilter only filters inherited global tools, so the
   * per-agent registration keeps human interaction available even when a
   * subagent allowlist omits branch_question.
   */
  installAgentQuestionTool(agent) {
    const definition = this.branchQuestionDefinition;
    const agentCtx = agent?.ctx;
    if (definition === undefined || agentCtx === undefined || typeof agentCtx.inject !== "function") return;
    try {
      agentCtx.inject(["tools"], (runtimeCtx) => {
        try {
          runtimeCtx.tools.register(definition);
        } catch (error) {
          console.warn("[dsh-tree-session] agent-scoped branch_question registration failed:", error);
        }
      });
    } catch (error) {
      console.warn("[dsh-tree-session] agent-scoped branch_question injection failed:", error);
    }
  }

  get persistence() {
    return this.ctx.sessionPersistence;
  }

  treeRecord(treeId) {
    return this.trees.get(treeId);
  }

  storedNodeBySession(sessionId, includeDeleted = false) {
    for (const [, node] of this.nodes.entries()) {
      if (node.sessionId === sessionId && (includeDeleted || node.deletedAt === undefined)) return node;
    }
    return undefined;
  }

  storedNodes(treeId, includeDeleted = false) {
    const out = [];
    for (const [, node] of this.nodes.entries()) {
      if (node.treeId === treeId && (includeDeleted || node.deletedAt === undefined)) out.push(node);
    }
    return out;
  }

  async inspectSession(sessionId) {
    try {
      const inspection = await this.ctx.sessionController.inspect(sessionId);
      if (inspection === undefined || inspection === null) return undefined;
      return inspection;
    } catch (error) {
      if (isNotFoundError(error)) return undefined;
      throw error;
    }
  }

  async ensureRootTree(sessionId, inspection) {
    const existing = this.storedNodeBySession(sessionId);
    if (existing !== undefined) {
      const tree = this.treeRecord(existing.treeId);
      if (tree !== undefined) return { tree, node: existing };
    }
    const now = Date.now();
    const record = {
      treeId: sessionId,
      rootSessionId: sessionId,
      createdAt: inspection?.meta?.createdAt ?? now,
      updatedAt: now,
    };
    const node = {
      nodeId: sessionId,
      treeId: sessionId,
      kind: "root",
      sessionId,
      parentNodeId: null,
      parentSessionId: null,
      createdAt: inspection?.meta?.createdAt ?? now,
      updatedAt: now,
    };
    await this.trees.put(record.treeId, record);
    await this.nodes.put(node.nodeId, node);
    this.bumpRevision();
    return { tree: record, node };
  }

  /**
   * Find the tree that owns a session. A stored root/branch wins. A subagent
   * or an unregistered delta branch resolves through its parentSession chain;
   * an ordinary session without a tree becomes a new root tree.
   */
  async findTreeForSession(sessionId, visited = new Set()) {
    if (visited.has(sessionId)) return undefined;
    visited.add(sessionId);
    const stored = this.storedNodeBySession(sessionId);
    if (stored !== undefined) {
      const tree = this.treeRecord(stored.treeId);
      if (tree !== undefined) return { tree, node: stored, inspection: undefined };
    }
    const inspection = await this.inspectSession(sessionId);
    if (inspection === undefined) return undefined;
    const header = inspection.meta;
    if (typeof header.parentSession === "string" && header.parentSession.length > 0) {
      const parentStored = this.storedNodeBySession(header.parentSession);
      if (parentStored !== undefined) {
        const tree = this.treeRecord(parentStored.treeId);
        if (tree !== undefined) return { tree, node: undefined, inspection };
      }
      return this.findTreeForSession(header.parentSession, visited);
    }
    const now = Date.now();
    return {
      tree: {
        treeId: sessionId,
        rootSessionId: sessionId,
        createdAt: inspection.meta?.createdAt ?? now,
        updatedAt: now,
      },
      node: {
        nodeId: sessionId,
        treeId: sessionId,
        kind: "root",
        sessionId,
        parentNodeId: null,
        parentSessionId: null,
        createdAt: inspection.meta?.createdAt ?? now,
        updatedAt: now,
      },
      inspection,
      ephemeral: true,
    };
  }

  /** Build the full card graph + fork groups for one tree, focused on a session. */
  async buildTreeSnapshot(tree, focusSessionId, rootNodeRecord) {
    const stored = this.storedNodes(tree.treeId, false);
    const nodesBySession = new Map();
    if (rootNodeRecord !== undefined && !stored.some((record) => record.sessionId === rootNodeRecord.sessionId)) {
      nodesBySession.set(rootNodeRecord.sessionId, {
        nodeId: rootNodeRecord.nodeId,
        treeId: rootNodeRecord.treeId,
        kind: "root",
        sessionId: rootNodeRecord.sessionId,
        parentNodeId: null,
        parentSessionId: null,
        anchor: null,
        ordinal: undefined,
        labelOverride: undefined,
        mode: undefined,
        origin: "root",
        createdAt: rootNodeRecord.createdAt,
        updatedAt: rootNodeRecord.updatedAt,
      });
    }
    for (const record of stored) {
      nodesBySession.set(record.sessionId, {
        nodeId: record.nodeId,
        treeId: record.treeId,
        kind: record.kind,
        sessionId: record.sessionId,
        parentNodeId: record.parentNodeId,
        parentSessionId: record.parentSessionId,
        anchor: record.anchorTurn === undefined ? null : { turn: record.anchorTurn, seq: record.anchorSeq ?? 0 },
        ordinal: record.ordinal,
        labelOverride: record.label,
        mode: undefined,
        origin: record.kind === "root" ? "root" : undefined,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    }
    const inspections = new Map();
    const getInspection = async (sessionId) => {
      if (inspections.has(sessionId)) return inspections.get(sessionId);
      const inspection = await this.inspectSession(sessionId);
      inspections.set(sessionId, inspection);
      return inspection;
    };

    // 1. Adopt unregistered delta branches first. A branch created through a
    //    direct sessionController.fork is still in the delta store and must be
    //    in nodesBySession before its own catalog events are scanned.
    const adoptDeltaChildren = async () => {
      //    and other delta child sessions whose parent already belongs to the tree.
      let changed = true;
      while (changed) {
        changed = false;
        const deltaIds = typeof this.persistence.listTreeDeltaIds === "function" ? await this.persistence.listTreeDeltaIds() : [];
        for (const id of deltaIds) {
          if (nodesBySession.has(id)) continue;
          const snapshot = await this.persistence.stat(id);
          if (snapshot === undefined) continue;
          const header = snapshot.header;
          if (header.isSeeded !== true || typeof header.parentSession !== "string") continue;
          const parentNode = nodesBySession.get(header.parentSession);
          if (parentNode === undefined) continue;
          const childInspection = await getInspection(id);
          const parentInspection = await getInspection(parentNode.sessionId);
          const cut = childInspection?.inheritedEventCount ?? 0;
          const anchor = parentInspection === undefined ? null : anchorForDeltaChild(parentInspection.events, cut);
          const node = {
            nodeId: id,
            treeId: tree.treeId,
            kind: header.origin === "subagent" ? "subagent" : "branch",
            sessionId: id,
            parentNodeId: parentNode.nodeId,
            parentSessionId: parentNode.sessionId,
            anchor,
            ordinal: undefined,
            labelOverride: undefined,
            mode: undefined,
            origin: header.origin,
            createdAt: header.createdAt,
            updatedAt: header.createdAt,
          };
          nodesBySession.set(id, node);
          changed = true;
        }
      }
    };
    await adoptDeltaChildren();

    // 2. Discover subagent nodes recursively from parent-owned catalog events.
    const catalogQueue = [...nodesBySession.values()];
    const catalogSeen = new Set();
    while (catalogQueue.length > 0) {
      const parent = catalogQueue.shift();
      if (catalogSeen.has(parent.nodeId)) continue;
      catalogSeen.add(parent.nodeId);
      const inspection = await getInspection(parent.sessionId);
      if (inspection === undefined) continue;
      const ownEvents = inspection.events.slice(inspection.inheritedEventCount);
      for (const event of ownEvents) {
        if (event.type !== "subagent/catalog") continue;
        const childId = event.data?.childId;
        if (typeof childId !== "string" || childId.length === 0 || nodesBySession.has(childId)) continue;
        const anchor = anchorForCatalogEvent(inspection.events, event.seq);
        const childInspection = await getInspection(childId);
        const node = {
          nodeId: childId,
          treeId: tree.treeId,
          kind: "subagent",
          sessionId: childId,
          parentNodeId: parent.nodeId,
          parentSessionId: parent.sessionId,
          anchor,
          ordinal: undefined,
          labelOverride: typeof event.data?.label === "string" ? event.data.label : undefined,
          mode: typeof event.data?.mode === "string" ? event.data.mode : undefined,
          origin: "subagent",
          createdAt: childInspection?.meta?.createdAt ?? event.time ?? Date.now(),
          updatedAt: event.time ?? Date.now(),
        };
        nodesBySession.set(childId, node);
        catalogQueue.push(node);
      }
    }

    // 2b. Adopt delta child sessions whose parent was just discovered as a
    //     subagent or child session.
    await adoptDeltaChildren();

    // 3. Derive display fields, turn cards, and status for every node.
    for (const node of nodesBySession.values()) {
      const inspection = await getInspection(node.sessionId);
      node.inspection = inspection;
      const ownEvents = inspection === undefined ? [] : inspection.events.slice(inspection.inheritedEventCount);
      const ownTurns = extractOwnTurns(ownEvents);
      node.ownEvents = ownEvents;
      node.ownTurns = ownTurns;
      node.ownTurnCount = ownTurns.length;
      node.title = inspection === undefined ? undefined : titleOfEvents(inspection.events);
      const agent = this.ctx.agents.get(node.sessionId);
      if (agent?.status === "running") node.status = "running";
      else if (inspection === undefined) node.status = node.kind === "subagent" && node.mode === "external" ? "external" : "missing";
      else if (ownTurns.length === 0) node.status = "empty";
      else {
        const last = ownTurns.at(-1);
        node.status = last.status === "complete" ? "ready" : last.turnEndSeq === undefined ? (agent === undefined ? "incomplete" : "idle") : "failed";
      }
      const firstUser = ownTurns.find((turn) => turn.userText !== "")?.userText;
      node.label = (typeof node.labelOverride === "string" && node.labelOverride.trim() !== "" ? node.labelOverride.trim() : undefined)
        ?? (firstUser === undefined ? undefined : truncateText(firstUser, 42))
        ?? (node.kind === "root" ? (node.title ?? "主会话") : undefined)
        ?? (node.kind === "branch" ? (node.ordinal === undefined ? "分支" : `分支 ${node.ordinal}`) : undefined)
        ?? (node.kind === "subagent" ? (node.mode === undefined ? "子代理" : `${node.mode} 子代理`) : undefined)
        ?? "子会话";
      node.unanchored = node.anchor === null || node.anchor === undefined;
      const lastEventTime = ownEvents.length > 0 ? ownEvents.at(-1).time : node.inspection?.meta?.createdAt ?? 0;
      node.updatedAt = Math.max(node.updatedAt ?? 0, lastEventTime);
      node.empty = (node.kind === "root" || node.kind === "branch") && ownTurns.length === 0;
    }

    const focusNode = [...nodesBySession.values()].find((node) => node.sessionId === focusSessionId) ?? nodesBySession.get(focusSessionId);
    const pathNodeIds = [];
    if (focusNode !== undefined) {
      const seen = new Set();
      let cursor = focusNode;
      while (cursor !== undefined && !seen.has(cursor.nodeId)) {
        seen.add(cursor.nodeId);
        pathNodeIds.unshift(cursor.nodeId);
        cursor = cursor.parentNodeId === null ? undefined : nodesBySession.get(cursor.parentNodeId);
      }
    }
    const pathSet = new Set(pathNodeIds);

    // 4. Build the card graph. One card per Q&A turn; one agent card per
    //    subagent/child-session; one empty-branch card for branches with no turns.
    const cards = [];
    const edges = [];
    const edgeSeen = new Set();
    const addEdge = (sourceCardId, targetCardId, kind) => {
      if (typeof sourceCardId !== "string" || typeof targetCardId !== "string" || sourceCardId === targetCardId) return;
      const edgeId = `${kind}:${sourceCardId}->${targetCardId}`;
      if (edgeSeen.has(edgeId)) return;
      edgeSeen.add(edgeId);
      edges.push({ edgeId, sourceCardId, targetCardId, kind });
    };
    const firstTurnCard = new Map();
    const lastTurnCard = new Map();
    const agentCard = new Map();
    const emptyCard = new Map();
    for (const node of nodesBySession.values()) {
      const turns = node.ownTurns;
      for (let index = 0; index < turns.length; index++) {
        const turn = turns[index];
        const cardId = `${node.nodeId}::t:${turn.turn}`;
        cards.push({
          cardId,
          cardType: "turn",
          nodeId: node.nodeId,
          sessionId: node.sessionId,
          nodeKind: node.kind,
          parentNodeId: node.parentNodeId,
          turn: turn.turn,
          turnStartSeq: turn.turnStartSeq,
          turnEndSeq: turn.turnEndSeq,
          userText: turn.userText,
          assistantText: turn.assistantText,
          status: turn.status,
          ...turn.errorText === undefined ? {} : { errorText: turn.errorText },
          time: turn.startTime,
          onCurrentPath: pathSet.has(node.nodeId),
          branchLabel: node.kind === "branch" ? node.label : undefined,
        });
        if (index === 0) firstTurnCard.set(node.nodeId, cardId);
        if (index === turns.length - 1) lastTurnCard.set(node.nodeId, cardId);
        if (index > 0) addEdge(`${node.nodeId}::t:${turns[index - 1].turn}`, cardId, "sequence");
      }
      if (node.kind === "branch" && turns.length === 0) {
        const cardId = `${node.nodeId}::empty`;
        emptyCard.set(node.nodeId, cardId);
        cards.push({
          cardId,
          cardType: "branch-empty",
          nodeId: node.nodeId,
          sessionId: node.sessionId,
          nodeKind: "branch",
          parentNodeId: node.parentNodeId,
          label: node.label,
          status: node.status,
          anchor: node.anchor,
          unanchored: node.unanchored,
          onCurrentPath: pathSet.has(node.nodeId),
          empty: true,
        });
      }
      if (node.kind === "subagent" || node.kind === "child-session") {
        const cardId = `${node.nodeId}::agent`;
        agentCard.set(node.nodeId, cardId);
        cards.push({
          cardId,
          cardType: "agent",
          nodeId: node.nodeId,
          sessionId: node.sessionId,
          nodeKind: node.kind,
          parentNodeId: node.parentNodeId,
          label: node.label,
          mode: node.mode,
          status: node.status,
          anchor: node.anchor,
          unanchored: node.unanchored,
          onCurrentPath: pathSet.has(node.nodeId),
          createdAt: node.createdAt,
          updatedAt: node.updatedAt,
        });
      }
    }
    const parentAnchorCard = (parentNode, anchor) => {
      if (parentNode === undefined) return undefined;
      if (anchor !== null && anchor !== undefined && Number.isSafeInteger(anchor.turn)) {
        const id = `${parentNode.nodeId}::t:${anchor.turn}`;
        if (cards.some((card) => card.cardId === id)) return id;
      }
      const agent = agentCard.get(parentNode.nodeId);
      const empty = emptyCard.get(parentNode.nodeId);
      const last = lastTurnCard.get(parentNode.nodeId);
      return last ?? agent ?? empty;
    };
    for (const node of nodesBySession.values()) {
      if (node.kind === "root") continue;
      const parentNode = node.parentNodeId === null ? undefined : nodesBySession.get(node.parentNodeId);
      const source = parentAnchorCard(parentNode, node.anchor);
      const first = firstTurnCard.get(node.nodeId);
      if (node.kind === "branch") {
        const target = first ?? emptyCard.get(node.nodeId);
        addEdge(source, target, "branch");
      } else {
        const agent = agentCard.get(node.nodeId);
        addEdge(source, agent, "child-dashed");
        if (agent !== undefined && first !== undefined) addEdge(agent, first, "sequence");
      }
    }

    // 5. Branch chooser groups: sibling user branches sharing (parentNodeId, anchorTurn).
    const groupMap = new Map();
    for (const node of nodesBySession.values()) {
      if (node.kind !== "branch" || node.parentNodeId === null || node.anchor === null) continue;
      const key = `${node.parentNodeId}::${node.anchor.turn}`;
      let group = groupMap.get(key);
      if (group === undefined) {
        const parentNode = nodesBySession.get(node.parentNodeId);
        group = {
          groupId: key,
          parentNodeId: node.parentNodeId,
          parentSessionId: parentNode === undefined ? null : parentNode.sessionId,
          anchorTurn: node.anchor.turn,
          anchorSeq: node.anchor.seq,
          selectedNodeId: null,
          siblings: [],
        };
        groupMap.set(key, group);
      }
      group.siblings.push({
        nodeId: node.nodeId,
        sessionId: node.sessionId,
        label: node.label,
        status: node.status,
        empty: node.empty,
        ordinal: node.ordinal,
        isOnPath: pathSet.has(node.nodeId),
      });
    }
    for (const group of groupMap.values()) {
      const parentNode = nodesBySession.get(group.parentNodeId);
      const hasBranchOnPath = group.siblings.some((sibling) => sibling.isOnPath === true);
      const mainOnPath = pathSet.has(group.parentNodeId) && !hasBranchOnPath;
      group.siblings.push({
        nodeId: group.parentNodeId,
        sessionId: group.parentSessionId ?? parentNode?.sessionId ?? group.parentNodeId,
        label: parentNode?.kind === "root" ? "主路径" : "原路径",
        status: parentNode?.status ?? "ready",
        empty: false,
        ordinal: 0,
        isMain: true,
        isOnPath: mainOnPath,
      });
      group.siblings.sort((left, right) => {
        if (left.isMain === true && right.isMain !== true) return -1;
        if (right.isMain === true && left.isMain !== true) return 1;
        return (left.ordinal ?? 0) - (right.ordinal ?? 0) || String(left.nodeId).localeCompare(String(right.nodeId));
      });
      group.selectedNodeId = group.siblings.find((sibling) => sibling.isOnPath)?.nodeId ?? null;
    }

    const publicNodes = [...nodesBySession.values()].map((node) => ({
      nodeId: node.nodeId,
      treeId: node.treeId,
      kind: node.kind,
      sessionId: node.sessionId,
      parentNodeId: node.parentNodeId,
      parentSessionId: node.parentSessionId,
      anchor: node.anchor,
      unanchored: node.unanchored,
      ordinal: node.ordinal,
      label: node.label,
      title: node.title,
      mode: node.mode,
      origin: node.origin,
      status: node.status,
      empty: node.empty,
      ownTurnCount: node.ownTurnCount,
      ownTurnNumbers: node.ownTurns.map((turn) => turn.turn),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      onCurrentPath: pathSet.has(node.nodeId),
    }));
    publicNodes.sort((left, right) => {
      if (left.kind === "root" && right.kind !== "root") return -1;
      if (right.kind === "root" && left.kind !== "root") return 1;
      return left.createdAt - right.createdAt || left.nodeId.localeCompare(right.nodeId);
    });
    const now = Date.now();
    return {
      tree: {
        treeId: tree.treeId,
        rootSessionId: tree.rootSessionId,
        revision: this.revision,
        updatedAt: Math.max(tree.updatedAt, now),
      },
      nodes: publicNodes,
      cards,
      edges,
      forkGroups: [...groupMap.values()],
      current: {
        sessionId: focusSessionId,
        nodeId: focusNode?.nodeId ?? null,
        pathNodeIds,
      },
    };
  }

  /** Read the complete tree snapshot focused on one session. */
  async readTree(request) {
    this.assertReady();
    const sessionId = typeof request?.sessionId === "string" && request.sessionId.length > 0 ? request.sessionId : undefined;
    if (sessionId === undefined) throw remoteError("tree/bad-request", "readTree requires a sessionId", {});
    const cached = this.snapshotCache.get(sessionId);
    if (cached !== undefined && cached.revision === this.revision) {
      return {
        ...cached.snapshot,
        tree: { ...cached.snapshot.tree, revision: this.revision },
        pendingQuestions: this.questionsForTree(cached.treeId),
      };
    }
    const found = await this.findTreeForSession(sessionId);
    if (found === undefined) throw remoteError("tree/session-not-found", `session "${sessionId}" was not found`, { sessionId });
    const snapshot = await this.buildTreeSnapshot(found.tree, sessionId, found.node);
    snapshot.pendingQuestions = this.questionsForTree(found.tree.treeId);
    this.snapshotCache.set(sessionId, { revision: this.revision, treeId: found.tree.treeId, snapshot });
    return snapshot;
  }

  /** Long-poll for the next tree revision, then return a fresh snapshot. */
  async watchTree(request) {
    this.assertReady();
    const sessionId = typeof request?.sessionId === "string" && request.sessionId.length > 0 ? request.sessionId : undefined;
    if (sessionId === undefined) throw remoteError("tree/bad-request", "watchTree requires a sessionId", {});
    const afterRevision = Number.isSafeInteger(request?.afterRevision) ? request.afterRevision : 0;
    await this.waitForRevision(afterRevision);
    const snapshot = await this.readTree({ sessionId });
    snapshot.tree.revision = this.revision;
    return snapshot;
  }

  /** Lightweight index for the left sidebar: tree roots and hidden branch session ids. */
  async listTrees(request) {
    this.assertReady();
    const records = [];
    const treeIds = new Set();
    for (const [, tree] of this.trees.entries()) records.push(tree);
    const hidden = new Set();
    if (typeof this.persistence.listTreeDeltaIds === "function") {
      for (const id of await this.persistence.listTreeDeltaIds()) hidden.add(id);
    }
    for (const [, node] of this.nodes.entries()) {
      if (node.kind === "branch") hidden.add(node.sessionId);
      if (node.deletedAt !== undefined) continue;
      treeIds.add(node.treeId);
    }
    for (const tree of records) hidden.delete(tree.rootSessionId);
    return {
      trees: records.sort((left, right) => right.updatedAt - left.updatedAt).map((tree) => ({
        treeId: tree.treeId,
        rootSessionId: tree.rootSessionId,
        createdAt: tree.createdAt,
        updatedAt: tree.updatedAt,
        nodeCount: this.storedNodes(tree.treeId, false).length,
      })),
      hiddenSessionIds: [...hidden],
      revision: this.revision,
    };
  }

  async ping(request) {
    return { pong: true, treeCount: this.trees?.size ?? 0, revision: this.revision };
  }

  /** Pick the logical node in the tree whose own turn owns the fork anchor. */
  async parentNodeForFork(treeId, sourceSessionId, anchorTurn, sourceInspection) {
    const candidates = [];
    const seen = new Set();
    const sourceStored = this.storedNodeBySession(sourceSessionId);
    let cursor;
    if (sourceStored === undefined) {
      seen.add(sourceSessionId);
      candidates.push({ nodeId: sourceSessionId, sessionId: sourceSessionId });
    } else {
      seen.add(sourceStored.nodeId);
      candidates.push({ nodeId: sourceStored.nodeId, sessionId: sourceStored.sessionId });
      cursor = sourceStored.parentNodeId === null ? undefined : this.nodes.get(sourceStored.parentNodeId);
    }
    while (cursor !== undefined && !seen.has(cursor.nodeId)) {
      seen.add(cursor.nodeId);
      candidates.push({ nodeId: cursor.nodeId, sessionId: cursor.sessionId });
      cursor = cursor.parentNodeId === null ? undefined : this.nodes.get(cursor.parentNodeId);
    }
    let headerParent = sourceInspection?.meta?.parentSession;
    while (typeof headerParent === "string" && headerParent.length > 0 && !seen.has(headerParent)) {
      seen.add(headerParent);
      const storedParent = this.storedNodeBySession(headerParent);
      candidates.push({ nodeId: storedParent?.nodeId ?? headerParent, sessionId: headerParent });
      if (storedParent?.parentNodeId !== null && storedParent?.parentNodeId !== undefined) {
        const upper = this.nodes.get(storedParent.parentNodeId);
        if (upper !== undefined && !seen.has(upper.nodeId)) {
          seen.add(upper.nodeId);
          candidates.push({ nodeId: upper.nodeId, sessionId: upper.sessionId });
        }
      }
      const inspection = await this.inspectSession(headerParent);
      headerParent = inspection?.meta?.parentSession;
    }
    for (const candidate of candidates) {
      const inspection = candidate.sessionId === sourceSessionId ? sourceInspection : await this.inspectSession(candidate.sessionId);
      if (inspection === undefined) continue;
      const ownsTurn = inspection.events.slice(inspection.inheritedEventCount).some((event) => event.type === "turn/start" && event.data?.turn === anchorTurn);
      if (ownsTurn) return candidate.nodeId;
    }
    const tree = this.treeRecord(treeId);
    return tree?.rootSessionId ?? sourceSessionId;
  }

  /** Create an empty branch (or fork + optional prompt) from a completed turn. */
  async createBranch(request) {
    this.assertReady();
    const sourceSessionId = typeof request?.sourceSessionId === "string" && request.sourceSessionId.length > 0 ? request.sourceSessionId : undefined;
    if (sourceSessionId === undefined) throw remoteError("tree/bad-request", "createBranch requires sourceSessionId", {});
    const sourceInspection = await this.inspectSession(sourceSessionId);
    if (sourceInspection === undefined) throw remoteError("tree/session-not-found", `source session "${sourceSessionId}" was not found`, { sessionId: sourceSessionId });
    const found = await this.findTreeForSession(sourceSessionId);
    if (found === undefined) throw remoteError("tree/session-not-found", `session "${sourceSessionId}" was not found`, { sessionId: sourceSessionId });
    let tree = this.treeRecord(found.tree.treeId);
    if (tree === undefined) {
      const ensured = await this.ensureRootTree(found.tree.rootSessionId, sourceInspection);
      tree = ensured.tree;
    }
    const events = sourceInspection.events;
    let atSeq = Number.isSafeInteger(request.atSeq) && request.atSeq >= 0 && request.atSeq < events.length ? request.atSeq : undefined;
    if (atSeq === undefined) {
      const lastEnd = [...events].reverse().find((event) => event.type === "turn/end");
      if (lastEnd === undefined) throw remoteError("tree/no-completed-turn", `session "${sourceSessionId}" has no completed turn to branch from`, { sessionId: sourceSessionId });
      atSeq = lastEnd.seq;
    }
    const boundary = lastTurnEndAtOrAfter(events, atSeq);
    if (boundary === undefined) throw remoteError("tree/no-completed-turn", `session "${sourceSessionId}" has not completed the turn containing event ${atSeq}`, { sessionId: sourceSessionId, atSeq });
    const anchorTurn = boundary.data?.turn;
    if (!Number.isSafeInteger(anchorTurn)) throw remoteError("tree/no-completed-turn", "completed turn carries no turn number", { sessionId: sourceSessionId });
    let parentNodeId = typeof request.parentNodeId === "string" && request.parentNodeId.length > 0 ? request.parentNodeId : undefined;
    if (parentNodeId === undefined) parentNodeId = await this.parentNodeForFork(tree.treeId, sourceSessionId, anchorTurn, sourceInspection);
    let forked;
    try {
      forked = await this.ctx.sessionController.fork({ sessionId: sourceSessionId, atSeq: boundary.seq });
    } catch (error) {
      throw remoteError("tree/fork-failed", `failed to fork session "${sourceSessionId}": ${error instanceof Error ? error.message : String(error)}`, { sessionId: sourceSessionId });
    }
    const childId = forked.sessionId;
    const inheritedModel = [...events].reverse().find((event) => event.type === "model/selection" && typeof event.data?.provider === "string" && typeof event.data?.model === "string");
    if (inheritedModel !== undefined) {
      try {
        await this.ctx.sessionController.selectModel({
          sessionId: childId,
          provider: inheritedModel.data.provider,
          model: inheritedModel.data.model,
          ...inheritedModel.data.reasoningEffort === undefined ? {} : { reasoningEffort: inheritedModel.data.reasoningEffort },
        });
      } catch {}
    }
    const siblings = this.storedNodes(tree.treeId).filter((node) => node.kind === "branch" && node.parentNodeId === parentNodeId && node.anchorTurn === anchorTurn);
    const ordinal = siblings.length + 1;
    const now = Date.now();
    const label = typeof request.label === "string" && request.label.trim() !== "" ? request.label.trim().slice(0, 80) : undefined;
    const record = {
      nodeId: childId,
      treeId: tree.treeId,
      kind: "branch",
      sessionId: childId,
      parentNodeId,
      parentSessionId: sourceSessionId,
      anchorTurn,
      anchorSeq: boundary.seq,
      ordinal,
      ...label === undefined ? {} : { label },
      createdAt: now,
      updatedAt: now,
    };
    await this.nodes.put(childId, record);
    await this.trees.put(tree.treeId, { ...tree, updatedAt: now });
    this.bumpRevision();
    const question = typeof request.question === "string" ? request.question.trim() : "";
    let promptAccepted = false;
    let promptError;
    if (question !== "") {
      try {
        await this.ctx.sessionController.prompt({
          sessionId: childId,
          requestId: randomUUID(),
          mode: "queue",
          content: [{ type: "text", text: question }],
        }, new AbortController().signal);
        promptAccepted = true;
      } catch (error) {
        promptError = error instanceof Error ? error.message : String(error);
      }
    }
    return {
      treeId: tree.treeId,
      nodeId: childId,
      sessionId: childId,
      parentNodeId,
      anchorTurn,
      anchorSeq: atSeq,
      ordinal,
      empty: question === "",
      promptAccepted,
      ...promptError === undefined ? {} : { promptError },
    };
  }

  /** Send one prompt to a branch or continuable subagent. */
  async promptBranch(request) {
    this.assertReady();
    const sessionId = typeof request?.sessionId === "string" && request.sessionId.length > 0 ? request.sessionId : undefined;
    const question = typeof request?.question === "string" ? request.question.trim() : "";
    if (sessionId === undefined) throw remoteError("tree/bad-request", "promptBranch requires sessionId", {});
    if (question === "") throw remoteError("tree/bad-request", "promptBranch requires a non-empty question", { sessionId });
    const inspection = await this.inspectSession(sessionId);
    if (inspection === undefined) throw remoteError("tree/session-not-found", `session "${sessionId}" was not found`, { sessionId });
    const header = inspection.meta;
    if (header.origin === "subagent") {
      const parentSessionId = header.parentSession;
      if (typeof parentSessionId !== "string") throw remoteError("tree/subagent-unauthorized", "subagent has no durable parent", { sessionId });
      const parentInspection = await this.inspectSession(parentSessionId);
      const catalogEntry = parentInspection?.events.find((event) => event.type === "subagent/catalog" && event.data?.childId === sessionId);
      const mode = catalogEntry?.data?.mode ?? "one-shot";
      if (mode !== "continuable") throw remoteError("tree/subagent-readonly", "one-shot subagents are read-only and cannot be continued", { sessionId, mode });
      if (this.ctx.agents.get(parentSessionId) === undefined) {
        const resolved = await this.ctx.sessionController.resolveAgent(parentSessionId);
        if ("error" in resolved) throw remoteError("tree/parent-unavailable", `parent session "${parentSessionId}" is not live`, { parentSessionId });
      }
      const subagents = this.ctx.get("subagents");
      if (subagents === undefined || typeof subagents.prompt !== "function") throw remoteError("tree/subagent-unavailable", "subagent continuation is unavailable", { sessionId });
      try {
        const result = await subagents.prompt({
          parentSessionId,
          childSessionId: sessionId,
          mode: "continuable",
          delivery: request.mode === "steer" ? "steer" : "queue",
          requestId: randomUUID(),
          content: [{ type: "text", text: question }],
        }, new AbortController().signal);
        this.bumpRevision();
        return { accepted: true, messageId: result?.messageId ?? null };
      } catch (error) {
        throw remoteError("tree/subagent-prompt-failed", error instanceof Error ? error.message : String(error), { sessionId });
      }
    }
    try {
      const result = await this.ctx.sessionController.prompt({
        sessionId,
        requestId: randomUUID(),
        mode: request.mode === "steer" ? "steer" : "queue",
        content: [{ type: "text", text: question }],
      }, new AbortController().signal);
      this.bumpRevision();
      return { accepted: result?.accepted === true };
    } catch (error) {
      throw remoteError("tree/prompt-failed", error instanceof Error ? error.message : String(error), { sessionId });
    }
  }

  /** Cascade-delete a branch subtree: cancel agents, remove delta logs, tombstone nodes. */
  async deleteBranch(request) {
    this.assertReady();
    const nodeId = typeof request?.nodeId === "string" && request.nodeId.length > 0 ? request.nodeId : undefined;
    const sessionId = typeof request?.sessionId === "string" && request.sessionId.length > 0 ? request.sessionId : undefined;
    const target = nodeId !== undefined ? this.nodes.get(nodeId) : sessionId !== undefined ? this.storedNodeBySession(sessionId) : undefined;
    if (target === undefined || target.deletedAt !== undefined) throw remoteError("tree/node-not-found", "branch node was not found", { nodeId, sessionId });
    if (target.kind === "root") throw remoteError("tree/root-not-deletable", "the tree root cannot be deleted", { nodeId: target.nodeId });
    const tree = this.treeRecord(target.treeId);
    if (tree === undefined) throw remoteError("tree/not-found", `tree "${target.treeId}" was not found`, { treeId: target.treeId });
    const treeNodes = this.storedNodes(target.treeId, false);
    const deletedNodeIds = new Set([target.nodeId]);
    const deletedSessionIds = new Set([target.sessionId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of treeNodes) {
        if (deletedNodeIds.has(node.nodeId)) continue;
        const byNode = node.parentNodeId !== null && deletedNodeIds.has(node.parentNodeId);
        const bySession = typeof node.parentSessionId === "string" && deletedSessionIds.has(node.parentSessionId);
        if (byNode || bySession) {
          deletedNodeIds.add(node.nodeId);
          deletedSessionIds.add(node.sessionId);
          grew = true;
        }
      }
    }
    const subtree = treeNodes.filter((node) => deletedNodeIds.has(node.nodeId));
    const sessionQueue = [...deletedSessionIds];
    const visitedSessions = new Set();
    while (sessionQueue.length > 0) {
      const current = sessionQueue.shift();
      if (visitedSessions.has(current)) continue;
      visitedSessions.add(current);
      deletedSessionIds.add(current);
      let inspection;
      try { inspection = await this.inspectSession(current); } catch { inspection = undefined; }
      if (inspection === undefined) continue;
      for (const event of inspection.events.slice(inspection.inheritedEventCount)) {
        if (event.type === "subagent/catalog" && typeof event.data?.childId === "string" && event.data.childId.length > 0) sessionQueue.push(event.data.childId);
      }
    }
    let cancelledQuestions = false;
    for (const [questionId, entry] of [...this.pendingQuestions.entries()]) {
      if (!deletedSessionIds.has(entry.sessionId)) continue;
      this.pendingQuestions.delete(questionId);
      entry.status = "cancelled";
      try { entry.reject(questionAbortError("branch was deleted before branch_question was answered", "ASK_ABORTED")); } catch {}
      cancelledQuestions = true;
    }
    if (cancelledQuestions) this.bumpRevision();
    for (const id of deletedSessionIds) {
      const agent = this.ctx.agents.get(id);
      if (agent === undefined) continue;
      try {
        agent.cancel({ kind: "user" });
        await Promise.race([agent.whenIdle(), new Promise((resolve) => setTimeout(resolve, 1500))]);
      } catch {}
    }
    const removedFiles = [];
    for (const id of deletedSessionIds) {
      try {
        const removed = typeof this.persistence.removeAnySession === "function"
          ? await this.persistence.removeAnySession(id)
          : typeof this.persistence.removeTreeSession === "function"
            ? await this.persistence.removeTreeSession(id)
            : false;
        if (removed === true) removedFiles.push(id);
      } catch {}
      try {
        const registry = this.ctx.get?.("workspaceRegistry");
        if (registry !== undefined && typeof registry.list === "function") {
          for (const workspace of registry.list()) {
            if (typeof workspace.detachSession === "function") {
              try { await workspace.detachSession(id); } catch {}
            }
          }
        }
      } catch {}
      try { this.ctx.emit?.("api-session/removed", id); } catch {}
    }
    const now = Date.now();
    for (const node of subtree) await this.nodes.put(node.nodeId, { ...node, deletedAt: now, updatedAt: now });
    await this.trees.put(tree.treeId, { ...tree, updatedAt: now });
    this.bumpRevision();
    return {
      treeId: tree.treeId,
      deletedNodeIds: [...deletedNodeIds],
      deletedSessionIds: [...deletedSessionIds],
      removedFiles,
    };
  }
}

const REMOTE_METHODS = ["readTree", "watchTree", "listTrees", "createBranch", "promptBranch", "deleteBranch", "listQuestions", "answerQuestion", "cancelQuestion", "ping"];
Object.defineProperty(TreeSessionService.prototype, REMOTE_METHODS_KEY, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze(REMOTE_METHODS.map((method) => Object.freeze({
      method,
      invocation: Object.freeze({ kind: "direct" }),
    }))),
  }),
});

export { TreeSessionService, anchorForDeltaChild, extractOwnTurns, normalizeAnswerBatch, normalizeQuestionBatch, turnNumberAtSeq };
export default TreeSessionService;
