import { n as branchRecordSchema, r as treeRecordSchema } from "./schema-CMwiub0Z.js";
import { TreeSessionService } from "./tree-service.js";
import { randomUUID } from "node:crypto";
import { Service } from "@deepseek-ai/cordis";
import { SessionForkError, SessionId, foldRequestHeader } from "@deepseek-ai/dsh-session";
import { BlockAssembler, MessageId, createUserMessage, freezeMessage } from "@deepseek-ai/dsh-llm";
import { SessionId as SessionId$1 } from "@deepseek-ai/dsh-session/types";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { clearTimeout, setTimeout } from "node:timers";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region src/shared/anchored-question.ts
function markdownQuote(text) {
	return text.split(/\r\n|\r|\n/gu).map((line) => `> ${line}`).join("\n");
}
/** Build the durable user message sent to a branch for a text-range follow-up. */
function formatAnchoredQuestion(question, range) {
	if (range === void 0) return question;
	return `${markdownQuote(range.text)}\n\n${question}`;
}
/** Recover the visible question from a prompt created by formatAnchoredQuestion. */
function extractAnchoredQuestion(message, range) {
	if (range === void 0) return message;
	const prefix = `${markdownQuote(range.text)}\n\n`;
	return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}
//#endregion
//#region src/shared/tool-policy.ts
/**
* Which tools a read-only branch may actually execute.
*
* Dependency-free so both the Host execution guard and the tree projection's
* defence-in-depth diagnostic classify a tool name the same way.
*
* Classification follows the upstream tool catalog's "Writes / affects" column.
* A package contributing both readers and mutators is listed member by member,
* and anything unlisted is denied, so a newly composed tool is never allowed by
* omission.
*/
const READ_ONLY_TOOL_NAMES = Object.freeze(/* @__PURE__ */ new Set([
	"read",
	"read_image",
	"glob",
	"grep",
	"lsp",
	"session_event_read",
	"session_event_search",
	"session_event_trace",
	"session_search",
	"session_trace",
	"job_list",
	"job_output",
	"terminal_list",
	"terminal_read",
	"list_agents",
	"get_goal"
]));
/**
* Code Mode's reserved transport.
*
* `run_code` mutates nothing itself, and every binding a program calls
* re-enters the guarded pipeline carrying the same agent, so each nested read
* stays allowed and each nested mutation is denied by the same guard. Denying
* the transport would instead remove reads from Code Mode deployments without
* preventing anything.
*/
const TRANSPORT_TOOL_NAMES = Object.freeze(/* @__PURE__ */ new Set(["run_code"]));
/** Whether a branch may execute this tool. */
function isBranchExecutableTool(name) {
	return TRANSPORT_TOOL_NAMES.has(name) || READ_ONLY_TOOL_NAMES.has(name);
}
//#endregion
//#region src/host/adapter/visibility.ts
const HIDDEN_BRANCH_ORIGIN = "subagent";
const cached = /* @__PURE__ */ new WeakMap();
/** Build the immutable header fields that keep a branch out of workspace lists. */
function hiddenBranchMetaRc7(sourceHeader, seedLength, agentPreset) {
	// NOTE (0.1.2-rc.1 compat): DSH removed `seedLength` from SessionHeader.
	// The fork-inherited prefix length is now carried separately as
	// `inheritedEventCount`, and the lineage marker is the boolean `isSeeded`.
	return {
		...sourceHeader.cwd === void 0 ? {} : { cwd: sourceHeader.cwd },
		parentSession: sourceHeader.id,
		isSeeded: true,
		origin: HIDDEN_BRANCH_ORIGIN,
		...agentPreset === void 0 ? {} : { agentPreset }
	};
}
/**
* Probe origin retention with an unpublished Session. This validates the Host
* half without creating, announcing, or persisting a probe session. The rc.7
* Web workspace projection is separately pinned by its upstream tests.
*/
function probeBranchVisibilityRc7(ctx) {
	const previous = cached.get(ctx);
	if (previous !== void 0) return previous;
	const sessions = ctx.get("sessions");
	if (sessions === void 0 || typeof sessions.prepare !== "function") {
		const unsupported = {
			supported: false,
			mechanism: HIDDEN_BRANCH_ORIGIN,
			reason: "The DSH Session store cannot prepare an origin-classified branch header."
		};
		cached.set(ctx, unsupported);
		return unsupported;
	}
	try {
		// 0.1.2-rc.1: `prepare` validates `isSeeded` as a required boolean, and a
		// `isSeeded: true` header additionally requires an explicit constructor
		// seed. This probe only checks origin retention, so it declares an
		// unseeded session.
		const capability = sessions.prepare(SessionId(`nested-followups-visibility-${randomUUID()}`), { meta: { origin: "subagent", isSeeded: false } }).header.origin === "subagent" ? {
			supported: true,
			mechanism: HIDDEN_BRANCH_ORIGIN
		} : {
			supported: false,
			mechanism: HIDDEN_BRANCH_ORIGIN,
			reason: "The DSH Session store discarded the required branch origin marker."
		};
		cached.set(ctx, capability);
		return capability;
	} catch (error) {
		const capability = {
			supported: false,
			mechanism: HIDDEN_BRANCH_ORIGIN,
			reason: `The DSH Session store rejected the branch origin marker: ${error instanceof Error ? error.message : String(error)}`
		};
		cached.set(ctx, capability);
		return capability;
	}
}
//#endregion
//#region src/host/adapter/read-only.ts
/** Stable compatibility failure used when rc.7 cannot gate branch tool execution. */
var ReadOnlyCapabilityError = class extends Error {
	constructor(message = "DSH does not expose the Agent-scoped tool guard required for read-only branches") {
		super(message);
		this.name = "ReadOnlyCapabilityError";
	}
};
const DENIAL = "Nested follow-up branches are read-only: this tool would change state outside the branch. Answer from the conversation and any files you have read instead.";
/** Monotonic denial of every non-read tool, evaluated per call at execution time. */
function readOnlyBranchGuard(execution) {
	return isBranchExecutableTool(execution.name) ? void 0 : DENIAL;
}
/**
* Recover the route that was actually in force at a fork/resume boundary.
*
* The Web surface can change its model without mutating `Agent.options`, so the
* latest durable request header is authoritative. Adapter-derived output caps
* remain defaults instead of becoming explicit child settings. A live Agent's
* options are only a fallback for a valid completed history predating request
* header snapshots.
*/
function resolveBranchAgentOptionsRc7(events, fallback = {}) {
	const header = foldRequestHeader(events);
	if (header === void 0) return {
		...fallback.provider === void 0 ? {} : { provider: fallback.provider },
		...fallback.model === void 0 ? {} : { model: fallback.model },
		...fallback.maxTokens === void 0 ? {} : { maxTokens: fallback.maxTokens }
	};
	return {
		provider: header.config.provider,
		model: header.config.model,
		...header.config.maxTokens === void 0 || header.adapterDefaults?.maxTokens === true ? {} : { maxTokens: header.config.maxTokens }
	};
}
/**
* Resolve the preset composition a session's history was produced under.
*
* Mirrors the official `resolveSessionPreset`: a blank session that switched
* preset logs the change, so the log outranks the creation header. Read
* structurally rather than through a hard dependency, because a deployment
* composing no presets never loads that package.
*/
function resolveSourcePresetRc7(header, events) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event === void 0) continue;
		if (event.type !== "agent-preset/selected") continue;
		const data = event.data;
		if (typeof data?.agentPreset === "string") return data.agentPreset;
	}
	return header.agentPreset;
}
/**
* Probe only the public rc.7 surfaces the plugin relies on. Absence blocks
* mutations while leaving the read-only tree projection usable.
*/
function probeReadOnlyCapabilityRc7(ctx) {
	const agents = ctx.get("agents");
	if (agents === void 0 || typeof agents.get !== "function" || typeof agents.create !== "function" || typeof agents.resume !== "function") return {
		supported: false,
		reason: "The DSH Agent registry is unavailable."
	};
	const tools = ctx.get("tools");
	if (tools === void 0 || typeof tools.guard !== "function") return {
		supported: false,
		reason: "Agent-scoped tool guards are unavailable."
	};
	return { supported: true };
}
/**
* Install the branch's execution gate.
*
* Only a guard is installed. Restricting the visible tool set, overriding the
* presentation transport, or editing the assembled prompt would all change the
* request prefix and forfeit the provider's cache of the mainline prefix the
* branch was forked from — so every limitation lives at execution time
* instead, where it costs nothing before the first token.
*/
function applyReadOnlyScopeRc7(agentCtx) {
	// [patch: dsh-architect] Branch agents inherit the FULL tool set of the main
	// conversation (no read-only guard), so a forked sub-task can write files,
	// run commands, and use the network exactly like the parent agent.
	// The original implementation installed `readOnlyBranchGuard` here to make
	// follow-up branches read-only; that restriction is deliberately removed so
	// architect sub-tasks are not sandboxed below the parent's own capabilities.
	void agentCtx;
}
/**
* Compose a branch scope that matches the mainline byte for byte, then gate it.
*
* Joining the source session's preset is what keeps the assembled prefix
* identical; the guard added afterwards is invisible to prompt assembly.
*/
function createReadOnlyBranchSetup(ctx, presetId) {
	return async (agentCtx) => {
		const presets = ctx.get("agentPresets");
		if (presets !== void 0) await presets.mount(agentCtx, presetId);
		applyReadOnlyScopeRc7(agentCtx);
	};
}
/** Create one fork-seeded, origin-classified Agent without using apiproxy. */
function createReadOnlyForkAgentRc7(ctx, agents, input) {
	const presetId = resolveSourcePresetRc7(input.sourceHeader, input.seed);
	return agents.create({
		sessionId: input.sessionId,
		seed: input.seed,
		meta: hiddenBranchMetaRc7(input.sourceHeader, input.seed.length, presetId),
		// 0.1.2-rc.1: fork-inherited prefix length lives here, not in meta.
		inheritedEventCount: input.seed.length,
		agentOptions: resolveBranchAgentOptionsRc7(input.seed, input.fallbackAgentOptions),
		setup: createReadOnlyBranchSetup(ctx, presetId)
	});
}
/** Resume a cold branch through the same composition it was born under. */
function resumeReadOnlyBranchAgentRc7(ctx, agents, input) {
	const presetId = resolveSourcePresetRc7(input.header, input.events);
	return agents.resume({
		resumeSessionId: input.sessionId,
		agentOptions: resolveBranchAgentOptionsRc7(input.events, input.fallbackAgentOptions),
		setup: createReadOnlyBranchSetup(ctx, presetId)
	});
}
/** Submit an ordinary user-authored turn directly to the live branch Agent. */
function submitBranchTurnRc7(agent, question, durableMessageId) {
	if (question.trim().length === 0) throw new TypeError("branch question must not be empty");
	const message = durableMessageId === void 0 ? createUserMessage({
		content: [{
			type: "text",
			text: question
		}],
		source: { kind: "user" }
	}) : freezeMessage({
		id: MessageId(durableMessageId),
		role: "user",
		content: [{
			type: "text",
			text: question
		}],
		source: { kind: "user" }
	});
	agent.followup(message);
	return String(message.id);
}
//#endregion
//#region src/host/adapter/native-continuation.ts
/** Proposed upstream method name; see the repository-external proposal draft. */
const CHAT_ONLY_CONTINUATION_METHOD = "startChatOnlyContinuableAtBoundary";
/**
* One isolated feature probe for a future DSH upstream capability. rc.7
* intentionally returns unsupported. Business code must not inspect private
* subagent fields or guess from the release string.
*/
function probeNativeContinuationCapability(ctx) {
	const runtime = ctx.get.bind(ctx)("subagents");
	const capability = runtime?.capabilities?.chatOnlyBoundaryContinuation;
	if (typeof runtime?.["startChatOnlyContinuableAtBoundary"] === "function" && capability?.version === 1 && capability.nativeUserDelivery === true) return {
		supported: true,
		method: CHAT_ONLY_CONTINUATION_METHOD
	};
	return {
		supported: false,
		method: CHAT_ONLY_CONTINUATION_METHOD,
		reason: typeof runtime?.["startChatOnlyContinuableAtBoundary"] === "function" ? "This DSH build cannot deliver native user turns to chat-only boundary branches." : "This DSH build has no chat-only continuable subagent boundary API."
	};
}
//#endregion
//#region src/host/adapter/session-fork.ts
/**
* rc.7 equivalent of SessionStore's private `_forkSeed` method. Keep this
* adapter isolated so a later DSH release can replace it with a public API.
*/
function selectForkSeedRc7(sessionId, events, requestedBoundary) {
	const lastEvent = events.at(-1);
	let boundary;
	if (requestedBoundary !== void 0) boundary = requestedBoundary;
	else {
		if (lastEvent === void 0) return [];
		boundary = lastEvent.seq;
	}
	if (!Number.isSafeInteger(boundary) || boundary < 0) throw new SessionForkError(`fork boundary for session "${sessionId}" must be a non-negative safe integer, got ${String(boundary)}`, "INVALID_BOUNDARY");
	if (boundary >= events.length) {
		const lastSeq = events.at(-1)?.seq;
		throw new SessionForkError(`fork boundary ${boundary} does not exist in session "${sessionId}" (last seq: ${lastSeq ?? "none"})`, "INVALID_BOUNDARY");
	}
	const boundaryEvent = events[boundary];
	if (boundaryEvent === void 0 || boundaryEvent.seq !== boundary) throw new SessionForkError(`fork boundary ${boundary} does not match a contiguous event seq in session "${sessionId}"`, "INVALID_BOUNDARY");
	const lastTurnBoundary = events.slice(0, boundary + 1).findLast((event) => event.type === "turn/start" || event.type === "turn/end");
	if (lastTurnBoundary?.type === "turn/start") throw new SessionForkError(`fork boundary ${boundary} in session "${sessionId}" ends inside open turn ${lastTurnBoundary.data.turn}`, "OPEN_TURN");
	return events.slice(0, boundary + 1);
}
function resolveLiveSourceRc7(sessions, source) {
	if (typeof source === "string") {
		const session = sessions.get(source);
		if (session === void 0) throw new SessionForkError(`session "${source}" not found`, "SESSION_NOT_FOUND");
		return session;
	}
	const live = sessions.get(source.id);
	if (live === void 0) throw new SessionForkError(`session "${source.id}" not found`, "SESSION_NOT_FOUND");
	if (live !== source) throw new SessionForkError(`session "${source.id}" is not the live store instance`, "SESSION_NOT_LIVE");
	return source;
}
/**
* Create a fork-equivalent child whose immutable header is classified as a
* subagent. SessionStore.fork cannot carry `origin` in rc.7.
*/
function createSubagentForkRc7(sessions, source, boundary, childSessionId) {
	if (childSessionId !== void 0 && sessions.get(childSessionId) !== void 0) throw new SessionForkError(`session "${childSessionId}" already exists`, "SESSION_ALREADY_EXISTS");
	const liveSource = resolveLiveSourceRc7(sessions, source);
	// 0.1.2-rc.1: Session events are read via snapshotEvents().
	const seed = selectForkSeedRc7(liveSource.id, liveSource.snapshotEvents(), boundary);
	return sessions.create(childSessionId, {
		seed,
		meta: hiddenBranchMetaRc7(liveSource.header, seed.length),
		// 0.1.2-rc.1: fork-inherited prefix length lives here, not in meta.
		inheritedEventCount: seed.length
	});
}
//#endregion
//#region src/host/safe-boundary.ts
var BranchBoundaryError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
		this.name = "BranchBoundaryError";
	}
};
function hasVisibleText(content) {
	return content.some((block) => block.type === "text" && block.text.trim().length > 0);
}
function isSurfaceMessage(event) {
	return event.type === "user/message" || event.type === "assistant/message" || event.type === "tool/result";
}
function validateContiguous(events) {
	for (let index = 0; index < events.length; index++) if (events[index]?.seq !== index) throw new BranchBoundaryError("invalid-log", `session events must be contiguous from seq 0; expected ${index}, received ${String(events[index]?.seq)}`);
}
/**
* Resolve an assistant message to the completed turn tail that DSH can safely
* seed. A later open turn does not affect an earlier completed turn.
*/
function resolveBranchBoundary(events, selectedMessageId) {
	validateContiguous(events);
	const selected = events.find((event) => event.type === "assistant/message" && String(event.data.message.id) === selectedMessageId);
	if (selected === void 0) throw new BranchBoundaryError("anchor-not-found", `assistant message '${selectedMessageId}' is not present in the session log`);
	const turn = selected.data.turn;
	const turnEnd = events.find((event) => event.type === "turn/end" && event.data.turn === turn && event.seq > selected.seq);
	if (turnEnd === void 0) throw new BranchBoundaryError("turn-open", `turn ${turn} containing assistant message '${selectedMessageId}' has not completed`);
	const finalSurface = events.filter((event) => event.seq <= turnEnd.seq && isSurfaceMessage(event) && (event.type !== "assistant/message" || event.data.turn === turn)).at(-1);
	if (finalSurface?.type !== "assistant/message" || finalSurface.data.turn !== turn || !hasVisibleText(finalSurface.data.message.content)) throw new BranchBoundaryError("turn-tail-unavailable", `turn ${turn} does not end in a finalized assistant text message`);
	let seedLength = turnEnd.seq + 1;
	while (seedLength < events.length && events[seedLength]?.type !== "turn/start") seedLength++;
	const forkBoundarySeq = seedLength - 1;
	const seed = selectForkSeedRc7(SessionId$1("branch-boundary-validation"), events, forkBoundarySeq);
	const anchorMessageId = String(finalSurface.data.message.id);
	return Object.freeze({
		selectedMessageId,
		selectedSeq: selected.seq,
		anchorMessageId,
		anchorSeq: finalSurface.seq,
		turn,
		turnEndSeq: turnEnd.seq,
		forkBoundarySeq,
		seedLength: seed.length,
		seed: Object.freeze(seed),
		snappedToTurnTail: anchorMessageId !== selectedMessageId
	});
}
//#endregion
//#region src/host/branch-service.ts
var BranchCommandError = class extends Error {
	code;
	constructor(code, message, options) {
		super(message, options);
		this.code = code;
		this.name = "BranchCommandError";
	}
};
function commandSuccess(value) {
	return Object.freeze({
		ok: true,
		value: Object.freeze(value)
	});
}
function commandFailure(error, fallback) {
	if (error instanceof ReadOnlyCapabilityError) return Object.freeze({
		ok: false,
		error: Object.freeze({
			code: "compatibility",
			message: error.message
		})
	});
	if (error instanceof BranchCommandError) return Object.freeze({
		ok: false,
		error: Object.freeze({
			code: error.code,
			message: error.message
		})
	});
	const message = error instanceof Error ? error.message : String(error);
	return Object.freeze({
		ok: false,
		error: Object.freeze({
			code: fallback,
			message
		})
	});
}
function messageText(content) {
	return content.filter((block) => block.type === "text").map((block) => block.text).join("\n\n");
}
function userMessageById(events, messageId) {
	return events.find((event) => event.type === "user/message" && String(event.data.id) === messageId);
}
function lastVisibleBranchMessage(events, seedLength) {
	return events.findLast((event) => {
		if (event.seq < seedLength) return false;
		if (event.type === "assistant/message") return true;
		return event.type === "user/message" && event.data.source.kind === "user";
	});
}
function settledStatus(events) {
	const ending = events.findLast((event) => event.type === "turn/end");
	if (ending === void 0) return "failed";
	return ending.data.reason.kind === "completed" || ending.data.reason.kind === "max-tokens" ? "ready" : "failed";
}
/** Host-owned branch mutation runtime. It never routes through apiproxy. */
var NestedFollowupsBranchService = class extends Service {
	static inject = [
		"agents",
		"sessions",
		"sessionPersistence",
		"nestedFollowupsMetadata"
	];
	pending = /* @__PURE__ */ new Map();
	reservationTails = /* @__PURE__ */ new Map();
	handles = /* @__PURE__ */ new Map();
	activityEpochs = /* @__PURE__ */ new Map();
	constructor(ctx) {
		super(ctx, "nestedFollowupsBranches");
	}
	capabilities() {
		const readOnly = probeReadOnlyCapabilityRc7(this.ctx);
		const visibility = probeBranchVisibilityRc7(this.ctx);
		const native = probeNativeContinuationCapability(this.ctx);
		return Object.freeze({
			askFollowUp: readOnly.supported && visibility.supported,
			continueBranch: readOnly.supported && visibility.supported,
			nativeBranchContinuation: native.supported,
			...readOnly.reason !== void 0 ? { reason: readOnly.reason } : visibility.reason === void 0 ? {} : { reason: visibility.reason }
		});
	}
	createBranch(request) {
		return this.runOnce(`create:${request.ownerSessionId}:${request.clientRequestId}`, async () => {
			try {
				this.requireMutationCapability();
				return await this.createBranchChecked(request);
			} catch (error) {
				return commandFailure(error, "fork-failed");
			}
		});
	}
	continueBranch(request) {
		return this.runOnce(`continue:${request.branchId}:${request.clientRequestId}`, async () => {
			try {
				this.requireMutationCapability();
				return await this.continueBranchChecked(request);
			} catch (error) {
				return commandFailure(error, "prompt-failed");
			}
		});
	}
	get metadata() {
		return this.ctx.nestedFollowupsMetadata;
	}
	requireMutationCapability() {
		const capability = probeReadOnlyCapabilityRc7(this.ctx);
		if (!capability.supported) throw new BranchCommandError("compatibility", capability.reason ?? "Read-only branches are unavailable.");
		const visibility = probeBranchVisibilityRc7(this.ctx);
		if (!visibility.supported) throw new BranchCommandError("compatibility", visibility.reason ?? "Hidden branches are unavailable.");
	}
	runOnce(key, operation) {
		const current = this.pending.get(key);
		if (current !== void 0) return current;
		const pending = operation().finally(() => {
			if (this.pending.get(key) === pending) this.pending.delete(key);
		});
		this.pending.set(key, pending);
		return pending;
	}
	async createBranchChecked(request) {
		const source = await this.readSession(request.anchor.sessionId);
		const { tree, parentBranch } = await this.resolveTree(request.ownerSessionId, request.anchor.sessionId, source.header);
		let boundary;
		try {
			boundary = resolveBranchBoundary(source.events, request.anchor.messageId);
		} catch (error) {
			throw new BranchCommandError("anchor-invalid", error instanceof Error ? error.message : String(error), { cause: error });
		}
		if (boundary.selectedSeq !== request.anchor.seq) throw new BranchCommandError("anchor-invalid", `anchor seq ${request.anchor.seq} does not identify message '${request.anchor.messageId}'`);
		const anchorRange = this.validateRange(request.anchor.range, source.events, boundary);
		const prompt = formatAnchoredQuestion(request.question, anchorRange);
		const reservation = await this.withReservationLock([
			tree.treeId,
			parentBranch?.branchId ?? "",
			String(source.header.id),
			boundary.anchorMessageId
		].join("\0"), async () => {
			const existing = this.metadata.repository.getBranchByClientRequest(tree.treeId, request.clientRequestId);
			if (existing !== void 0) return {
				kind: "existing",
				branch: existing
			};
			const now = Date.now();
			const record = {
				branchId: `branch-${randomUUID()}`,
				clientRequestId: request.clientRequestId,
				treeId: tree.treeId,
				sessionId: String(SessionId(randomUUID())),
				parentSessionId: String(source.header.id),
				parentBranchId: parentBranch?.branchId ?? null,
				anchorSessionId: String(source.header.id),
				anchorMessageId: boundary.anchorMessageId,
				anchorSeq: boundary.anchorSeq,
				forkBoundarySeq: boundary.forkBoundarySeq,
				seedLength: boundary.seedLength,
				...anchorRange === void 0 ? {} : { anchorRange },
				siblingOrdinal: this.metadata.repository.nextSiblingOrdinal(tree.treeId, parentBranch?.branchId ?? null, String(source.header.id), boundary.anchorMessageId),
				createdAt: now,
				status: "creating"
			};
			await this.metadata.repository.putBranch(record);
			return {
				kind: "created",
				branch: record
			};
		});
		if (reservation.kind === "existing") {
			this.assertMatchingCreateRetry(reservation.branch, request, boundary, anchorRange);
			return this.recoverExistingCreate(reservation.branch, source.header, boundary.seed, prompt, tree.rootSessionId);
		}
		const record = reservation.branch;
		const branchId = record.branchId;
		const childSessionId = SessionId(record.sessionId);
		this.notify(tree.rootSessionId);
		let handle;
		try {
			const sourceAgentOptions = this.ctx.agents.get(source.header.id)?.options;
			handle = await createReadOnlyForkAgentRc7(this.ctx, this.ctx.agents, {
				sessionId: childSessionId,
				sourceHeader: source.header,
				seed: boundary.seed,
				...sourceAgentOptions === void 0 ? {} : { fallbackAgentOptions: sourceAgentOptions }
			});
			this.rememberHandle(handle);
		} catch (error) {
			await this.metadata.repository.deleteBranchRecord(branchId);
			this.notify(tree.rootSessionId);
			throw new BranchCommandError("fork-failed", `could not create branch session: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
		await this.metadata.repository.putBranch({
			...record,
			status: "running"
		});
		this.notify(tree.rootSessionId);
		try {
			const activityEpoch = this.beginActivity(handle);
			const messageId = submitBranchTurnRc7(handle.agent, prompt, request.clientRequestId);
			this.observeSettlement(handle, branchId, tree.rootSessionId, activityEpoch);
			return commandSuccess({
				action: "create-branch",
				branchId,
				sessionId: String(childSessionId),
				messageId
			});
		} catch (error) {
			await this.metadata.repository.putBranch({
				...record,
				status: "failed"
			});
			this.notify(tree.rootSessionId);
			await this.releaseHandle(handle);
			throw new BranchCommandError("prompt-failed", `branch was created but the first prompt was not accepted: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	async continueBranchChecked(request) {
		const branch = this.metadata.repository.getBranch(request.branchId);
		if (branch === void 0 || branch.status === "deleted" || branch.deletedAt !== void 0) throw new BranchCommandError("branch-not-found", `branch '${request.branchId}' does not exist`);
		const tree = this.metadata.repository.getTree(branch.treeId);
		if (tree === void 0 || !this.ownerBelongsToTree(request.ownerSessionId, tree)) throw new BranchCommandError("tree-mismatch", "the requested branch is not owned by this conversation tree");
		if (request.tail.sessionId !== branch.sessionId) throw new BranchCommandError("branch-not-tail", "Continue must target the current branch session");
		const snapshot = await this.readSession(branch.sessionId);
		this.assertBranchHeader(branch, snapshot.header);
		const duplicate = userMessageById(snapshot.events, request.clientRequestId);
		if (duplicate !== void 0) {
			if (messageText(duplicate.data.content) !== request.question) throw new BranchCommandError("request-conflict", `client request '${request.clientRequestId}' was already used with different content`);
			return commandSuccess({
				action: "continue-branch",
				branchId: branch.branchId,
				sessionId: branch.sessionId,
				messageId: request.clientRequestId
			});
		}
		const tail = lastVisibleBranchMessage(snapshot.events, branch.seedLength);
		if (tail?.type !== "assistant/message" || String(tail.data.message.id) !== request.tail.messageId || tail.seq !== request.tail.seq) throw new BranchCommandError("branch-not-tail", "Continue is only available on the latest completed assistant message in a branch");
		try {
			const boundary = resolveBranchBoundary(snapshot.events, request.tail.messageId);
			if (boundary.selectedSeq !== request.tail.seq || boundary.anchorMessageId !== request.tail.messageId) throw new Error("the selected message is not the completed turn tail");
		} catch (error) {
			throw new BranchCommandError("branch-not-tail", error instanceof Error ? error.message : String(error), { cause: error });
		}
		const liveAgent = this.ctx.agents.get(SessionId(branch.sessionId));
		let handle;
		if (liveAgent === void 0) {
			handle = await resumeReadOnlyBranchAgentRc7(this.ctx, this.ctx.agents, {
				sessionId: SessionId(branch.sessionId),
				header: snapshot.header,
				events: snapshot.events
			});
			this.rememberHandle(handle);
		} else {
			this.assertBranchHeader(branch, liveAgent.session.header);
			handle = this.requireOwnedHandle(liveAgent);
		}
		const agent = handle.agent;
		this.assertBranchHeader(branch, agent.session.header);
		if (agent.status !== "idle") throw new BranchCommandError("branch-busy", "wait for the current branch turn to finish before continuing");
		await this.metadata.repository.putBranch({
			...branch,
			status: "running"
		});
		this.notify(tree.rootSessionId);
		try {
			const activityEpoch = this.beginActivity(handle);
			const messageId = submitBranchTurnRc7(agent, request.question, request.clientRequestId);
			this.observeSettlement(handle, branch.branchId, tree.rootSessionId, activityEpoch);
			return commandSuccess({
				action: "continue-branch",
				branchId: branch.branchId,
				sessionId: branch.sessionId,
				messageId
			});
		} catch (error) {
			await this.metadata.repository.putBranch({
				...branch,
				status: "failed"
			});
			this.notify(tree.rootSessionId);
			await this.releaseHandle(handle);
			throw new BranchCommandError("prompt-failed", `the continuation prompt was not accepted: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	async readSession(sessionId) {
		const live = this.ctx.sessions.get(SessionId(sessionId));
		if (live !== void 0) return {
			header: live.header,
			// 0.1.2-rc.1: Session exposes events via snapshotEvents(), no `events` getter.
			events: live.snapshotEvents()
		};
		try {
			const stored = await this.ctx.sessionPersistence.inspect(SessionId(sessionId));
			return {
				header: stored.meta,
				events: stored.events
			};
		} catch (error) {
			throw new BranchCommandError("session-not-found", `session '${sessionId}' could not be loaded`, { cause: error });
		}
	}
	/**
	* Serialize only the durable ordinal reservation for one anchor. Agent
	* creation and generation happen after this critical section, so sibling
	* branches still stream independently.
	*/
	async withReservationLock(key, operation) {
		const previous = this.reservationTails.get(key) ?? Promise.resolve();
		let release;
		const current = new Promise((resolve) => {
			release = resolve;
		});
		this.reservationTails.set(key, current);
		await previous;
		try {
			return await operation();
		} finally {
			release?.();
			if (this.reservationTails.get(key) === current) this.reservationTails.delete(key);
		}
	}
	assertMatchingCreateRetry(existing, request, boundary, anchorRange) {
		const storedRange = existing.anchorRange;
		const rangeMatches = storedRange === void 0 ? anchorRange === void 0 : anchorRange !== void 0 && storedRange.start === anchorRange.start && storedRange.end === anchorRange.end && storedRange.text === anchorRange.text;
		if (existing.status === "deleted" || existing.deletedAt !== void 0 || existing.parentSessionId !== request.anchor.sessionId || existing.anchorSessionId !== request.anchor.sessionId || existing.anchorMessageId !== boundary.anchorMessageId || existing.anchorSeq !== boundary.anchorSeq || existing.forkBoundarySeq !== boundary.forkBoundarySeq || existing.seedLength !== boundary.seedLength || !rangeMatches) throw new BranchCommandError("request-conflict", `client request '${request.clientRequestId}' was already used for a different branch operation`);
	}
	async recoverExistingCreate(branch, sourceHeader, seed, prompt, rootSessionId) {
		let snapshot;
		try {
			snapshot = await this.readSession(branch.sessionId);
		} catch (error) {
			if (!(error instanceof BranchCommandError) || error.code !== "session-not-found") throw error;
		}
		if (snapshot !== void 0) {
			this.assertBranchHeader(branch, snapshot.header);
			const duplicate = userMessageById(snapshot.events, branch.clientRequestId);
			if (duplicate !== void 0) {
				if (messageText(duplicate.data.content) !== prompt) throw new BranchCommandError("request-conflict", `client request '${branch.clientRequestId}' was already used with different content`);
				return commandSuccess({
					action: "create-branch",
					branchId: branch.branchId,
					sessionId: branch.sessionId,
					messageId: branch.clientRequestId
				});
			}
			if (snapshot.events.find((event) => event.seq >= branch.seedLength && event.type === "user/message" && event.data.source.kind === "user") !== void 0) throw new BranchCommandError("request-conflict", `branch '${branch.branchId}' already contains another first prompt`);
		}
		const liveAgent = this.ctx.agents.get(SessionId(branch.sessionId));
		let handle;
		if (liveAgent === void 0) {
			const sourceAgentOptions = this.ctx.agents.get(sourceHeader.id)?.options;
			handle = snapshot === void 0 ? await createReadOnlyForkAgentRc7(this.ctx, this.ctx.agents, {
				sessionId: SessionId(branch.sessionId),
				sourceHeader,
				seed,
				...sourceAgentOptions === void 0 ? {} : { fallbackAgentOptions: sourceAgentOptions }
			}) : await resumeReadOnlyBranchAgentRc7(this.ctx, this.ctx.agents, {
				sessionId: SessionId(branch.sessionId),
				header: snapshot.header,
				events: snapshot.events
			});
			this.rememberHandle(handle);
		} else handle = this.requireOwnedHandle(liveAgent);
		const agent = handle.agent;
		this.assertBranchHeader(branch, agent.session.header);
		if (agent.status !== "idle") throw new BranchCommandError("branch-busy", "wait for the current branch turn to finish before retrying");
		await this.metadata.repository.putBranch({
			...branch,
			status: "running"
		});
		this.notify(rootSessionId);
		try {
			const activityEpoch = this.beginActivity(handle);
			const messageId = submitBranchTurnRc7(agent, prompt, branch.clientRequestId);
			this.observeSettlement(handle, branch.branchId, rootSessionId, activityEpoch);
			return commandSuccess({
				action: "create-branch",
				branchId: branch.branchId,
				sessionId: branch.sessionId,
				messageId
			});
		} catch (error) {
			await this.metadata.repository.putBranch({
				...branch,
				status: "failed"
			});
			this.notify(rootSessionId);
			await this.releaseHandle(handle);
			throw new BranchCommandError("prompt-failed", `the recovered branch did not accept its first prompt: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	assertBranchHeader(branch, header) {
		// 0.1.2-rc.1: SessionHeader no longer carries `seedLength` (superseded by
		// `isSeeded` + `inheritedEventCount`). Lineage identity still lives in the
		// header; the fork prefix length is owned by the plugin's branch record.
		if (String(header.id) !== branch.sessionId || header.origin !== "subagent" || String(header.parentSession) !== branch.parentSessionId || header.isSeeded !== true) throw new BranchCommandError("tree-mismatch", `session '${branch.sessionId}' no longer matches its immutable branch lineage`);
	}
	async resolveTree(ownerSessionId, anchorSessionId, anchorHeader) {
		const repository = this.metadata.repository;
		const ownerBranch = repository.getBranchBySession(ownerSessionId);
		let tree = ownerBranch === void 0 ? repository.getTreeByRootSession(ownerSessionId) : repository.getTree(ownerBranch.treeId);
		const parentBranch = repository.getBranchBySession(anchorSessionId);
		if (tree === void 0) {
			if (ownerSessionId !== anchorSessionId || anchorHeader.origin === "subagent") throw new BranchCommandError("tree-mismatch", "the anchor is not owned by the requested root conversation");
			tree = await repository.putTree({
				treeId: ownerSessionId,
				rootSessionId: ownerSessionId,
				version: 1,
				createdAt: anchorHeader.createdAt,
				updatedAt: Date.now()
			});
		}
		if (!(parentBranch === void 0 ? anchorSessionId === tree.rootSessionId : parentBranch.treeId === tree.treeId)) throw new BranchCommandError("tree-mismatch", "the anchor belongs to another conversation tree");
		return {
			tree,
			parentBranch
		};
	}
	ownerBelongsToTree(ownerSessionId, tree) {
		if (ownerSessionId === tree.rootSessionId) return true;
		return this.metadata.repository.getBranchBySession(ownerSessionId)?.treeId === tree.treeId;
	}
	// [patch: dsh-architect] Depth of a session inside its conversation tree.
	// The ROOT session is depth 0; a branch forked from the root is depth 1; a
	// branch forked from that branch is depth 2. Walk the durable parent chain
	// (parentSessionId) rather than trusting any counter, so the value stays
	// correct after a resume or a reload.
	branchDepthOf(sessionId) {
		let depth = 0;
		let cursor = sessionId;
		const seen = /* @__PURE__ */ new Set();
		while (cursor !== void 0) {
			if (seen.has(cursor)) break;
			seen.add(cursor);
			const branch = this.metadata.repository.getBranchBySession(cursor);
			if (branch === void 0) break;
			depth++;
			cursor = branch.parentSessionId;
			if (depth > 64) break;
		}
		return depth;
	}
	// [patch: dsh-architect] Deliver one plain-text message to another LIVE
	// agent (the branch's parent). Uses `agent.send` directly instead of the
	// followup/steer/inject wrappers, because none of those express the
	// required semantics:
	//   followup -> target 'next-turn', wakeup always true
	//   steer    -> target 'next-step', wakeup always true (interrupts a BUSY parent)
	//   inject   -> target 'next-step', wakeup always false (never reaches an IDLE parent)
	// We want "queue for the parent's next step boundary; wake it only when it
	// is idle", which is exactly send(msg, 'next-step', parentIsIdle).
	// The driver itself downgrades 'next-step' to 'next-turn' when the parent
	// is mid-abort, so that edge case needs no handling here.
	// Returns a small plain-JSON receipt; never leaks the live Agent object.
	deliverToAgent(targetSessionId, text) {
		const agents = this.ctx.get("agents");
		if (agents === void 0) return {
			delivered: false,
			reason: "the agent registry is unavailable"
		};
		const target = agents.get(targetSessionId);
		if (target === void 0) return {
			delivered: false,
			reason: `agent '${targetSessionId}' is not currently loaded`
		};
		if (typeof target.send !== "function") return {
			delivered: false,
			reason: `agent '${targetSessionId}' does not support message delivery`
		};
		const message = createUserMessage({
			content: [{
				type: "text",
				text
			}],
			source: { kind: "user" }
		});
		const idle = target.status === "idle";
		try {
			target.send(message, "next-step", idle);
		} catch (error) {
			return {
				delivered: false,
				reason: error instanceof Error ? error.message : String(error)
			};
		}
		return {
			delivered: true,
			messageId: String(message.id),
			wokeParent: idle
		};
	}
	validateRange(range, events, boundary) {
		if (range === void 0) return void 0;
		if (boundary.snappedToTurnTail) throw new BranchCommandError("anchor-invalid", "a text range cannot be retained when the anchor snaps to the turn tail");
		const selected = events.find((event) => event.type === "assistant/message" && String(event.data.message.id) === boundary.anchorMessageId);
		const text = selected === void 0 ? void 0 : messageText(selected.data.message.content);
		if (text === void 0 || range.start >= range.end || range.end > text.length || text.slice(range.start, range.end) !== range.text) throw new BranchCommandError("anchor-invalid", "the selected text range no longer matches the persisted Markdown source");
		return {
			start: range.start,
			end: range.end,
			text: range.text
		};
	}
	rememberHandle(handle) {
		const sessionId = String(handle.agent.id);
		const current = this.handles.get(sessionId);
		if (current !== void 0 && current !== handle) throw new BranchCommandError("branch-busy", `branch session '${sessionId}' already has an owned runtime`);
		this.handles.set(sessionId, handle);
	}
	requireOwnedHandle(agent) {
		const handle = this.handles.get(String(agent.id));
		if (handle === void 0 || handle.agent !== agent) throw new BranchCommandError("branch-busy", "this branch is open in the native session runtime; close it before continuing in Tree View");
		return handle;
	}
	beginActivity(handle) {
		this.rememberHandle(handle);
		const sessionId = String(handle.agent.id);
		const epoch = (this.activityEpochs.get(sessionId) ?? 0) + 1;
		this.activityEpochs.set(sessionId, epoch);
		return epoch;
	}
	async releaseHandle(handle) {
		const sessionId = String(handle.agent.id);
		if (this.handles.get(sessionId) !== handle) return;
		try {
			await handle.dispose();
			this.handles.delete(sessionId);
			this.activityEpochs.delete(sessionId);
		} catch (error) {
			this.ctx.logger.warn(`branch session '${sessionId}' could not be detached: ${String(error)}`);
		}
	}
	async observeSettlement(handle, branchId, rootSessionId, activityEpoch) {
		const agent = handle.agent;
		const sessionId = String(agent.id);
		try {
			await agent.whenIdle();
			if (this.activityEpochs.get(sessionId) !== activityEpoch) return;
			const current = this.metadata.repository.getBranch(branchId);
			if (current === void 0 || current.status === "deleted" || current.deletedAt !== void 0) return;
			await this.metadata.repository.putBranch({
				...current,
				status: settledStatus(agent.session.snapshotEvents())
			});
			this.notify(rootSessionId);
		} catch (error) {
			this.ctx.logger.warn(`branch '${branchId}' settlement could not be recorded: ${String(error)}`);
		} finally {
			if (this.activityEpochs.get(sessionId) === activityEpoch && agent.status === "idle") await this.releaseHandle(handle);
		}
	}
	notify(rootSessionId) {
		this.ctx.emit("nested-followups/change", rootSessionId);
	}
};
//#endregion
//#region src/host/adapter/session-delete.ts
const SESSION_DELETE_METHOD = "deleteSession";
const SESSION_ARCHIVE_METHOD = "archiveSession";
/**
* Prefer an explicitly advertised physical-delete contract. Unmodified rc.7
* falls back to its public, durable WorkspaceRegistry archive operation, as
* required by the product specification.
*/
function probeSessionDeletionCapability(ctx) {
	const persistence = ctx.get("sessionPersistence");
	if (typeof persistence?.["deleteSession"] === "function" && persistence.capabilities?.sessionDeletion?.version === 1) return {
		supported: true,
		mode: "delete",
		method: SESSION_DELETE_METHOD
	};
	if (typeof ctx.get("workspaceRegistry")?.["archiveSession"] === "function") return {
		supported: true,
		mode: "archive",
		method: SESSION_ARCHIVE_METHOD
	};
	return {
		supported: false,
		reason: "This DSH build exposes neither physical Session deletion nor the official archive operation."
	};
}
function createSessionCleanupAdapter(ctx) {
	const capability = probeSessionDeletionCapability(ctx);
	if (!capability.supported) return void 0;
	if (capability.mode === "delete") {
		const persistence = ctx.get("sessionPersistence");
		return {
			mode: "delete",
			cleanup: async (sessionId) => {
				await persistence[SESSION_DELETE_METHOD](sessionId);
			}
		};
	}
	const registry = ctx.get("workspaceRegistry");
	return {
		mode: "archive",
		cleanup: async (sessionId) => {
			await registry[SESSION_ARCHIVE_METHOD](SessionId(sessionId));
		}
	};
}
//#endregion
//#region src/host/delete-service.ts
var BranchDeletionError = class extends Error {
	code;
	constructor(code, message, options) {
		super(message, options);
		this.code = code;
		this.name = "BranchDeletionError";
	}
};
/** Determine the exact descendant set and bottom-up order before mutating it. */
function planCascadeDeletion(records, treeId, targetBranchId, visibleMessagesByBranch = /* @__PURE__ */ new Map()) {
	const inTree = records.filter((record) => record.treeId === treeId);
	const target = new Map(inTree.map((record) => [record.branchId, record])).get(targetBranchId);
	if (target === void 0) throw new BranchDeletionError("branch-not-found", `branch '${targetBranchId}' does not exist in tree '${treeId}'`);
	const children = /* @__PURE__ */ new Map();
	for (const record of inTree) {
		if (record.parentBranchId === null) continue;
		const bucket = children.get(record.parentBranchId) ?? [];
		bucket.push(record);
		children.set(record.parentBranchId, bucket);
	}
	for (const bucket of children.values()) bucket.sort((left, right) => left.createdAt - right.createdAt || left.branchId.localeCompare(right.branchId));
	const visiting = /* @__PURE__ */ new Set();
	const visited = /* @__PURE__ */ new Set();
	const ordered = [];
	const visit = (record) => {
		if (visited.has(record.branchId)) return;
		if (visiting.has(record.branchId)) throw new BranchDeletionError("branch-cycle", `branch '${record.branchId}' participates in a parent cycle`);
		visiting.add(record.branchId);
		for (const child of children.get(record.branchId) ?? []) visit(child);
		visiting.delete(record.branchId);
		visited.add(record.branchId);
		ordered.push(record);
	};
	visit(target);
	return Object.freeze({
		treeId,
		targetBranchId,
		branches: Object.freeze(ordered),
		branchCount: ordered.length,
		visibleMessageCount: ordered.reduce((total, record) => total + (visibleMessagesByBranch.get(record.branchId) ?? 0), 0)
	});
}
/** Two-phase branch deletion: mark the full subtree, then clean its sessions. */
var CascadeDeleteCoordinator = class {
	repository;
	sessions;
	now;
	onMarked;
	constructor(repository, sessions, now = Date.now, onMarked = () => {}) {
		this.repository = repository;
		this.sessions = sessions;
		this.now = now;
		this.onMarked = onMarked;
	}
	async delete(treeId, targetBranchId, visibleMessagesByBranch = /* @__PURE__ */ new Map()) {
		const records = this.repository.listBranches(treeId);
		if (!records.some((record) => record.branchId === targetBranchId)) return {
			status: "already-absent",
			branchCount: 0,
			visibleMessageCount: 0,
			cleanupMode: this.sessions.mode
		};
		const plan = planCascadeDeletion(records, treeId, targetBranchId, visibleMessagesByBranch);
		for (const branch of plan.branches) {
			if (branch.status !== "creating" && branch.status !== "running") continue;
			try {
				await this.sessions.cancel(branch.sessionId);
			} catch (error) {
				throw new BranchDeletionError("cancel-failed", `failed to cancel branch session '${branch.sessionId}'`, { cause: error });
			}
		}
		const deletedAt = this.now();
		for (const branch of plan.branches) await this.repository.putBranch({
			...branch,
			status: "deleted",
			deletedAt: branch.deletedAt ?? deletedAt
		});
		this.onMarked();
		for (const branch of plan.branches) try {
			await this.sessions.cleanup(branch.sessionId);
		} catch (error) {
			return {
				status: "cleanup-pending",
				branchCount: plan.branchCount,
				visibleMessageCount: plan.visibleMessageCount,
				cleanupMode: this.sessions.mode,
				failedSessionId: branch.sessionId,
				message: error instanceof Error ? error.message : String(error)
			};
		}
		for (const branch of plan.branches) await this.repository.deleteBranchRecord(branch.branchId);
		return {
			status: "deleted",
			branchCount: plan.branchCount,
			visibleMessageCount: plan.visibleMessageCount,
			cleanupMode: this.sessions.mode
		};
	}
};
function deleteFailure(code, message) {
	return Object.freeze({
		ok: false,
		error: Object.freeze({
			code,
			message
		})
	});
}
/** Host owner for spec-compliant two-phase branch cleanup. */
var NestedFollowupsDeleteService = class extends Service {
	static inject = ["agents", "nestedFollowupsMetadata"];
	constructor(ctx) {
		super(ctx, "nestedFollowupsDeletion");
	}
	capabilities() {
		const capability = probeSessionDeletionCapability(this.ctx);
		return capability.supported ? Object.freeze({
			supported: true,
			mode: capability.mode
		}) : Object.freeze({
			supported: false,
			reason: capability.reason
		});
	}
	async deleteBranch(request, visibleMessagesByBranch) {
		const cleanup = createSessionCleanupAdapter(this.ctx);
		if (cleanup === void 0) {
			const capability = probeSessionDeletionCapability(this.ctx);
			return deleteFailure("compatibility", capability.supported ? "Branch cleanup is unavailable." : capability.reason);
		}
		const repository = this.metadata.repository;
		const ownerBranch = repository.getBranchBySession(request.ownerSessionId);
		const tree = ownerBranch === void 0 ? repository.getTreeByRootSession(request.ownerSessionId) : repository.getTree(ownerBranch.treeId);
		if (tree === void 0) return deleteFailure("tree-mismatch", "the requested conversation does not own a follow-up tree");
		const target = repository.getBranch(request.branchId);
		if (target !== void 0 && target.treeId !== tree.treeId) return deleteFailure("tree-mismatch", "the requested branch belongs to another conversation tree");
		const coordinator = new CascadeDeleteCoordinator(repository, {
			mode: cleanup.mode,
			cancel: async (sessionId) => {
				const agent = this.ctx.agents.get(SessionId(sessionId));
				if (agent === void 0 || agent.status === "idle") return;
				agent.cancel({ kind: "user" });
				await agent.whenIdle();
			},
			cleanup: (sessionId) => cleanup.cleanup(sessionId)
		}, Date.now, () => {
			this.notify(tree.rootSessionId);
		});
		let result;
		try {
			result = await coordinator.delete(tree.treeId, request.branchId, visibleMessagesByBranch);
		} catch (error) {
			if (error instanceof BranchDeletionError && error.code === "cancel-failed") return deleteFailure("cancel-failed", error.message);
			throw error;
		}
		this.notify(tree.rootSessionId);
		if (result.status === "cleanup-pending") return deleteFailure("cleanup-pending", `The branch is hidden, but cleanup of Session '${result.failedSessionId}' failed: ${result.message}`);
		return Object.freeze({
			ok: true,
			value: Object.freeze({
				status: result.status,
				branchCount: result.branchCount,
				visibleMessageCount: result.visibleMessageCount,
				cleanupMode: result.cleanupMode
			})
		});
	}
	get metadata() {
		return this.ctx.nestedFollowupsMetadata;
	}
	notify(rootSessionId) {
		this.ctx.emit("nested-followups/change", rootSessionId);
	}
};
//#endregion
//#region src/host/domain.ts
/** Plugin-owned sidecar data. Session logs remain unchanged. */
const nestedFollowupsDomainSpec = defineDomain({
	name: "nested_followups",
	version: 0,
	tables: {
		trees: domainTable(treeRecordSchema),
		branches: domainTable(branchRecordSchema)
	}
});
//#endregion
//#region src/host/storage.ts
function freezeTree(record) {
	return Object.freeze(treeRecordSchema.parse(record));
}
function freezeBranch(record) {
	const parsed = branchRecordSchema.parse(record);
	if (parsed.anchorRange !== void 0) Object.freeze(parsed.anchorRange);
	return Object.freeze(parsed);
}
/** Typed repository over the plugin's two storage-domain tables. */
var TreeMetadataRepository = class {
	trees;
	branches;
	constructor(trees, branches) {
		this.trees = trees;
		this.branches = branches;
	}
	getTreeByRootSession(rootSessionId) {
		return this.trees.get(rootSessionId);
	}
	getTree(treeId) {
		for (const tree of this.trees.entries()) if (tree[1].treeId === treeId) return tree[1];
	}
	listTrees() {
		return Object.freeze([...this.trees.entries()].map((entry) => entry[1]).sort((left, right) => left.createdAt - right.createdAt || left.treeId.localeCompare(right.treeId)));
	}
	async putTree(record) {
		const next = freezeTree(record);
		const existingAtRoot = this.trees.get(next.rootSessionId);
		if (existingAtRoot !== void 0 && existingAtRoot.treeId !== next.treeId) throw new Error(`root session '${next.rootSessionId}' already owns another conversation tree`);
		const existingAtId = this.getTree(next.treeId);
		if (existingAtId !== void 0 && existingAtId.rootSessionId !== next.rootSessionId) throw new Error(`conversation tree '${next.treeId}' is already owned by another root session`);
		await this.trees.put(next.rootSessionId, next);
		return next;
	}
	getBranch(branchId) {
		return this.branches.get(branchId);
	}
	getBranchBySession(sessionId) {
		for (const entry of this.branches.entries()) if (entry[1].sessionId === sessionId) return entry[1];
	}
	getBranchByClientRequest(treeId, clientRequestId) {
		for (const entry of this.branches.entries()) if (entry[1].treeId === treeId && entry[1].clientRequestId === clientRequestId) return entry[1];
	}
	listBranches(treeId) {
		return Object.freeze([...this.branches.entries()].map((entry) => entry[1]).filter((branch) => branch.treeId === treeId).sort((left, right) => left.createdAt - right.createdAt || left.branchId.localeCompare(right.branchId)));
	}
	async putBranch(record) {
		const next = freezeBranch(record);
		if (this.getTree(next.treeId) === void 0) throw new Error(`conversation tree '${next.treeId}' does not exist`);
		if (next.parentBranchId === next.branchId) throw new Error(`branch '${next.branchId}' cannot be its own parent`);
		if (next.parentBranchId !== null) {
			const parent = this.branches.get(next.parentBranchId);
			if (parent === void 0 || parent.treeId !== next.treeId) throw new Error(`parent branch '${next.parentBranchId}' does not exist in tree '${next.treeId}'`);
			if (parent.sessionId !== next.parentSessionId) throw new Error(`branch '${next.branchId}' source session does not match its parent branch`);
		}
		const existingAtSession = this.getBranchBySession(next.sessionId);
		if (existingAtSession !== void 0 && existingAtSession.branchId !== next.branchId) throw new Error(`session '${next.sessionId}' already belongs to another branch`);
		const existingAtRequest = this.getBranchByClientRequest(next.treeId, next.clientRequestId);
		if (existingAtRequest !== void 0 && existingAtRequest.branchId !== next.branchId) throw new Error(`client request '${next.clientRequestId}' already created another branch`);
		const existing = this.branches.get(next.branchId);
		if (existing !== void 0 && (existing.treeId !== next.treeId || existing.sessionId !== next.sessionId)) throw new Error(`branch '${next.branchId}' cannot change tree or session identity`);
		await this.branches.put(next.branchId, next);
		return next;
	}
	nextSiblingOrdinal(treeId, parentBranchId, anchorSessionId, anchorMessageId) {
		let maximum = 0;
		for (const branch of this.listBranches(treeId)) if (branch.parentBranchId === parentBranchId && branch.anchorSessionId === anchorSessionId && branch.anchorMessageId === anchorMessageId) maximum = Math.max(maximum, branch.siblingOrdinal);
		return maximum + 1;
	}
	deleteBranchRecord(branchId) {
		return this.branches.delete(branchId);
	}
};
//#endregion
//#region src/host/metadata-service.ts
/** Lifecycle owner for the plugin's durable relationship metadata. */
var NestedFollowupsMetadataService = class extends Service {
	static inject = ["storageDomain"];
	currentRepository;
	constructor(ctx) {
		super(ctx, "nestedFollowupsMetadata");
	}
	async [Service.init]() {
		const domain = await this.ctx.storageDomain.open(nestedFollowupsDomainSpec);
		this.currentRepository = new TreeMetadataRepository(domain.table("trees"), domain.table("branches"));
		this.ctx.effect(() => async () => {
			this.currentRepository = void 0;
			await domain.close();
		}, "nested-followups.domain-close");
	}
	get repository() {
		if (this.currentRepository === void 0) throw new Error("nested follow-up metadata is not initialized");
		return this.currentRepository;
	}
};
//#endregion
//#region src/shared/labels.ts
/** Human-readable card address. It is never used as data identity. */
function displayLabelOf(node) {
	const prefix = node.role === "user" ? "Q" : "A";
	const path = node.branchPath.map((part) => part === 0 ? "?" : String(part)).join(".");
	if (node.branchId === null || node.localTurnIndex === 1) return `${prefix}${path}`;
	return `${prefix}${path} #${node.localTurnIndex}`;
}
//#endregion
//#region src/host/projection.ts
const SUMMARY_LIMIT = 180;
/**
* Defence in depth for the read-only execution guard.
*
* A branch is allowed to call read tools, and a denied mutation still logs its
* rejected call — neither is a violation. Only a mutating call that came back
* WITHOUT an error means the guard failed to hold, so the call is correlated
* with its result before anything is reported.
*/
function findSucceededWriteCall(events, fromSeq) {
	const attempted = /* @__PURE__ */ new Map();
	for (const event of events) {
		if (event.seq < fromSeq) continue;
		if (event.type === "tool/call" && !isBranchExecutableTool(event.data.name)) {
			attempted.set(String(event.data.callId), {
				name: event.data.name,
				seq: event.seq
			});
			continue;
		}
		if (event.type !== "tool/result") continue;
		const block = event.data.message.content[0];
		const pending = attempted.get(String(block.toolCallId));
		if (pending === void 0) continue;
		attempted.delete(String(block.toolCallId));
		if (block.isError !== true) return pending;
	}
}
function eventOrder(left, right) {
	return left.seq - right.seq;
}
function sourceText(content) {
	return content.filter((block) => block.type === "text").map((block) => block.text).join("\n\n");
}
function summarizeMessage(text, role) {
	const normalized = text.replace(/\s+/gu, " ").trim();
	const fallback = role === "user" ? "[Non-text question]" : "[Non-text response]";
	if (normalized.length === 0) return fallback;
	if (normalized.length <= SUMMARY_LIMIT) return normalized;
	return `${normalized.slice(0, 179)}…`;
}
function validateAnchorRange(text, range) {
	return range.start <= range.end && range.end <= text.length && text.slice(range.start, range.end) === range.text;
}
function nodeIdFor(sessionId, messageId) {
	return `${sessionId}:${messageId}`;
}
function messageKey(sessionId, messageId) {
	return `${sessionId}\u0000${messageId}`;
}
function turnState(turn, endings) {
	if (turn === void 0) return "streaming";
	const ending = endings.get(turn);
	if (ending === void 0) return "streaming";
	const kind = ending.data.reason.kind;
	return kind === "completed" || kind === "max-tokens" ? "complete" : "error";
}
/**
* Whether an event is a turn-deletion "tombstone": an empty-content
* `assistant/message` that entered the surface via a replacement. `dsh-turn-delete`
* deletes a turn by appending exactly such an event with `surfaceOp: { op:
* "replace" }` and `sourceEventSeqs` naming the shadowed surface nodes; the
* append-only log still keeps those nodes, so the tree projection must hide
* them to stay in sync with the conversation surface.
*/
function isTombstone(event) {
	return event.type === "assistant/message" && typeof event.surfaceOp === "object" && event.surfaceOp !== null && event.surfaceOp.op === "replace" && sourceText(event.data.message.content).trim().length === 0;
}
function visibleMessages(events, minimumSeq) {
	const ordered = [...events].sort(eventOrder);
	// Seq numbers hidden by a deletion tombstone: its own replacement copy plus
	// every original surface node it shadowed (`sourceEventSeqs`).
	const hidden = /* @__PURE__ */ new Set();
	for (const event of ordered) {
		if (!isTombstone(event)) continue;
		hidden.add(event.seq);
		if (Array.isArray(event.sourceEventSeqs)) for (const seq of event.sourceEventSeqs) hidden.add(seq);
	}
	const endings = /* @__PURE__ */ new Map();
	const turnAtUserEvent = /* @__PURE__ */ new Map();
	const completedSteps = /* @__PURE__ */ new Set();
	const streamingSteps = /* @__PURE__ */ new Map();
	let currentTurn;
	for (const event of ordered) {
		if (event.type === "turn/start") currentTurn = event.data.turn;
		if (event.type === "user/message" && currentTurn !== void 0) turnAtUserEvent.set(event.seq, currentTurn);
		if (event.type === "turn/end") {
			endings.set(event.data.turn, event);
			if (currentTurn === event.data.turn) currentTurn = void 0;
		}
		if (event.type === "assistant/message") completedSteps.add(`${event.data.turn}:${event.data.step}`);
		if (event.type === "step/start") streamingSteps.set(`${event.data.turn}:${event.data.step}`, {
			turn: event.data.turn,
			step: event.data.step,
			seq: event.seq,
			time: event.time,
			chunks: 0,
			assembler: new BlockAssembler()
		});
		if (event.type === "assistant/chunk") {
			const key = `${event.data.turn}:${event.data.step}`;
			const current = streamingSteps.get(key) ?? {
				turn: event.data.turn,
				step: event.data.step,
				seq: event.seq,
				time: event.time,
				chunks: 0,
				assembler: new BlockAssembler()
			};
			try {
				current.assembler.push(event.data.chunk);
			} catch {}
			current.chunks += 1;
			streamingSteps.set(key, current);
		}
	}
	const finalSurfaceByTurn = /* @__PURE__ */ new Map();
	for (const event of ordered) {
		if (event.type === "assistant/message" || event.type === "tool/result") {
			const ending = endings.get(event.data.turn);
			if (ending !== void 0 && event.seq < ending.seq) finalSurfaceByTurn.set(event.data.turn, event);
			continue;
		}
		if (event.type === "user/message") {
			const turn = turnAtUserEvent.get(event.seq);
			const ending = turn === void 0 ? void 0 : endings.get(turn);
			if (turn !== void 0 && ending !== void 0 && event.seq < ending.seq) finalSurfaceByTurn.set(turn, event);
		}
	}
	const branchTargets = /* @__PURE__ */ new Map();
	for (const [turn, event] of finalSurfaceByTurn) {
		if (event.type !== "assistant/message") continue;
		if (sourceText(event.data.message.content).trim().length === 0) continue;
		branchTargets.set(turn, {
			messageId: String(event.data.message.id),
			seq: event.seq
		});
	}
	const messages = [];
	for (const event of ordered) {
		if (event.seq < minimumSeq) continue;
		if (event.type === "user/message") {
			if (event.data.source.kind !== "user") continue;
			if (hidden.has(event.seq)) continue;
			messages.push({
				role: "user",
				messageId: String(event.data.id),
				turn: turnAtUserEvent.get(event.seq),
				seq: event.seq,
				time: event.time,
				text: sourceText(event.data.content),
				state: "complete"
			});
			continue;
		}
		if (event.type === "assistant/message") {
			if (hidden.has(event.seq)) continue;
			const branchTarget = branchTargets.get(event.data.turn);
			messages.push({
				role: "assistant",
				messageId: String(event.data.message.id),
				turn: event.data.turn,
				seq: event.seq,
				time: event.time,
				text: sourceText(event.data.message.content),
				state: turnState(event.data.turn, endings),
				...branchTarget === void 0 ? {} : {
					branchTargetMessageId: branchTarget.messageId,
					branchTargetSeq: branchTarget.seq
				}
			});
		}
	}
	for (const [key, partial] of streamingSteps) {
		if (completedSteps.has(key) || partial.seq < minimumSeq) continue;
		let text = "";
		try {
			text = sourceText(partial.assembler.blocks());
		} catch {}
		messages.push({
			role: "assistant",
			messageId: `stream-${partial.turn}-${partial.step}`,
			turn: partial.turn,
			seq: partial.seq,
			time: partial.time,
			text,
			state: endings.has(partial.turn) ? "error" : partial.chunks === 0 ? "queued" : "streaming"
		});
	}
	messages.sort((left, right) => left.seq - right.seq);
	return messages;
}
function nodesForSession(treeId, branchId, branchPath, log, minimumSeq) {
	const messages = visibleMessages(log.events, minimumSeq);
	const localTurns = /* @__PURE__ */ new Map();
	let nextLocalTurn = 1;
	for (const message of messages) if (message.turn !== void 0 && !localTurns.has(message.turn)) localTurns.set(message.turn, nextLocalTurn++);
	return messages.map((message, index) => {
		const localTurnIndex = message.turn === void 0 ? Math.max(1, index + 1) : localTurns.get(message.turn) ?? Math.max(1, index + 1);
		const path = branchId === null ? [localTurnIndex] : [...branchPath];
		return {
			nodeId: nodeIdFor(log.sessionId, message.messageId),
			treeId,
			branchId,
			sessionId: log.sessionId,
			messageId: message.messageId,
			seq: message.seq,
			role: message.role,
			...message.turn === void 0 ? {} : { turnId: `${log.sessionId}:${message.turn}` },
			branchPath: Object.freeze(path),
			localTurnIndex,
			time: message.time,
			text: message.text,
			summary: message.text.length === 0 ? "" : summarizeMessage(message.text, message.role),
			state: message.state,
			...message.branchTargetMessageId === void 0 || message.branchTargetSeq === void 0 ? {} : {
				branchTargetMessageId: message.branchTargetMessageId,
				branchTargetSeq: message.branchTargetSeq
			}
		};
	});
}
function sequenceEdges(nodes) {
	const edges = [];
	for (let index = 1; index < nodes.length; index++) {
		const source = nodes[index - 1];
		const target = nodes[index];
		if (source === void 0 || target === void 0) continue;
		edges.push({
			edgeId: `sequence:${source.nodeId}:${target.nodeId}`,
			sourceNodeId: source.nodeId,
			targetNodeId: target.nodeId,
			kind: "sequence"
		});
	}
	return edges;
}
/**
* Whether a branch carries a deletion mark of its own.
*
* Cascade deletion marks a whole subtree before it clears any record, so this
* also identifies every descendant of a branch being deleted.
*/
function isDirectlyDeleted(branch) {
	return branch.status === "deleted" || branch.deletedAt !== void 0;
}
/** Build the de-duplicated message tree without changing any session log. */
function projectConversationTree(tree, branchRecords, sessionLogs) {
	const diagnostics = [];
	const nodes = [];
	const edges = [];
	const projections = /* @__PURE__ */ new Map();
	const nodesByMessage = /* @__PURE__ */ new Map();
	const records = new Map(branchRecords.filter((branch) => branch.treeId === tree.treeId).map((branch) => [branch.branchId, branch]));
	const deletionMemo = /* @__PURE__ */ new Map();
	const deletedThroughAncestor = (branch, visiting = /* @__PURE__ */ new Set()) => {
		const memo = deletionMemo.get(branch.branchId);
		if (memo !== void 0) return memo;
		if (isDirectlyDeleted(branch)) {
			deletionMemo.set(branch.branchId, true);
			return true;
		}
		if (branch.parentBranchId === null) {
			deletionMemo.set(branch.branchId, false);
			return false;
		}
		if (visiting.has(branch.branchId)) return false;
		const parent = records.get(branch.parentBranchId);
		if (parent === void 0) return false;
		visiting.add(branch.branchId);
		const result = deletedThroughAncestor(parent, visiting);
		visiting.delete(branch.branchId);
		deletionMemo.set(branch.branchId, result);
		return result;
	};
	const rootLog = sessionLogs.get(tree.rootSessionId);
	if (rootLog === void 0) diagnostics.push({
		code: "root-session-missing",
		sessionId: tree.rootSessionId,
		message: `root session '${tree.rootSessionId}' is unavailable`
	});
	else {
		const rootNodes = nodesForSession(tree.treeId, null, [], rootLog, 0);
		nodes.push(...rootNodes);
		edges.push(...sequenceEdges(rootNodes));
		for (const node of rootNodes) nodesByMessage.set(messageKey(node.sessionId, node.messageId), node);
	}
	const building = /* @__PURE__ */ new Set();
	const buildBranch = (branch) => {
		if (deletedThroughAncestor(branch)) return void 0;
		const existing = projections.get(branch.branchId);
		if (existing !== void 0) return existing;
		if (building.has(branch.branchId)) {
			diagnostics.push({
				code: "branch-cycle",
				branchId: branch.branchId,
				sessionId: branch.sessionId,
				message: `branch '${branch.branchId}' participates in a parent cycle`
			});
			return;
		}
		building.add(branch.branchId);
		let parentProjection;
		if (branch.parentBranchId !== null) {
			const parent = records.get(branch.parentBranchId);
			if (parent === void 0) diagnostics.push({
				code: "branch-parent-missing",
				branchId: branch.branchId,
				sessionId: branch.sessionId,
				message: `parent branch '${branch.parentBranchId}' is unavailable`
			});
			else parentProjection = buildBranch(parent);
		}
		const anchorNode = nodesByMessage.get(messageKey(branch.anchorSessionId, branch.anchorMessageId));
		if (anchorNode === void 0) diagnostics.push({
			code: "anchor-missing",
			branchId: branch.branchId,
			sessionId: branch.anchorSessionId,
			message: `anchor message '${branch.anchorMessageId}' is unavailable`
		});
		const pathPrefix = branch.parentBranchId === null ? [anchorNode?.localTurnIndex ?? 0] : [...parentProjection?.branchPath ?? [0]];
		const branchPath = Object.freeze([...pathPrefix, branch.siblingOrdinal]);
		const log = sessionLogs.get(branch.sessionId);
		let branchNodes = [];
		if (log === void 0) diagnostics.push({
			code: "branch-session-missing",
			branchId: branch.branchId,
			sessionId: branch.sessionId,
			message: `branch session '${branch.sessionId}' is unavailable`
		});
		else {
			if (log.seedLength !== void 0 && log.seedLength !== branch.seedLength) diagnostics.push({
				code: "seed-length-mismatch",
				branchId: branch.branchId,
				sessionId: branch.sessionId,
				message: `branch metadata seed length ${branch.seedLength} does not match session header ${log.seedLength}`
			});
			// [patch: dsh-architect] full-permission branches may write files, so the
			// original "escaped write" diagnostic is intentionally disabled instead of
			// flagging every architect sub-task's file writes as guard failures.
			branchNodes = nodesForSession(tree.treeId, branch.branchId, branchPath, log, branch.seedLength);
			const firstQuestion = branchNodes[0];
			if (firstQuestion?.role === "user" && branch.anchorRange !== void 0) {
				const visibleQuestion = extractAnchoredQuestion(firstQuestion.text, branch.anchorRange);
				if (visibleQuestion !== firstQuestion.text) branchNodes[0] = {
					...firstQuestion,
					text: visibleQuestion,
					summary: summarizeMessage(visibleQuestion, "user")
				};
			}
			nodes.push(...branchNodes);
			edges.push(...sequenceEdges(branchNodes));
			for (const node of branchNodes) nodesByMessage.set(messageKey(node.sessionId, node.messageId), node);
			const first = branchNodes[0];
			if (anchorNode !== void 0 && first !== void 0) edges.push({
				edgeId: `branch:${anchorNode.nodeId}:${first.nodeId}`,
				sourceNodeId: anchorNode.nodeId,
				targetNodeId: first.nodeId,
				kind: "branch"
			});
		}
		let anchorStatus = anchorNode === void 0 ? "missing" : "message";
		if (anchorNode !== void 0 && branch.anchorRange !== void 0) {
			if (validateAnchorRange(anchorNode.text, branch.anchorRange)) anchorStatus = "range-valid";
			else {
				anchorStatus = "range-invalid";
				diagnostics.push({
					code: "anchor-range-invalid",
					branchId: branch.branchId,
					sessionId: branch.anchorSessionId,
					message: `text range for branch '${branch.branchId}' no longer matches its anchor message`
				});
			}
		}
		const projection = {
			record: branch,
			branchPath,
			nodeIds: Object.freeze(branchNodes.map((node) => node.nodeId)),
			...anchorNode === void 0 ? {} : { anchorNodeId: anchorNode.nodeId },
			anchorStatus
		};
		projections.set(branch.branchId, projection);
		building.delete(branch.branchId);
		return projection;
	};
	const orderedRecords = [...records.values()].sort((left, right) => left.createdAt - right.createdAt || left.branchId.localeCompare(right.branchId));
	for (const branch of orderedRecords) buildBranch(branch);
	return Object.freeze({
		tree,
		nodes: Object.freeze(nodes),
		edges: Object.freeze(edges),
		branches: Object.freeze(orderedRecords.map((branch) => projections.get(branch.branchId)).filter((branch) => branch !== void 0)),
		diagnostics: Object.freeze(diagnostics)
	});
}
//#endregion
//#region src/host/tree-service.ts
const WATCH_TIMEOUT_MS = 15e3;
const STREAM_TOUCH_INTERVAL_MS = 50;
function success(value) {
	return Object.freeze({
		ok: true,
		value
	});
}
function sessionNotFound(sessionId) {
	return Object.freeze({
		ok: false,
		error: Object.freeze({
			code: "session-not-found",
			sessionId
		})
	});
}
function mutationUnavailable() {
	return Object.freeze({
		ok: false,
		error: Object.freeze({
			code: "compatibility",
			message: "Branch creation is unavailable in this DSH composition."
		})
	});
}
function deletionUnavailable(message = "Branch cleanup is unavailable in this DSH composition.") {
	return Object.freeze({
		ok: false,
		error: Object.freeze({
			code: "compatibility",
			message
		})
	});
}
function syntheticTree(header) {
	return Object.freeze({
		treeId: String(header.id),
		rootSessionId: String(header.id),
		version: 1,
		createdAt: header.createdAt,
		updatedAt: header.createdAt
	});
}
function snapshotHeaderMap(snapshots) {
	return new Map(snapshots.map((snapshot) => [String(snapshot.header.id), snapshot.header]));
}
/** Host Remote for complete tree reads and event-driven long polling. */
var NestedFollowupsService = class extends TypertRemoteService {
	static inject = [
		"nestedFollowupsMetadata",
		"sessionPersistence",
		"sessions"
	];
	revisions = /* @__PURE__ */ new Map();
	waiters = /* @__PURE__ */ new Map();
	pendingStreamTouches = /* @__PURE__ */ new Map();
	disposed = false;
	questionQueue = new BranchQuestionQueue();
	constructor(ctx) {
		super(ctx, "nestedFollowups");
		ctx.on("session/event", (session, event) => {
			this.onSessionEvent(String(session.id), event);
		}, { global: true });
		ctx.on("nested-followups/change", (rootSessionId) => {
			this.touchRoot(rootSessionId);
		});
		ctx.effect(() => () => {
			this.disposed = true;
			this.questionQueue.dispose(new Error("dsh-tree-session was disposed before the human answered branch_question"));
			for (const listeners of this.waiters.values()) for (const listener of listeners) listener(false);
			this.waiters.clear();
			for (const timer of this.pendingStreamTouches.values()) clearTimeout(timer);
			this.pendingStreamTouches.clear();
		}, "nested-followups.tree-watch");
	}
	/** Notify active readers after a metadata or Session-log change. */
	touchRoot(rootSessionId) {
		const current = this.revisions.get(rootSessionId) ?? 0;
		const next = current === Number.MAX_SAFE_INTEGER ? 0 : current + 1;
		this.revisions.set(rootSessionId, next);
		const listeners = this.waiters.get(rootSessionId);
		if (listeners === void 0) return;
		this.waiters.delete(rootSessionId);
		for (const listener of listeners) listener(true);
	}
	onSessionEvent(sessionId, event) {
		const rootSessionId = this.rootSessionIdFor(sessionId);
		if (event.type !== "assistant/chunk") {
			const pending = this.pendingStreamTouches.get(rootSessionId);
			if (pending !== void 0) {
				clearTimeout(pending);
				this.pendingStreamTouches.delete(rootSessionId);
			}
			this.touchRoot(rootSessionId);
			return;
		}
		if (this.pendingStreamTouches.has(rootSessionId)) return;
		const timer = setTimeout(() => {
			this.pendingStreamTouches.delete(rootSessionId);
			if (!this.disposed) this.touchRoot(rootSessionId);
		}, STREAM_TOUCH_INTERVAL_MS);
		this.pendingStreamTouches.set(rootSessionId, timer);
	}
	/** Read a complete, de-duplicated projection without attaching cold Agents. */
	async readTree(request) {
		const ownership = this.resolveOwnership(request.sessionId);
		const persistedHeaders = snapshotHeaderMap(await this.ctx.sessionPersistence.listSnapshots());
		const requestedHeader = this.headerFor(request.sessionId, persistedHeaders);
		if (requestedHeader === void 0) return sessionNotFound(request.sessionId);
		const tree = ownership.tree ?? syntheticTree(requestedHeader);
		const revision = this.revisions.get(ownership.rootSessionId) ?? 0;
		const branches = ownership.tree === void 0 ? Object.freeze([]) : this.metadata.repository.listBranches(tree.treeId);
		const logs = /* @__PURE__ */ new Map();
		const rootLog = await this.readLog(ownership.rootSessionId, 0, persistedHeaders);
		if (rootLog !== void 0) logs.set(ownership.rootSessionId, rootLog);
		await Promise.all(branches.map(async (branch) => {
			if (isDirectlyDeleted(branch)) return;
			const log = await this.readLog(branch.sessionId, branch.seedLength, persistedHeaders);
			if (log !== void 0) logs.set(branch.sessionId, log);
		}));
		const mutationCapabilities = this.branches?.capabilities() ?? Object.freeze({
			askFollowUp: false,
			continueBranch: false,
			nativeBranchContinuation: false,
			reason: "The branch mutation service is unavailable."
		});
		const deletion = this.deletion?.capabilities() ?? Object.freeze({
			supported: false,
			reason: "The branch deletion service is unavailable."
		});
		return success(Object.freeze({
			rootSessionId: ownership.rootSessionId,
			revision,
			capabilities: Object.freeze({
				...mutationCapabilities,
				deletion
			}),
			projection: projectConversationTree(tree, branches, logs),
			awaiting: this.awaitingView(ownership.rootSessionId)
		}));
	}
	/** Derive the awaiting view: the sessionIds of agents waiting on answers. */
	awaitingView(rootSessionId) {
		const queue = this.questionQueue;
		if (queue === void 0) return Object.freeze({ sessionIds: Object.freeze([]), head: null });
		const pending = queue.list().filter((entry) => entry.rootSessionId === rootSessionId);
		return Object.freeze({
			sessionIds: Object.freeze([...new Set(pending.map((entry) => entry.sessionId))]),
			...pending.length > 0 ? { head: this.questionView(pending[0]) } : { head: null }
		});
	}
	/** Wait for one revision, returning no projection on an idle timeout. */
	async watchTree(request) {
		const rootSessionId = this.rootSessionIdFor(request.sessionId);
		let revision = this.revisions.get(rootSessionId) ?? 0;
		if (request.afterRevision !== revision) {
			const read = await this.readTree(request);
			return read.ok ? success({
				changed: true,
				snapshot: read.value
			}) : read;
		}
		const changed = await this.waitForRevision(rootSessionId);
		revision = this.revisions.get(rootSessionId) ?? 0;
		if (!changed || this.disposed) return success({
			changed: false,
			revision
		});
		const read = await this.readTree(request);
		return read.ok ? success({
			changed: true,
			snapshot: read.value
		}) : read;
	}
	/** Create a new child branch to the right of one safe assistant boundary. */
	createBranch(request) {
		return Promise.resolve(this.branches?.createBranch(request) ?? mutationUnavailable());
	}
	/** Append one ordinary turn to the bottom of an existing branch. */
	continueBranch(request) {
		return Promise.resolve(this.branches?.continueBranch(request) ?? mutationUnavailable());
	}
	/** Delete one complete branch subtree using the advertised cleanup mode. */
	async deleteBranch(request) {
		const deletion = this.deletion;
		if (deletion === void 0) return deletionUnavailable();
		const read = await this.readTree({ sessionId: request.ownerSessionId });
		if (!read.ok) return Object.freeze({
			ok: false,
			error: Object.freeze({
				code: "tree-mismatch",
				message: `session '${request.ownerSessionId}' does not own an available conversation tree`
			})
		});
		const visibleMessagesByBranch = /* @__PURE__ */ new Map();
		for (const node of read.value.projection.nodes) {
			if (node.branchId === null) continue;
			visibleMessagesByBranch.set(node.branchId, (visibleMessagesByBranch.get(node.branchId) ?? 0) + 1);
		}
		return deletion.deleteBranch(request, visibleMessagesByBranch);
	}
	/** Serialize a queue entry to plain JSON for the Client question card. */
	questionView(entry) {
		return Object.freeze({
			questionId: entry.questionId,
			rootSessionId: entry.rootSessionId,
			sessionId: entry.sessionId,
			...entry.branchId === null ? { branchId: null } : { branchId: entry.branchId },
			question: entry.question,
			...entry.header !== void 0 ? { header: entry.header } : {},
			...(entry.options ?? []).length > 0 ? { options: entry.options } : {},
			...entry.multiSelect === true ? { multiSelect: true } : {},
			status: entry.status,
			createdAt: entry.createdAt
		});
	}
	/** List every pending branch question (oldest first) for this session's tree. */
	pendingQuestions(request) {
		const queue = this.questionQueue;
		if (queue === void 0) return Object.freeze({ ok: true, value: Object.freeze({ questions: Object.freeze([]) }) });
		const rootSessionId = this.rootSessionIdFor(request.sessionId);
		const questions = queue.list().filter((entry) => entry.rootSessionId === rootSessionId).map((entry) => this.questionView(entry));
		return Object.freeze({ ok: true, value: Object.freeze({ questions: Object.freeze(questions) }) });
	}
	/** Answer the head question of this session's tree, waking its asking agent. */
	answerQuestion(request) {
		const queue = this.questionQueue;
		if (queue === void 0) return Object.freeze({ ok: false, error: Object.freeze({ code: "branch-question-unavailable", message: "branch question queue is unavailable" }) });
		const head = queue.head();
		if (head === void 0) return Object.freeze({ ok: false, error: Object.freeze({ code: "no-pending-question", message: "no pending branch question" }) });
		if (head.questionId !== request.questionId) return Object.freeze({ ok: false, error: Object.freeze({ code: "not-head-question", message: "only the head branch question may be answered" }) });
		try {
			const entry = queue.answer(request.questionId, request.answer);
			this.touchRoot(entry.rootSessionId);
			return Object.freeze({ ok: true, value: this.questionView(entry) });
		} catch (error) {
			return Object.freeze({ ok: false, error: Object.freeze({ code: "answer-failed", message: error instanceof Error ? error.message : String(error) }) });
		}
	}
	get metadata() {
		return this.ctx.nestedFollowupsMetadata;
	}
	get branches() {
		return this.ctx.get("nestedFollowupsBranches");
	}
	get deletion() {
		return this.ctx.get("nestedFollowupsDeletion");
	}
	resolveOwnership(sessionId) {
		const branch = this.metadata.repository.getBranchBySession(sessionId);
		if (branch !== void 0) {
			const tree = this.metadata.repository.getTree(branch.treeId);
			if (tree !== void 0) return {
				rootSessionId: tree.rootSessionId,
				tree
			};
		}
		const tree = this.metadata.repository.getTreeByRootSession(sessionId);
		return {
			rootSessionId: tree?.rootSessionId ?? sessionId,
			tree
		};
	}
	rootSessionIdFor(sessionId) {
		return this.resolveOwnership(sessionId).rootSessionId;
	}
	liveSession(sessionId) {
		return this.ctx.sessions.get(sessionId);
	}
	headerFor(sessionId, persistedHeaders) {
		return this.liveSession(sessionId)?.header ?? persistedHeaders.get(sessionId);
	}
	async readLog(sessionId, fromSeq, persistedHeaders) {
		const live = this.liveSession(sessionId);
		if (live !== void 0) return {
			sessionId,
			events: live.snapshotEvents().filter((event) => event.seq >= fromSeq),
			...live.inheritedEventCount === void 0 ? {} : { seedLength: live.inheritedEventCount }
		};
		if (!persistedHeaders.has(sessionId)) return void 0;
		const stored = await this.ctx.sessionPersistence.readFrom(sessionId, fromSeq);
		return {
			sessionId,
			events: stored.events,
			...stored.inheritedEventCount === void 0 ? {} : { seedLength: stored.inheritedEventCount }
		};
	}
	waitForRevision(rootSessionId) {
		if (this.disposed) return Promise.resolve(false);
		return new Promise((resolve) => {
			let settled = false;
			const listeners = this.waiters.get(rootSessionId) ?? /* @__PURE__ */ new Set();
			const finish = (changed) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				listeners.delete(finish);
				if (listeners.size === 0 && this.waiters.get(rootSessionId) === listeners) this.waiters.delete(rootSessionId);
				resolve(changed);
			};
			const timer = setTimeout(() => {
				finish(false);
			}, WATCH_TIMEOUT_MS);
			listeners.add(finish);
			this.waiters.set(rootSessionId, listeners);
		});
	}
};
//#endregion
//#region src/architect.ts
// [patch: dsh-architect] Architect workflow prompt + command.
// The conversation is a TREE. Decomposition is done by `branch_fork` (defined
// further below), which forks this conversation into a branch that runs IN
// PARALLEL and returns immediately; the branch's result comes back later
// through `branch_report`. The legacy `architect_fork` (blocking, summary
// scraped from the child's tail) is retained for rollback only and is no
// longer referenced by this prompt or by the /architect command.
const ARCHITECT_FORK_TOOL = "architect_fork";
const ARCHITECT_SECTION_NAME = "architect:workflow";
const ARCHITECT_SECTION_TEXT = [
	"You are operating in the `architect` tree workflow: the conversation is a TREE, not a flat linear transcript. The planning document is NOT written to any file — each agent keeps its own plan inside its own context (the KV-cache prefix), and forked branches inherit that plan through the fork seed.",
	"",
	"THE TWO TOOLS:",
	"- `branch_fork(prompt, label?)` opens a new branch of this conversation that works on one subtask IN PARALLEL, and returns immediately. It does NOT return the branch's result.",
	"- `branch_report(summary, status?)` is how a BRANCH hands its result back to the parent that forked it. The parent receives it later as an ordinary message.",
	"Never use `subagent_fork`, `subagent`, or the legacy `architect_fork` for decomposition — `branch_fork` is the only decomposition tool.",
	"",
	"IF YOU ARE A BRANCH (your first message began with a `[BRANCH ...]` header):",
	"1. Do the work assigned to you FIRST. Do not re-run the parent's planning steps, and do not read the architect instructions in your inherited history as if they were addressed to you — the parent already planned; your job is execution.",
	"2. Only if YOUR task is still genuinely too large: design the subtask split, present it to the human, and get explicit approval with `branch_question` BEFORE calling `branch_fork`. Never fork without that approval.",
	"3. ALWAYS finish by calling `branch_report`. Whether you completed the task, partly completed it, or failed, and whether or not you forked further — the parent has no other way to learn your result. A branch that ends without `branch_report` has effectively done nothing.",
	"",
	"IF YOU ARE THE ROOT (you received an architect request or the /architect command):",
	"1. FIRST output your architecture reasoning: the modules, their dependencies, and which parts are serial vs parallel.",
	"2. BEFORE committing to a plan, ask the human the clarifying questions that determine direction (tech choice, scope, naming, tradeoffs). Do not silently assume. Ask with `branch_question`; your turn pauses until the human answers and the answer returns as an ordinary tool result.",
	"3. When the work warrants splitting, present the FULL proposed subtask list (each marked serial/parallel) and WAIT for the human's confirmation. Never open a branch before a positive answer.",
	"4. Only after confirmation, decompose with `branch_fork`.",
	"5. When a `[BRANCH REPORT ...]` message arrives, treat it as that branch's deliverable: integrate it, then decide the next branch or produce the final answer. Do not re-fork work a branch has already reported.",
	"",
	"Only a task that is genuinely one trivial step may be done inline; anything else must go through plan → ask → confirm → branch.",
	"",
	"Branching execution: by default run branches one at a time (serial) — fork one, then continue your own work or wait for its `branch_report` before deciding the next branch or the merge. Fork several at once only when the subtasks are genuinely independent and the human approved parallel execution."
].join("\n");

function registerArchitectPrompt(ctx) {
	const systemPrompt = ctx.get("systemPrompt");
	if (systemPrompt === void 0) {
		console.log("[architect:diag] systemPrompt service NOT available — architect:workflow section NOT injected");
		return;
	}
	try {
		const dispose = systemPrompt.section({
			name: ARCHITECT_SECTION_NAME,
			order: 65000,
			text: ARCHITECT_SECTION_TEXT
		});
	} catch (error) {
		console.log("[architect:diag] architect:workflow section registration FAILED: " + (error instanceof Error ? error.message : String(error)));
	}
}

const ARCHITECT_COMMAND = "architect";
function registerArchitectCommand(ctx) {
	ctx.inject(["commands"], (commandCtx) => {
		commandCtx.commands.register({
			name: ARCHITECT_COMMAND,
			description: "Start an architect tree-workflow plan for a task: reason, ask via branch_question, confirm, then decompose with branch_fork (the plan stays in context, not in a file)",
			input: {
				hint: "<task>",
				images: false
			},
			handler: ({ agent, rawInput }) => {
				const task = rawInput.trim();
				if (task.length === 0) return {
					kind: "error",
					text: "/architect needs a task, e.g. `/architect build a todo app`"
				};
				agent.steer(createUserMessage({
					content: [{
						type: "text",
						text: [
							"Architect request. Follow these steps IN ORDER, starting now — do NOT jump to writing code:",
							"",
							"1. Output your architecture reasoning: modules, their dependencies, and which parts are serial vs parallel.",
							"2. Ask the human the clarifying questions that determine the direction (tech choice, scope, naming, tradeoffs). Do not assume. Use the branch_question tool — it pauses your turn until the human answers.",
							"3. Present the proposed subtask list (each marked serial/parallel) and WAIT for the human's confirmation.",
							"4. Only after confirmation, decompose with the branch_fork tool — one branch at a time, serially.",
							"   branch_fork returns immediately and does NOT give you the branch's result. That arrives later as an ordinary message that begins with `[BRANCH REPORT ...]`.",
							"5. When a BRANCH REPORT arrives, treat it as that branch's deliverable: integrate it, then decide the next branch or write the final answer. Do not re-fork work a branch has already reported.",
							"",
							"Only if the task is truly one trivial step may you skip branching; anything else must go through the steps above.",
							"",
							"Task:",
							task
						].join("\n")
					}],
					source: { kind: "user" }
				}));
				return {
					kind: "success",
					text: "Architect planning started. The plan stays in context (KV cache), not in a file. Branches are opened with branch_fork and report back with branch_report."
				};
			}
		});
	});
}

function findLatestAnchor(events) {
	// The latest completed assistant message is the fork point (the message that
	// just produced the "split" decision). Walk backwards for the most recent
	// assistant message whose turn has a `turn/end`.
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (event.type !== "assistant/message") continue;
		const turn = event.data.turn;
		const ended = events.some((e) => e.type === "turn/end" && e.data.turn === turn && e.seq > event.seq);
		if (!ended) continue;
		return event;
	}
	return void 0;
}

function registerArchitectTool(ctx) {
	const tools = ctx.get("tools");
	if (tools === void 0) return;
	const branchesService = () => ctx.get("nestedFollowupsBranches");
	tools.register(defineTool({
		name: ARCHITECT_FORK_TOOL,
		description: "[LEGACY — prefer branch_fork] Open a new branch in the conversation tree to work on one subtask, then BLOCK until it finishes and return its summary. Unlike branch_fork this waits for the branch, so it stalls your own progress. Do not use it for decomposition in the architect workflow; use branch_fork instead.",
		parameters: {
			task: {
				type: "string",
				required: true,
				description: "What the subtask branch should do. Be specific and self-contained; the branch inherits this conversation's history."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					summary: { type: "string" },
					branchId: { type: "string" },
					status: { type: "string" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: typeof value.summary === "string" && value.summary.length > 0 ? value.summary : "(branch produced no textual summary)"
			}]
		},
		async execute(args, exec) {
			const parent = exec.agent;
			if (parent === void 0) throw new Error(`${ARCHITECT_FORK_TOOL} requires a calling agent`);
			const branches = branchesService();
			if (branches === void 0) throw new Error("branch service is unavailable");
			const task = typeof args.task === "string" ? args.task.trim() : "";
			if (task.length === 0) throw new Error(`${ARCHITECT_FORK_TOOL} requires a non-empty task`);
			const events = parent.session.snapshotEvents();
			// Walk backwards for the most recent assistant message whose turn has
			// a completed end AND which resolveBranchBoundary accepts as a safe
			// seed. A turn that ends in a tool call or a tool result has no
			// finalized visible-text assistant tail, so skip it and fall back to
			// an earlier completed turn instead of failing the whole fork.
			let boundary;
			for (let i = events.length - 1; i >= 0; i--) {
				const event = events[i];
				if (event.type !== "assistant/message") continue;
				const turn = event.data.turn;
				const ended = events.some((e) => e.type === "turn/end" && e.data.turn === turn && e.seq > event.seq);
				if (!ended) continue;
				if (!hasVisibleText(event.data.message.content)) continue;
				try {
					boundary = resolveBranchBoundary(events, String(event.data.message.id));
					break;
				} catch (error) {
					continue;
				}
			}
			if (boundary === void 0) throw new Error("no completed assistant message is available to branch from");
			const anchor = {
				sessionId: String(parent.session.id),
				messageId: boundary.anchorMessageId,
				seq: boundary.anchorSeq
			};
			const ownerSessionId = String(parent.session.id);
			const clientRequestId = `architect-${randomUUID()}`;
			const created = await branches.createBranch({
				ownerSessionId,
				anchor,
				question: task,
				clientRequestId
			});
			if (created === void 0 || created.ok === false) {
				const reason = created?.error?.message ?? "unknown";
				throw new Error(`branch creation failed: ${reason}`);
			}
			const sessionId = created.value?.sessionId;
			if (typeof sessionId !== "string") throw new Error("branch created without a session id");
			// [patch: architect-wait] Synchronous collection: wait for the child
			// agent to settle.
			//
			// The original implementation only awaited `whenIdle()` when
			// `agents.get(sessionId)` happened to return the live child. That
			// registry lookup is not guaranteed for a fork-seeded, subagent-origin
			// child, and the guard silently skipped the wait: the tool then read
			// the child's log while it was still empty and returned an empty
			// summary. The fork appeared to work while the parent received nothing.
			//
			// Wait on the child's own log instead — the Session is the durable
			// source of truth and does not depend on any registry. `whenIdle()`
			// remains the primary signal when the child IS live; the log watch is
			// the fallback that also covers the missing-agent case.
			const childSession = ctx.get("sessions")?.get(sessionId);
			const childAgent = ctx.get("agents")?.get(sessionId);
			if (childAgent !== void 0 && typeof childAgent.whenIdle === "function") {
				await childAgent.whenIdle();
			}
			// Events inherited through the fork seed already contain `turn/end`
			// records, so "any turn/end exists" would match immediately. Only a
			// turn that ends ABOVE the inherited watermark belongs to this branch.
			const inheritedCount = typeof childSession?.inheritedEventCount === "number" ? childSession.inheritedEventCount : 0;
			const ownTurnEnded = () => {
				const session = ctx.get("sessions")?.get(sessionId);
				if (session === void 0) return true;
				const events = session.snapshotEvents();
				return events.some((event) => event.type === "turn/end" && event.seq >= inheritedCount);
			};
			if (childSession !== void 0 && !ownTurnEnded()) {
				const deadline = Date.now() + 1800000;
				while (Date.now() < deadline) {
					await new Promise((resolve) => setTimeout(resolve, 250));
					if (ownTurnEnded()) break;
				}
			}
			const childEvents = ctx.get("sessions")?.get(sessionId)?.snapshotEvents() ?? [];
			const summaryEvent = [...childEvents].reverse().find((e) => e.type === "assistant/message");
			const summary = summaryEvent === void 0 ? "" : messageText(summaryEvent.data.message.content);
			return {
				summary,
				branchId: created.value?.branchId ?? "",
				status: settledStatus(childEvents)
			};
		}
	}));
}
// [patch: dsh-architect] `branch_fork` — the model-driven, NON-BLOCKING fork.
//
// Replaces the blocking `architect_fork` scrape as the primary decomposition
// path. One call does three things and returns immediately:
//   1. opens a real conversation-tree branch (the same createBranch the Tree
//      View "new branch" control uses), seeded with this conversation;
//   2. prepends a BRANCH HEADER to the prompt that tells the child WHERE it is
//      and WHAT it is (position + role), so the child never has to guess;
//   3. submits the prompt via the existing `followup` path, which wakes the
//      child's driver, and returns its ids without awaiting the child.
//
// The parent keeps running and the child runs concurrently; the child's result
// comes back later through `branch_report`, not through this tool's return.
const BRANCH_FORK_TOOL = "branch_fork";
/** e.g. `[BRANCH fork-3 | depth 1 | parent: main | 完成时必须调用 branch_report]` */
function formatBranchHeader(branchLabel, depth, parentLabel) {
	return `[BRANCH ${branchLabel} | depth ${depth} | parent: ${parentLabel} | 完成时必须调用 branch_report]`;
}
/**
 * Compose the full first prompt for a forked branch.
 *
 * [patch: dsh-architect / branch-role-fix] This text carries three duties and
 * the order between them matters:
 *
 *  1. OVERRIDE the inherited workflow instruction. The seed contains the
 *     parent's whole history, including the `/architect` message that says
 *     "reason -> ask -> present subtasks -> fork". Without an explicit
 *     override a fresh branch reads that as its own marching order and forks
 *     AGAIN before it has done anything, which is how a self-perpetuating
 *     chain of branches forms. The parent has ALREADY done the planning; the
 *     child's job is to execute, not to re-plan.
 *  2. ACT FIRST. The child must do the assigned work before considering any
 *     further split.
 *  3. SPLIT ONLY WITH CONSENT, AND ALWAYS REPORT. Recursive forking is
 *     intended — a task that is still too large should still be decomposed —
 *     but the child must design the split and get explicit human approval via
 *     `branch_question` before calling `branch_fork`, and it must end by
 *     calling `branch_report` whether or not it forked.
 */
function formatForkPrompt(header, task) {
	return [
		header,
		"",
		"你正在以「分支」身份工作。上面的对话是你的父会话分叉给你的上文，你不是父会话本身。",
		"",
		"重要：上面历史里可能包含父会话收到的 architect 流程指令（例如「先输出架构推理 → 提问 → 给出子任务清单 → 等待确认 → 调 branch_fork」）。那是指派给**父会话**的流程，父会话已经执行完了；**不要把它当成你自己的工作流重放一遍**。你的职责是执行下面这个具体任务，不是重新做一遍规划。",
		"",
		"## 你的工作顺序",
		"",
		"1. **先执行任务**。直接动手做下面「父会话分配给你的任务」，不要先输出架构推理、不要先问方向性问题。",
		"2. **只有在任务本身仍然过大、确实需要拆分时**，才继续分叉。此时必须：",
		"   - 先设计好子任务分配方案（每个子任务的边界、串行还是并行）；",
		"   - 然后用 `branch_question` 把方案提交给人类，**等人类明确同意**；",
		"   - 得到同意后才调用 `branch_fork`（可以多次，但每个都要在已获同意的方案内）。",
		"   未经人类同意，不得调用 `branch_fork`。",
		"3. **无论如何都要收尾**：完成（或无法完成）后，必须调用 `branch_report` 工具把结论回传给父会话，不要只在回复正文里陈述结论。即使你中途又分叉了子分支，也要在它们回报后汇总并 branch_report。",
		"",
		"父会话分配给你的任务：",
		task
	].join("\n");
}
function registerBranchForkTool(ctx) {
	const tools = ctx.get("tools");
	if (tools === void 0) return;
	const branchesService = () => ctx.get("nestedFollowupsBranches");
	tools.register(defineTool({
		name: BRANCH_FORK_TOOL,
		description: "Fork the CURRENT conversation into a new branch that works on one subtask IN PARALLEL with you, then return immediately without waiting. The branch inherits this conversation up to this point and is told its position (depth) and that it must finish by calling branch_report. Use this to decompose a task into subtasks. This tool does NOT return the branch's result — the result arrives later as a branch_report message. Do not use subagent_fork or subagent for decomposition. IMPORTANT: if YOU are already a branch (your first message began with a `[BRANCH ...]` header), do the work assigned to you FIRST; only fork again if that task is still genuinely too large, and in that case you must present the planned subtask split and get explicit human approval via branch_question BEFORE calling this tool. Never fork without that approval.",
		parameters: {
			prompt: {
				type: "string",
				required: true,
				description: "What the branch should do. Be specific and self-contained: the branch inherits this conversation's history but cannot see anything you do after this call."
			},
			label: {
				type: "string",
				description: "Optional short label for the branch, e.g. \"auth-module\". Defaults to a generated id."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					branchId: { type: "string" },
					sessionId: { type: "string" },
					label: { type: "string" },
					depth: { type: "integer" },
					header: { type: "string" },
					status: { type: "string" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: `forked ${value.label} (depth ${value.depth}); running in parallel — its result will arrive via branch_report`
			}]
		},
		async execute(args, exec) {
			const parent = exec.agent;
			if (parent === void 0) throw new Error(`${BRANCH_FORK_TOOL} requires a calling agent`);
			const branches = branchesService();
			if (branches === void 0) throw new Error("branch service is unavailable");
			const task = typeof args.prompt === "string" ? args.prompt.trim() : "";
			if (task.length === 0) throw new Error(`${BRANCH_FORK_TOOL} requires a non-empty prompt`);
			const sessionId = String(parent.session.id);
			// [patch: dsh-architect / anchor-fix] Find the newest completed
			// assistant turn to seed from — but ONLY one this session actually
			// produced.
			//
			// A forked branch inherits the parent's events as a seed, so the
			// session's own event array STARTS with messages that belong to
			// ancestors. Without a lower bound, this search walks back past the
			// seed and anchors the child to an ANCESTOR's assistant message while
			// recording the CHILD's sessionId. That pair (child session, ancestor
			// message) can never resolve when the tree is rebuilt — the anchor
			// lookup is keyed by (anchorSessionId, anchorMessageId) — so the
			// branch silently fails to attach and never appears in the tree.
			//
			// `inheritedEventCount` (the durable seed length) is exactly the
			// boundary: events at seq < it were inherited, not authored here.
			const events = parent.session.snapshotEvents();
			const liveSession = ctx.get("sessions")?.get(sessionId);
			const inheritedCount = typeof liveSession?.inheritedEventCount === "number" ? liveSession.inheritedEventCount : 0;
			let boundary;
			for (let i = events.length - 1; i >= 0; i--) {
				const event = events[i];
				if (event.type !== "assistant/message") continue;
				// Never anchor to an inherited event: it belongs to an ancestor
				// session and would key the branch against the wrong log.
				if (event.seq < inheritedCount) continue;
				const turn = event.data.turn;
				if (!events.some((e) => e.type === "turn/end" && e.data.turn === turn && e.seq > event.seq)) continue;
				try {
					boundary = resolveBranchBoundary(events, String(event.data.message.id));
					break;
				} catch (error) {
					continue;
				}
			}
			if (boundary === void 0) throw new Error(inheritedCount > 0 ? `${BRANCH_FORK_TOOL}: this branch has not produced its own completed assistant turn yet, so there is nothing of its own to fork from. Do the work assigned to you first (or finish your current turn), then fork if the task genuinely still needs splitting.` : "no completed assistant message is available to branch from");
			// Depth is computed BEFORE the branch exists: the parent's own depth
			// plus one. The parent is depth 0 when it is the root session.
			const parentDepth = typeof branches.branchDepthOf === "function" ? branches.branchDepthOf(sessionId) : 0;
			const childDepth = parentDepth + 1;
			const parentLabel = parentDepth === 0 ? "main" : `depth-${parentDepth}`;
			// A stable, human-scannable handle for this fork. The branchId is only
			// known after creation, so the header uses the client request id.
			const clientRequestId = `branch-fork-${randomUUID()}`;
			const label = typeof args.label === "string" && args.label.trim().length > 0 ? args.label.trim() : clientRequestId.slice(-8);
			const header = formatBranchHeader(label, childDepth, parentLabel);
			const prompt = formatForkPrompt(header, task);
			const anchor = {
				sessionId,
				messageId: boundary.anchorMessageId,
				seq: boundary.anchorSeq
			};
			const created = await branches.createBranch({
				ownerSessionId: sessionId,
				anchor,
				question: prompt,
				clientRequestId
			});
			if (created === void 0 || created.ok === false) {
				const reason = created?.error?.message ?? "unknown";
				throw new Error(`branch creation failed: ${reason}`);
			}
			const childSessionId = created.value?.sessionId;
			if (typeof childSessionId !== "string") throw new Error("branch created without a session id");
			// NON-BLOCKING: deliberately no whenIdle()/poll here. The child runs
			// concurrently and reports back through branch_report.
			return {
				branchId: created.value?.branchId ?? "",
				sessionId: childSessionId,
				label,
				depth: childDepth,
				header,
				status: "running"
			};
		}
	}));
}
// [patch: dsh-architect] `branch_report` — the child -> parent result channel.
//
// This is the piece the blocking `architect_fork` never had: before it, a
// branch could produce a summary but had no way to HAND it to its parent, so
// the parent only ever saw one if it happened to be blocking and scraping at
// the right moment. Here the child explicitly pushes a report; the host
// resolves the parent from durable branch metadata (never from model input)
// and delivers it to the live parent agent.
const BRANCH_REPORT_TOOL = "branch_report";
function registerBranchReportTool(ctx) {
	const tools = ctx.get("tools");
	if (tools === void 0) return;
	const branchesService = () => ctx.get("nestedFollowupsBranches");
	tools.register(defineTool({
		name: BRANCH_REPORT_TOOL,
		description: "Report your finished subtask result back to the parent conversation that forked this branch. Call this ONCE as the final action of your branch, with a complete but compact summary: what you did, what you found, and anything the parent must know to continue. The parent receives it as an ordinary message. Only a branch (not the root conversation) may call this.",
		parameters: {
			summary: {
				type: "string",
				required: true,
				description: "The subtask result: conclusions, findings, file paths, and anything the parent needs. Be complete but compact."
			},
			status: {
				type: "string",
				description: "One of \"completed\", \"partial\", or \"failed\". Defaults to \"completed\"."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					delivered: { type: "boolean" },
					parentSessionId: { type: "string" },
					reason: { type: "string" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: value.delivered === true ? `report delivered to parent (${value.parentSessionId})` : `report NOT delivered: ${value.reason ?? "unknown reason"}`
			}]
		},
		async execute(args, exec) {
			const child = exec.agent;
			if (child === void 0) throw new Error(`${BRANCH_REPORT_TOOL} requires a calling agent`);
			const branches = branchesService();
			if (branches === void 0) throw new Error("branch service is unavailable");
			const summary = typeof args.summary === "string" ? args.summary.trim() : "";
			if (summary.length === 0) throw new Error(`${BRANCH_REPORT_TOOL} requires a non-empty summary`);
			const sessionId = String(child.session.id);
			// The parent is resolved from durable metadata, never from the model,
			// so a branch cannot forge a report into an unrelated conversation.
			const branch = branches.metadata?.repository?.getBranchBySession?.(sessionId);
			if (branch === void 0) throw new Error(`${BRANCH_REPORT_TOOL} is only available inside a forked branch`);
			const parentSessionId = branch.parentSessionId;
			if (typeof parentSessionId !== "string" || parentSessionId.length === 0) throw new Error(`${BRANCH_REPORT_TOOL} could not resolve this branch's parent session`);
			const depth = typeof branches.branchDepthOf === "function" ? branches.branchDepthOf(sessionId) : 1;
			const status = typeof args.status === "string" && args.status.trim().length > 0 ? args.status.trim() : "completed";
			const text = [
				`[BRANCH REPORT | branch ${branch.branchId} | depth ${depth} | status ${status}]`,
				"",
				summary
			].join("\n");
			const receipt = typeof branches.deliverToAgent === "function" ? branches.deliverToAgent(parentSessionId, text) : {
				delivered: false,
				reason: "the branch service cannot deliver messages"
			};
			return {
				delivered: receipt.delivered === true,
				parentSessionId,
				...receipt.delivered === true ? {} : { reason: receipt.reason ?? "unknown reason" }
			};
		}
	}));
}
// [patch: dsh-architect] Branch question queue — lets ANY live agent (root or
// sub-agent) ask the human a question in the architect tree workflow. Questions
// enter a single in-memory FIFO queue; the human answers the head in order, and
// the answer resolves the asking agent's suspended tool call so it resumes.
const BRANCH_QUESTION_TOOL = "branch_question";
const DEFAULT_BRANCH_QUESTION_OPTIONS = Object.freeze([]);

/**
 * One pending question plus the machinery to wake its asking agent.
 * `resolve`/`reject` settle the Promise returned by the `branch_question` tool
 * `execute`, which is what suspends the agent loop until the human answers.
 */
class BranchQuestionQueue {
	#questions = [];
	#resolvers = /* @__PURE__ */ new Map();
	#disposed = false;
	/** Append a question and return an unsettled Promise plus its stable id. */
	enqueue(record) {
		const questionId = `q-${randomUUID()}`;
		const entry = {
			...record,
			questionId,
			status: "pending",
			createdAt: Date.now()
		};
		this.#questions.push(entry);
		const promise = new Promise((resolve, reject) => {
			this.#resolvers.set(questionId, { resolve, reject });
		});
		return { questionId, promise, entry };
	}
	/** The head question, or undefined when the queue is empty. */
	head() {
		return this.#questions[0];
	}
	/** All currently-pending questions (oldest first) as a plain snapshot. */
	list() {
		return this.#questions.slice();
	}
	/**
	 * Answer the head question, waking its asking agent. Strict FIFO: only the
	 * head may be answered, so a late answer can never mis-resolve a question.
	 */
	answer(questionId, answer) {
		const head = this.head();
		if (head === void 0) throw new Error("no pending branch question to answer");
		if (head.questionId !== questionId) throw new Error("only the head branch question may be answered (FIFO)");
		const resolver = this.#resolvers.get(questionId);
		this.#questions.shift();
		this.#resolvers.delete(questionId);
		head.status = "answered";
		head.answer = answer;
		if (resolver !== void 0) resolver.resolve(answer);
		return head;
	}
	/** Reject a single pending question (abort / cancellation) and dequeue it. */
	reject(questionId, reason) {
		const index = this.#questions.findIndex((entry) => entry.questionId === questionId);
		if (index < 0) return false;
		const [entry] = this.#questions.splice(index, 1);
		const resolver = this.#resolvers.get(questionId);
		this.#resolvers.delete(questionId);
		if (resolver !== void 0) resolver.reject(reason);
		entry.status = "answered";
		return true;
	}
	/** Reject every pending question (dispose) so no agent hangs forever. */
	dispose(reason) {
		if (this.#disposed) return;
		this.#disposed = true;
		for (const questionId of [...this.#resolvers.keys()]) {
			const resolver = this.#resolvers.get(questionId);
			this.#resolvers.delete(questionId);
			if (resolver !== void 0) resolver.reject(reason);
		}
		this.#questions = [];
	}
}

/**
 * Register `branch_question`, the model-facing tool any architect agent (root
 * or sub-agent) calls to ask the human a question. The tool's `execute` returns
 * a Promise that only settles when the human answers the head of the queue, so
 * the agent loop suspends exactly like `ask_user_question` and resumes with the
 * answer as an ordinary tool result.
 *
 * The asking agent's identity is derived server-side from `exec.agent`; the
 * model never supplies a sessionId/branchId/treeId.
 */
function registerBranchQuestionTool(ctx) {
	const tools = ctx.get("tools");
	if (tools === void 0) return;
	const service = () => ctx.get("nestedFollowups");
	const branchQueue = () => {
		const svc = ctx.get("nestedFollowups");
		if (svc === void 0 || svc.questionQueue === void 0) throw new Error(`${BRANCH_QUESTION_TOOL} is unavailable: the follow-ups service is not ready`);
		return svc.questionQueue;
	};
	tools.register(defineTool({
		name: BRANCH_QUESTION_TOOL,
		description: "Ask the human a question from within the architect tree workflow. Use this when you need a decision or missing information before continuing. The human answers in the tree view; your turn pauses until they answer, then the answer is fed back to you as an ordinary result.",
		parameters: {
			question: {
				type: "string",
				required: true,
				description: "The specific question to ask the human."
			},
			header: {
				type: "string",
				description: "Optional short heading, such as \"Confirm\" or \"Choose Mode\"."
			},
			options: {
				type: "array",
				description: "Optional choices to show. If you recommend one, put it first and append \"(Recommended)\" to that label.",
				items: {
					type: "object",
					additionalProperties: true,
					properties: {
						label: { type: "string", required: true },
						description: { type: "string" }
					}
				}
			},
			multi_select: {
				type: "boolean",
				description: "Whether the human may select more than one option. Defaults to false."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					answer: {
						type: "object",
						additionalProperties: false,
						properties: {
							selected: { type: "array", items: { type: "string" } },
							custom: { type: "string" }
						}
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: JSON.stringify(value)
			}]
		},
		async execute(args, exec) {
			const agent = exec.agent;
			if (agent === void 0) throw new Error(`${BRANCH_QUESTION_TOOL} requires a calling agent`);
			const question = typeof args.question === "string" ? args.question.trim() : "";
			if (question.length === 0) throw new Error(`${BRANCH_QUESTION_TOOL} requires a non-empty question`);
			const sessionId = String(agent.session.id);
			const svc = service();
			const rootSessionId = svc === void 0 ? sessionId : String(svc.rootSessionIdFor(sessionId));
			const branchId = svc === void 0 || svc.metadata === void 0 ? null : (svc.metadata.repository.getBranchBySession(sessionId)?.branchId ?? null);
			const record = {
				rootSessionId,
				sessionId,
				branchId,
				question,
				...typeof args.header === "string" && args.header.length > 0 ? { header: args.header } : {},
				...Array.isArray(args.options) ? { options: args.options } : { options: DEFAULT_BRANCH_QUESTION_OPTIONS },
				...args.multi_select === true ? { multiSelect: true } : {}
			};
			const { questionId, promise } = branchQueue().enqueue(record);
			// Push a refresh so the tree view shows the highlight + question card.
			if (svc !== void 0 && typeof svc.touchRoot === "function") svc.touchRoot(rootSessionId);
			// Abort: reject and dequeue so the agent is not left hanging forever.
			const signal = exec.signal;
			if (signal !== void 0) {
				if (signal.aborted) {
					branchQueue().reject(questionId, new Error(`${BRANCH_QUESTION_TOOL} was aborted before the human answered`));
				} else {
					const onAbort = () => {
						branchQueue().reject(questionId, new Error(`${BRANCH_QUESTION_TOOL} was aborted before the human answered`));
						signal.removeEventListener("abort", onAbort);
					};
					signal.addEventListener("abort", onAbort, { once: true });
				}
			}
			const answer = await promise;
			return { answer };
		}
	}));
}
//#endregion
//#region src/index.ts
const name = "dsh-tree-session";
const inject = ["storageDomain"];
/**
 * [LOCAL PATCH 2026-09-11] sessionPersistence 0.1.5-rc.2 兼容垫片。
 *
 * DSH 0.1.5-rc.2 把 `dsh-session-persistence` 从「快照式 API」重构为「句柄式 API」，
 * 移除了本插件依赖的三个方法：
 *   - listSnapshots()          → 已改名为 list()
 *   - inspect(id) -> {meta,events} → 改为 open(id,'read') + handle.read()
 *   - readFrom(id, fromSeq)    → 改为 open(id,'read') + handle.read() 后按 seq 过滤
 *
 * 这里用新版 API 重新实现旧方法并挂到服务对象上，因此本插件既有的调用点
 * （readTree / loadSessionEvents 等）无需改动。检测到新版已自带同名方法时不覆盖。
 * 卸载时用 ctx.effect 还原，避免污染其他插件。
 */
function installSessionPersistenceShimRc8(ctx) {
	ctx.inject(["sessionPersistence"], (persistCtx) => {
		const persistence = persistCtx.sessionPersistence;
		if (persistence === undefined || persistence === null) return;
		const installed = [];
		const define = (key, value) => {
			const had = Object.prototype.hasOwnProperty.call(persistence, key);
			const previous = persistence[key];
			Object.defineProperty(persistence, key, {
				configurable: true,
				writable: true,
				value
			});
			installed.push(() => {
				if (had) {
					Object.defineProperty(persistence, key, {
						configurable: true,
						writable: true,
						value: previous
					});
				} else {
					delete persistence[key];
				}
			});
		};
		// listSnapshots() → list()
		if (typeof persistence.listSnapshots !== "function" && typeof persistence.list === "function") {
			define("listSnapshots", (signal) => persistence.list(signal === undefined ? undefined : { signal }));
		}
		// inspect(id) → { meta, events }；新版无 inspect，用只读句柄补齐
		if (typeof persistence.inspect !== "function" && typeof persistence.open === "function") {
			define("inspect", async (id, options) => {
				const handle = await persistence.open(id, "read", options);
				try {
					const slice = await handle.read(0, Number.MAX_SAFE_INTEGER, options);
					return {
						meta: handle.header,
						header: handle.header,
						events: slice.events,
						inheritedEventCount: handle.inheritedEventCount
					};
				} finally {
					await handle.close();
				}
			});
		}
		// readFrom(id, fromSeq) → { events, inheritedEventCount }
		if (typeof persistence.readFrom !== "function" && typeof persistence.open === "function") {
			define("readFrom", async (id, fromSeq = 0, options) => {
				const handle = await persistence.open(id, "read", options);
				try {
					const slice = await handle.read(0, Number.MAX_SAFE_INTEGER, options);
					return {
						events: slice.events.filter((event) => event.seq >= fromSeq),
						inheritedEventCount: handle.inheritedEventCount
					};
				} finally {
					await handle.close();
				}
			});
		}
		if (installed.length > 0) {
			ctx.effect(() => () => {
				for (const restore of installed.reverse()) restore();
			}, "dsh-tree-session: sessionPersistence 0.1.5 shim");
		}
	});
}
function apply(ctx) {
	installSessionPersistenceShimRc8(ctx);
	ctx.plugin(NestedFollowupsMetadataService);
	ctx.plugin(NestedFollowupsBranchService);
	// Tree-session V1: the old tree view / old per-message branch design and its
	// old single-question branch_question queue are replaced by TreeSessionService
	// (official ask_user_question-compatible branch_question + conversation map).
	ctx.plugin(TreeSessionService);
	registerArchitectTool(ctx);
	// [patch: dsh-architect] The non-blocking fork pair supersedes architect_fork
	// as the decomposition path. architect_fork stays registered for rollback
	// and for prompts/sessions that still name it, but the architect prompt and
	// the /architect command now point at branch_fork + branch_report.
	registerBranchForkTool(ctx);
	registerBranchReportTool(ctx);
	registerArchitectPrompt(ctx);
	registerArchitectCommand(ctx);
	// branch_question is registered by TreeSessionService with the official
	// ask_user_question-compatible schema. The legacy single-question queue and
	// Tree View question panel are no longer mounted.
}
//#endregion
export { BranchBoundaryError, TreeSessionService, BranchDeletionError, CHAT_ONLY_CONTINUATION_METHOD, CascadeDeleteCoordinator, HIDDEN_BRANCH_ORIGIN, NestedFollowupsBranchService, NestedFollowupsDeleteService, NestedFollowupsMetadataService, NestedFollowupsService, READ_ONLY_TOOL_NAMES, ReadOnlyCapabilityError, SESSION_ARCHIVE_METHOD, SESSION_DELETE_METHOD, TRANSPORT_TOOL_NAMES, TreeMetadataRepository, apply, applyReadOnlyScopeRc7, createReadOnlyBranchSetup, createReadOnlyForkAgentRc7, createSessionCleanupAdapter, createSubagentForkRc7, displayLabelOf, hiddenBranchMetaRc7, inject, isBranchExecutableTool, name, nestedFollowupsDomainSpec, planCascadeDeletion, probeBranchVisibilityRc7, probeNativeContinuationCapability, probeReadOnlyCapabilityRc7, probeSessionDeletionCapability, projectConversationTree, readOnlyBranchGuard, resolveBranchAgentOptionsRc7, resolveBranchBoundary, resolveSourcePresetRc7, resumeReadOnlyBranchAgentRc7, selectForkSeedRc7, submitBranchTurnRc7 };
