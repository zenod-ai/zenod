import {ownedFilingReviews,unassignedFilingSpans,mergeFilingReviews} from "./filingCoverage.js";
import {safeCandidateClassification} from "./meaningNotes.js";
import {ClassificationDecisions} from "./classificationDecisions.js";
import { COMPACT_CLASSIFICATION_RETRY_HINT, checkTopicDestinations, ClassificationDestinationError, DESTINATION_CORRECTION_HINT, checkTopicSourceAddresses, ClassificationSourceAddressError, SOURCE_ADDRESS_CORRECTION_HINT, checkAssignedPassageCoverage, ClassificationSourceCoverageError, SOURCE_COVERAGE_CORRECTION_HINT } from "./classificationContract.js";
import { ANSWER_PROTOCOL_FAILURE_TEXT } from "../llm/answerSupportProtocol.js";
import { parseSendRoute, ruleSendRoute, sendRoutePrompt, type SendRoute } from "../llm/sendRoute.js";
import { memoryTalkPrompt, talkCitations, type TalkMemory, type TalkPersona, type TalkTurn } from "../llm/memoryTalk.js";
import { checkMemoryChatAnswer, memoryChatExcerpt, memoryChatFocus, memoryChatPrompt, memoryChatStreamFilter, MEMORY_CHAT_WHOLE_CONTEXT_CHARS, MEMORY_CHAT_TOP_CONTEXT_CHARS, MEMORY_CHAT_CONTEXT_CHARS, type MemoryChatCheck, type MemoryChatContext } from "../llm/memoryChatAnswer.js";
import { captureOrigin, isPersonSource, outsideOpsRollup } from "../vault/captureOrigin.js";
import { recentIntent, zoneOffsetMs } from "../vault/recentIntent.js";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { withVaultWriteLock, VaultWriteBusyError } from "../git/vaultWriteLock.js";
import { assertFilingTarget, filingInputFingerprint, filingReceiptPath, freezeFilingClassification, parseFilingReceipt, parseFilingReceiptEnvelope, planMatchesChanges, renderFilingReceipt, sealFilingReceipt, slimFilingFiles, verifyPreparedFilingChanges, type FilingReceipt, type FrozenTopic } from "./filingReceipt.js";
import { publicationContentHash } from "../vault/publicationGuard.js";
import { sourceWindows, semanticBounds, resolveTopicSpans, reviewedSourceSpans } from "./sourcePassages.js";
import { AnswerSupportRegistry, ANSWER_SUPPORT_INSTRUCTION } from "./answerSupport.js";
import { appendMemoryFacts, projectFacts, renderFactViews, type FactProposal, type FactView } from "./temporalFacts.js";
import type {
  Answer,
  AskOptions,
  BacklogCandidate,
  BacklogDigestInput,
  BacklogDigestResult,
  BacklogSourceRef,
  BrainEngine,
  ChatOptions,
  EnrichEvidenceInput,
  ExternalTaskingTools,
  Hit,
  LintReport,
  MemoryEntry,
  MemoryEntryQuery,
  Note,
  Reply,
  StateStore,
  StoreInput,
  StoreResult,
  Surface,
  TaskingAction,
  TaskingInput,
  TaskingReply,
  TokenCostMeasurement,
  TokenCostOperation,
  InterruptedFilingState,
  TreeSweepInput,
  TreeSweepResult,
  PersonaNotesInput,
  NotesImportInput,
  NotesImportResult,
  UnpublishedHeadRecovery,
  SetAsideAbandonedChanges,
  WorkInput,
  WorkResult,
} from "../types.js";
import { ContextRefError, EVIDENCE_CONTEXT_REF_PATTERN, NOTES_IMPORT_LIMITS } from "../types.js";
import { loadBrainConfig } from "../vault/config.js";
import { checkEvidenceImmutability } from "../vault/immutability.js";
import { lintVault, newLintErrors } from "../vault/lint.js";
import { flagPrivatePage } from "../vault/privacy.js";
import { appendAliasEvidence, boundExistingSummary, classifyCandidates, composeFocusedPage, relevantLinks, rerouteHint } from "./meaningNotes.js";
import { prepareReconciliation, applyReconciliation, newPageAdditions, reconciliationIdeaId } from "./reconciliation.js";
import { branchContext } from "./meaningNotes.js";
import { scanVault } from "../vault/pages.js";
import { githubUrl, type VaultLocation } from "../vault/github.js";
import { getNote, NoteNotFoundError } from "../ops/get.js";
import { formatMemoryLineage, loadMemoryTree, memoryTreeBriefing, type MemoryTreeIndex } from "../vault/lineage.js";
import { readNotePassage, readNotePacket, notePassageVersion, uniqueEvidenceRef, type NoteReadOptions, type NotePassage, type NotePassagePacket } from "../ops/passage.js";
import { searchVault } from "../ops/search.js";
import { ASKED_NOTE_LIFT, MemoryIndex, MemoryIndexTenantError, type MemoryCloudRequest } from "../vault/memoryIndex.js";
import { WriteQueue, type QueuePriority } from "../git/queue.js";
import { assertVaultProviderUrl, type VaultPullTiming, type VaultRepository, type VaultRevision, type VaultSourceRef } from "../vault/repository.js";
import type { ClassifyInput, ComposePageInput, AnswerInput, BrainLlm, ChatToolEvent, Classification, DriveSourceTools, PeerTools, VaultReadTools, VaultTaskTools } from "../llm/types.js";
import { AnswerCancelledError, answerCancelReason } from "../llm/types.js";
import { appendEvidence, getEvidenceEntry, searchEvidenceEntries, todayString, unfiledEvidenceEntries } from "./evidence.js";
import { anchorNode, chooseTreeNode, notePageChoice, pickRootTopic, ROOT_PICK_MIN_CONFIDENCE, type NodeChoice } from "./treePlacement.js";
import { appendOpsRollup, isAgentOpsReport, isOneOff, placeCapture, appendFiledLines, filedTarget, planFromChanges, REJECTED_FOR_PAGE_RE, TrackedWrites, writeProvisionalLeaf, type PlacementPlan } from "./treePlacement.js";
import { assertSweepChangesSafe, lintErrorKey, runTreeSweep } from "./treeSweep.js";
import { buildTreeIndex, readTree, TREE_PATH } from "../vault/tree.js";
import { lintTree, lintTreeIndex } from "../vault/treeLint.js";
import { appendCorrection, CORRECTIONS_PATH, latestNoteFor, newCorrection, parentTitle, placementReview as readPlacementReview, placeOf, readCorrections, type PlacementCorrectionResult, type PlacementReview } from "./placementReview.js";
import { applyDeskChanges, checkDeskChanges, checkDeskPlan, DeskChangeError, deskReadTools, deskTouched, DESK_MAX_TOUCHED, runDeskAgent, undoDeskEdits, type DeskEdit, type DeskJobInput, type DeskJobResult, type DeskUndoResult } from "./memoryDesk.js";
import { memoryTreeOutline } from "../vault/treeOutline.js";
import { quickIndexBaseCached, type QuickIndexPhases } from "../vault/quickIndex.js";
import { isGithubConnectionRequiredError } from "../connections/github.js";
import { paginateMemoryEntries, memoryEntrySummaries, type EntrySearchInput, type EntrySearchResult } from "./entryPagination.js";
import { explicitMemoryRequest, RetrievalCoverage } from "./retrievalCoverage.js";
import { sanitizeGroundedAnswer, suppressIncompleteAbsence } from "./answerGrounding.js";
import { isFilingReceiptPath, listAttachmentFiles, MEANING_FOLDERS, normalizeMarkdownNotePath } from "../vault/files.js";
import { conversationId } from "../conversation.js";
import {
  isAffirmativeApproval,
  normalizeCreateIssueLabels,
  normalizeLabelIssueLabels,
  NOTHING_PENDING_TO_APPROVE_TEXT,
  reconcileTaskingReply,
  summarizeActionsForReply,
} from "../taskingPolicy.js";
import {
  applyReplyGate,
  hasStandingActionClaim,
  type ReplyGateOutcome,
} from "../replyGate.js";
import {
  approvalTokenSnapshot,
  cancelStandingApprovals,
  classifyApprovalIntent,
  hasAnyLiveApprovalToken,
  hydrateApprovalTokens,
} from "../approvalTokens.js";

/** E12-S1b round 2: own notes read beside the ranked memories, and the excerpt sizes past the top ten and in a period. */
const ANSWER_OWN_NOTES = 4;
const ANSWER_TAIL_CHARS = 1_000;
/** E12-S32: the least of a person's own note the fast chat answer reads, wherever it ranks. */
const ANSWER_OWN_CHARS = 3_000;
const ANSWER_PERIOD_CHARS = 1_500;

const LONG_MESSAGE_DIGEST_CHARS = 1_200;
const ZENOD_DIGEST_TOOL = "zenod_digest_message";
const GROUNDED_STANDING_ACTION_RETRY = [
  "Host retry: the previous answer claimed an action was held for approval, but no action-producing tool result exists, so no standing action exists.",
  "Retry the original request once. If a discovered tool can create or hold the requested action safely, call that exact tool once.",
  "Otherwise state plainly that nothing was held. Never claim held, pending, drafted, sent, or changed without a same-turn tool result.",
].join(" ");

/** E12-S27: each page a filing's topics chose, with the classifier's confidence in it (the best topic's, 0–1). */
function pageConfidences(topics: ReadonlyArray<{ confidence: number; pages: readonly string[]; filedPages: readonly string[] }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const topic of topics) {
    if (!Number.isFinite(topic.confidence)) continue;
    for (const page of new Set([...topic.pages, ...topic.filedPages])) out[page] = Math.max(out[page] ?? 0, topic.confidence);
  }
  return out;
}

function hasStandingActionEvidence(actions: readonly TaskingAction[]): boolean {
  return actions.some((action) =>
    action.mutationAttempt === true || action.verifiedMutationReceipt === true,
  );
}

function typedAnswerContentForConversation(
  actions: readonly TaskingAction[],
  deliveredText: string,
): string | undefined {
  const answers: string[] = [];
  for (const action of actions) {
    if (
      action.peerAction !== true
      || action.mutationAttempt === true
      || action.verifiedMutationReceipt === true
    ) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(action.result);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const envelope = parsed as Record<string, unknown>;
    if (!Array.isArray(envelope.content) || envelope.content.length !== 1) continue;
    const content = envelope.content[0];
    if (!content || typeof content !== "object" || Array.isArray(content)) continue;
    const textContent = content as Record<string, unknown>;
    if (textContent.type !== "text" || textContent.text !== deliveredText) continue;
    const structured = envelope.structuredContent;
    if (!structured || typeof structured !== "object" || Array.isArray(structured)) continue;
    const answer = structured as Record<string, unknown>;
    if (
      answer.type !== "answer_content"
      || typeof answer.text !== "string"
      || !Array.isArray(answer.sources)
    ) continue;
    const sourceLines: string[] = [];
    let validSources = true;
    for (const source of answer.sources) {
      if (!source || typeof source !== "object" || Array.isArray(source)) {
        validSources = false;
        break;
      }
      const value = source as Record<string, unknown>;
      if (
        typeof value.path !== "string"
        || (value.url !== undefined && typeof value.url !== "string")
        || (value.provider !== undefined && value.provider !== "github" && value.provider !== "google_drive")
        || (value.githubUrl !== undefined && typeof value.githubUrl !== "string")
      ) {
        validSources = false;
        break;
      }
      const url = value.url ?? value.githubUrl;
      sourceLines.push(`- ${value.path}${url ? ` (${url})` : ""}`);
    }
    if (!validSources) continue;
    const status = answer.status;
    if (!status || typeof status !== "object" || Array.isArray(status)) continue;
    const readOnlyStatus = status as Record<string, unknown>;
    if (
      readOnlyStatus.type !== "read_only_status"
      || typeof readOnlyStatus.text !== "string"
    ) continue;
    answers.push(sourceLines.length > 0
      ? `${answer.text}\n\nSources:\n${sourceLines.join("\n")}`
      : answer.text);
  }
  return answers.length === 1 ? answers[0] : undefined;
}

/** Human-readable channel name for chat-search results. */
function channelName(surface: Surface): string {
  switch (surface) {
    case "whatsapp":
      return "WhatsApp";
    case "telegram":
      return "Telegram";
    case "web":
      return "Web chat";
    case "mcp":
      return "MCP";
    case "cli":
      return "CLI";
    case "drive":
      return "Drive";
    case "selftest":
      return "Self-test";
    default:
      return surface;
  }
}

/** E12-S38: a moment on the person's clock, "2026-11-10 19:15 America/Mexico_City" (UTC without a zone). */
function zonedMinute(ms: number, timeZone: string | null | undefined): string {
  const local = new Date(ms + zoneOffsetMs(ms, timeZone));
  return `${local.toISOString().slice(0, 16).replace("T", " ")} ${timeZone || "UTC"}`;
}

function formatChatTimestamp(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function chatSnippet(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 240 ? `${flat.slice(0, 240)}…` : flat;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

interface ZenodDigestIntent {
  type: string;
  text: string;
  confidence?: number;
  suggestedOwner?: string;
  requiresConfirmation?: boolean;
}

interface ZenodDigestPacket {
  receipt?: Record<string, unknown>;
  interpretation?: string;
  intentList?: ZenodDigestIntent[];
}

function directShortCommand(text: string): boolean {
  if (text.length > 420) return false;
  return /\b(run|execute|start|queue|status|read|find|search|list|close|update|label|link|notify|send|post)\b/i.test(text);
}

function shouldDigestBeforeTasking(text: string, peerTools?: PeerTools): boolean {
  if (!peerTools?.[ZENOD_DIGEST_TOOL]) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("ZENOD DIGESTION")) return false;
  if (directShortCommand(trimmed)) return false;
  return trimmed.length >= LONG_MESSAGE_DIGEST_CHARS;
}

function firstJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return text.slice(start, end + 1);
}

function parseZenodDigest(raw: string): ZenodDigestPacket {
  const json = firstJsonObject(raw);
  if (!json) return { interpretation: raw.trim(), intentList: [], receipt: { warnings: ["Zenod returned prose instead of JSON"] } };
  try {
    const parsed = JSON.parse(json) as ZenodDigestPacket;
    return {
      ...(parsed.receipt && typeof parsed.receipt === "object" ? { receipt: parsed.receipt } : {}),
      ...(typeof parsed.interpretation === "string" ? { interpretation: parsed.interpretation } : {}),
      ...(Array.isArray(parsed.intentList) ? { intentList: parsed.intentList } : { intentList: [] }),
    };
  } catch (err) {
    return {
      interpretation: raw.trim(),
      intentList: [],
      receipt: { warnings: [`Zenod digestion JSON parse failed: ${(err as Error).message}`] },
    };
  }
}

function formatZenodDigestRequest(input: {
  text: string;
  surface: TaskingInput["surface"];
  conversationKey: string;
  conversation: Array<{ role: "user" | "assistant"; text: string }>;
}): string {
  const recentContext = input.conversation
    .slice(-6)
    .map((m) => `${m.role}: ${chatSnippet(m.text)}`)
    .join("\n");
  return [
    "Digest this long user message for Console. Return ONLY compact JSON with keys: receipt, interpretation, intentList.",
    "",
    "Rules:",
    "- You are Zenod, the brain/digestion layer. Do not create GitHub issues, queue execution, notify, or decide the journey.",
    "- Keep intentList short and conservative.",
    "- Distinguish reflection/possible future ideas from explicit create/update/run/notify commands.",
    "- Use suggestedOwner values: console, zenod, archus, epaminon, phylax.",
    "",
    "Source:",
    JSON.stringify({ surface: input.surface, conversationKey: input.conversationKey }),
    "",
    recentContext ? `Recent conversation:\n${recentContext}\n` : "",
    "User message/transcript:",
    input.text,
  ].join("\n");
}

function formatDigestedContextNote(rawDigest: string): string {
  const packet = parseZenodDigest(rawDigest);
  const receipt = packet.receipt ? stableJson(packet.receipt) : "{}";
  const intents = (packet.intentList ?? [])
    .slice(0, 8)
    .map((intent, index) => {
      const confidence = typeof intent.confidence === "number" ? ` confidence=${intent.confidence}` : "";
      const owner = intent.suggestedOwner ? ` owner=${intent.suggestedOwner}` : "";
      const confirm = intent.requiresConfirmation === undefined ? "" : ` requiresConfirmation=${intent.requiresConfirmation}`;
      return `${index + 1}. [${intent.type}${confidence}${owner}${confirm}] ${intent.text}`;
    });

  return [
    "ZENOD DIGESTION RECEIVED",
    "",
    "Console must use this as first-pass understanding, then own the journey decision.",
    "Do not expose this packet, internal ledgers, or debug plans to the user.",
    "Do not mutate backlog, execution, or notifications unless an intent clearly requires it and the owning specialist returns evidence.",
    "",
    `Receipt: ${receipt}`,
    `Interpretation: ${packet.interpretation?.trim() || "(no interpretation returned)"}`,
    "Suggested intents:",
    ...(intents.length > 0 ? intents : ["- none"]),
  ].join("\n");
}

export interface EngineOptions {
  /** Shared server catalog for ask/chat; per-ask overrides still take precedence. */
  entrySearch?: AskOptions["entrySearch"];
  /**
   * Tier-0 memory index (EPIC-9 E9-5a): a per-tenant SQLite FTS5 file beside the vault,
   * never inside it. Omitted → search uses the two-pass scan only.
   */
  memoryIndex?: { path: string; tenantId: string };
  /**
   * The vault repo. Optional: when omitted the engine runs "vaultless" — no
   * sync, no vault briefing, no vault read/write tools — for the Console shell
   * (the suite's base minus the vault capability). Vault-only methods (store,
   * work, ask, search, get, lint, digestBacklog) throw a clear error in that
   * mode; chat/handleTasking run with a persona-only briefing.
   */
  repo?: VaultRepository;
  llm: BrainLlm;
  state: StateStore;
  location?: VaultLocation;
  /** System persona for the ask/chat loop. Defaults to Zenod's if omitted. */
  persona?: string;
  /**
   * External-source tools (Google Drive) exposed to the chat loop. Provided
   * by the server when a Drive connection is configured; the engine itself
   * stays source-agnostic.
   */
  driveTools?: DriveSourceTools;
  /**
   * External tasking tools exposed through handleTasking/chat. Server adapters
   * provide GitHub/backlog integrations; core supplies conservative fallbacks.
   */
  taskingTools?: ExternalTaskingTools;
  /**
   * Peer-agent delegation tools (the mesh). Each is exposed to the chat loop as
   * a tool (e.g. `ask_zenod`) that forwards to a peer agent and returns its
   * answer. Server-provided from configured peers; the engine stays peer-agnostic.
   */
  peerTools?: PeerTools;
  /** Override for tests. */
  now?: () => Date;
  /**
   * The person's time zone, IANA ("America/Mexico_City"), E12-S38: memory answers read "today" and
   * "yesterday" as their days and tell the model their clock. Unknown (null) is UTC.
   */
  timeZone?: () => string | null | undefined;
  /**
   * Max staleness the read path tolerates before pulling from origin.
   * Writes always pull; without this, reads could serve a stale snapshot
   * indefinitely. 0 = pull on every read (tests).
   */
  readSyncTtlMs?: number;
  /**
   * T7-F3: how long a memory read waits for the vault lock before it reports
   * "filing in progress". Other readers and a read-sync pull hold it only briefly;
   * a long filing still turns the read away. Default 3 s.
   */
  readLockWaitMs?: number;
  /**
   * Optional LLM cost instrumentation. Estimates are based on prompt text
   * before the provider call; provider-side tool schema overhead and billing
   * tokenizers may differ, but the briefing share is measured consistently.
   */
  onTokenCost?: (measurement: TokenCostMeasurement) => void;
  /** Durably enqueue organization of already-published evidence; never recapture it. */
  enqueueEnrichment?: (input: EnrichEvidenceInput, idempotencyKey: string) => Promise<{ id: string }> | { id: string };
  /** @deprecated Completion notifications belong to the durable queue consumer. */
  onFilingComplete?: (result: StoreResult) => void;
}

// One retry, not two: attempt 0 composes, attempt 1 re-composes with the lint
// errors fed back (the high-value correction). A third attempt rarely recovers
// what the second didn't and just adds a full compose round-trip per page to the
// worst case — costly on long, multi-page stores. On exhaustion we fall back to
// an Inbox stub, so a hard case is parked for the user, never half-applied.
const COMPOSE_RETRIES = 1;
/** EPIC-20: how often one memory is filed again after a plan that could never publish. */
const MAX_UNPUBLISHABLE_REFILES = 2;
/** The `filed:` reason of an agent report kept off the person's pages (E12-S15). */
const AGENT_REPORT_LOG_ONLY = "agent report, kept in the Log";
const CLASSIFY_RETRIES = 1;
/** E15-Q4: reconcile calls of one filing that may run at once (one per destination page). */
const RECONCILE_CONCURRENCY = 4;

/** Run at most `limit` of the given tasks at once. */
function boundedConcurrency(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return <T>(task: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    const start = () => {
      running += 1;
      task().then(resolve, reject).finally(() => { running -= 1; waiting.shift()?.(); });
    };
    if (running < limit) start(); else waiting.push(start);
  });
}
export { LONG_MEMORY_SEGMENT_CHARS, segmentLongMemoryContent } from "./sourcePassages.js";
const WORK_RETRIES = 2;
const DEFAULT_READ_SYNC_TTL_MS = 60_000;
/** M34 round 3: how often the quick-index tick re-checks (pull included) a vault that has no Tree.md yet. */
const TREELESS_RECHECK_MS = 60 * 60_000;
const DEFAULT_READ_LOCK_WAIT_MS = 3_000;
const MEMORY_FILING_BUSY_TEXT = "Memory filing is in progress. Please retry your question shortly.";
const MAX_BRIEFING_MEANING_PAGES = 80;
const MAX_BRIEFING_LOG_FILES = 20;
const MAX_BRIEFING_ATTACHMENTS = 40;
const MAX_BRIEFING_SUMMARY_CHARS = 240;
const MAX_ASK_CONTEXT_REFS = 10;
/** E23-U6: at most this many agent or self-test Log entries join ask's search list, after the person's own hits. */
const ASK_AGENT_LOG_HITS = 3;
const ASK_NO_TOOL_RETRY_INSTRUCTION = "Your previous reply made no tool call, so it could not be verified and was discarded. Call search_vault now (or read_note on a page from the map), then answer only from what you read.";
const ASK_HOST_READ_INSTRUCTION = "Your earlier reply read no source, so Zenod searched the question itself and read the page shown under HOST-READ SOURCE. Treat it as the read result: answer from it by submitting its answerSupports. Read other pages only if it leaves the question unresolved; if it does not answer the question, say so.";
const ASK_HOST_EXCERPT_CHARS = 700;
const ASK_FALLBACK_STOP_WORDS = new Set([
  "about", "after", "again", "all", "also", "and", "any", "are", "before", "but", "can", "could", "did", "does", "for",
  "from", "get", "got", "had", "has", "have", "how", "into", "its", "memory", "not", "our", "please", "should", "tell",
  "that", "the", "their", "them", "there", "these", "this", "those", "vault", "was", "were", "what", "when", "where",
  "which", "who", "why", "will", "with", "would", "you", "your", "only", "come", "came", "know", "said", "one",
]);
// Both the no-source refusal and the grounding filter's empty result start this way.
// Kept in step with askNonAnswer (llm/askNonAnswer.ts).
const ASK_UNVERIFIED_PREFIX = "I couldn't verify";
const EVIDENCE_CONTEXT_REF_RE = new RegExp(EVIDENCE_CONTEXT_REF_PATTERN);

function verbatimEntityCandidates(content: string): string[] {
  return [...new Set(content.match(/\b[A-Z][A-Za-z0-9'-]{2,}(?:\s+[A-Z][A-Za-z0-9'-]{2,}){0,3}\b/g) ?? [])]
    .slice(0, 20);
}

function mergeSegmentClassifications(classifications: Classification[]): Classification {
  if (classifications.length === 1) return classifications[0]!;
  const pages = new Map<string, Classification["pages"][number]>();
  for (const classification of classifications) {
    for (const page of classification.pages) {
      const key = normalizeMarkdownNotePath(page.path);
      if (!pages.has(key)) pages.set(key, { ...page, path: key });
    }
  }
  const questions = [...new Set(classifications.map((item) => item.question).filter(Boolean))];
  return {
    topics: classifications.flatMap((item) => item.topics ?? []),
    reviewedSourceSpans: classifications.flatMap(item => item.reviewedSourceSpans ?? []),
    passageReviews: classifications.flatMap(item=>item.passageReviews??[]),
    confidence: Math.min(...classifications.map((item) => item.confidence)),
    summary: classifications.map((item) => item.summary).join("; ").slice(0, 240),
    tags: [...new Set(classifications.flatMap((item) => item.tags))],
    pages: [...pages.values()],
    ...(questions.length ? { question: questions.join(" ") } : {}),
  };
}

const DEFAULT_TEMPLATE = `---
title: "{{title}}"
type: {{type}}
tags: []
created: "{{date}}"
updated: "{{date}}"
summary: ""
description: ""
timestamp: "{{date}}T00:00:00Z"
---

# {{title}}
`;

interface Briefing {
  text: string;
  estimatedTokens: number;
  chars: number;
  sections: NonNullable<TokenCostMeasurement["briefingSections"]>;
}

export function createEngine(options: EngineOptions): BrainEngine {
  const { repo, llm, state } = options;
  // State stores are tenant-local in hosted Ring. This runtime nonce prevents two
  // tenants with the same human conversation key from sharing the in-process cache;
  // durable rows are re-hydrated into the new nonce after a restart.
  const approvalScope = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const scopedApprovalId = (conversationId: string) => `${approvalScope}:${conversationId}`;

  async function prepareApprovalTurn(conversationId: string, message: string): Promise<string> {
    const scoped = scopedApprovalId(conversationId);
    if (state.loadApprovalTokens) hydrateApprovalTokens(scoped, await state.loadApprovalTokens(conversationId));
    if (classifyApprovalIntent(message) === "cancel") cancelStandingApprovals(scoped);
    return scoped;
  }

  async function persistApprovalTurn(conversationId: string, scoped: string): Promise<void> {
    if (state.saveApprovalTokens) await state.saveApprovalTokens(conversationId, approvalTokenSnapshot(scoped));
  }
  // Vaultless mode (Console shell): no repo → vaultPath is empty and every vault
  // touchpoint below guards on `repo`. assertVault() gates the vault-only methods.
  const vaultPath = repo ? repo.path : "";
  // Assertion (not just a throw) so TS narrows `repo` to VaultRepository for the rest of
  // a vault-only method after the guard, keeping `repo.pull()` etc. well-typed.
  function assertVault(value: VaultRepository | undefined): asserts value is VaultRepository {
    if (!value) throw new Error("This agent has no vault configured — vault operations are unavailable.");
  }
  const location = options.location ?? {};
  const now = options.now ?? (() => new Date());
  // Tier-0 index (E9-5a), opened on first search. Any write or pull through the queue
  // marks it dirty; it re-reads only the files that changed, in the background right away
  // (E24-M7), and a search waits for that refresh rather than read the rows before it.
  let memoryIndex: MemoryIndex | null | undefined = repo && options.memoryIndex ? undefined : null;
  const openMemoryIndex = (): MemoryIndex | null => {
    if (memoryIndex !== undefined) return memoryIndex;
    try {
      // E12-S36: the index reads "yesterday" on the engine's clock, the same day the answer is told it is.
      memoryIndex = MemoryIndex.open({ path: options.memoryIndex!.path, tenantId: options.memoryIndex!.tenantId, vaultPath, eagerRefresh: true, now: () => now().getTime(), ...(options.timeZone ? { timeZone: options.timeZone } : {}) });
    } catch (error) {
      if (error instanceof MemoryIndexTenantError) throw error;
      console.warn(`[memory-index] unavailable, using the scan search: ${error instanceof Error ? error.message : String(error)}`);
      memoryIndex = null;
    }
    return memoryIndex;
  };
  const queue = new WriteQueue(repo ? vaultPath : undefined, () => memoryIndex?.markDirty());
  const readSyncTtl = options.readSyncTtlMs ?? DEFAULT_READ_SYNC_TTL_MS;
  let lastSyncMs = Number.NEGATIVE_INFINITY;
  let lastTreelessCheckMs = Number.NEGATIVE_INFINITY;

  function assertRepositoryRevision(revision: VaultRevision): void {
    assertVault(repo);
    if (!revision.id || revision.provider !== repo.provider) {
      throw new Error(`published vault revision mismatch: expected ${repo.provider}, received ${revision.provider} ${revision.id || "(empty)"}`);
    }
    if (revision.provider === "google_drive") {
      if (revision.githubUrls !== undefined) {
        throw new Error("published Google Drive revision must not contain GitHub URLs");
      }
      if (revision.commitSha && revision.commitSha === revision.id) {
        throw new Error("published Google Drive revision id must remain independent from its Git bundle commit");
      }
    }
    for (const url of revision.urls) assertVaultProviderUrl(revision.provider, url);
  }

  function repositoryUrl(path: string, anchor?: string, revision?: VaultRevision): string {
    assertVault(repo);
    if (repo.provider === "github" && location.repo) {
      return githubUrl(
        revision?.commitSha ? { ...location, branch: revision.commitSha } : location,
        path,
        anchor,
      );
    }
    const url = repo.urlFor(path, anchor) ?? "";
    assertVaultProviderUrl(repo.provider, url);
    return url;
  }

  function repositorySourceRef(path: string, anchor?: string, revision?: VaultRevision): VaultSourceRef {
    assertVault(repo);
    const url = repositoryUrl(path, anchor, revision);
    return {
      path: anchor ? `${path}#${anchor}` : path,
      url,
      provider: repo.provider,
      ...(revision ? { revisionId: revision.id } : {}),
      ...(repo.provider === "github" ? { githubUrl: url } : {}),
    };
  }

  const sourceResolver = (path: string, anchor?: string) => repositorySourceRef(path, anchor);

  function publicationFields(
    revision: VaultRevision,
    refs: Array<{ path: string; anchor?: string }>,
  ): Pick<StoreResult, "revision" | "urls" | "commitSha" | "githubUrls"> {
    assertVault(repo);
    assertRepositoryRevision(revision);
    const urls = refs.map((ref) => repositoryUrl(ref.path, ref.anchor, revision)).filter(Boolean);
    const githubUrls = repo.provider === "github"
      ? refs.map((ref) => repositoryUrl(ref.path)).filter(Boolean)
      : undefined;
    const normalizedRevision: VaultRevision = {
      ...revision,
      urls,
      ...(repo.provider === "github" ? { githubUrls: githubUrls ?? [] } : {}),
    };
    return {
      revision: normalizedRevision,
      urls,
      ...(revision.commitSha ? { commitSha: revision.commitSha } : {}),
      ...(githubUrls ? { githubUrls } : {}),
    };
  }

  /**
   * Keep the read path fresh: pull from origin (throttled by readSyncTtl)
   * before serving a read. Runs through the write queue so a pull never
   * rebases over a store's half-written working tree. Offline is fine —
   * reads then serve the local clone, same as store's pull fallback.
   */
  const receiptEvidenceRef = (path: string): string => {
    const match = /^Inbox\/filing-(\d{4}-\d{2}-\d{2})-(e-[a-zA-Z0-9-]+)\.md$/.exec(path)!;
    return `Log/${match[1]}.md#^${match[2]}`;
  };

  /**
   * Content-free description of an interrupted filing: which condition holds,
   * which receipts and phases, and local HEAD vs the published revision.
   * With `tolerant` a provider failure is reported instead of thrown.
   */
  async function describeInterruptedFiling(tolerant: boolean): Promise<InterruptedFilingState> {
    assertVault(repo);
    const pending = await repo.pendingChanges();
    const receipts: InterruptedFilingState["receipts"] = [];
    const phaseOf = async (path: string): Promise<"prepared" | "ready" | "unreadable"> =>
      parseFilingReceiptEnvelope(await readFile(join(vaultPath, path), "utf8").catch(() => ""))?.phase ?? "unreadable";
    for (const change of pending) {
      if (isFilingReceiptPath(change.path)) receipts.push({ path: change.path, evidenceRef: receiptEvidenceRef(change.path), phase: await phaseOf(change.path), where: "pending_change" });
    }
    let headPublished: boolean | null = repo.isCurrentHeadPublished ? null : true;
    let error: string | undefined;
    let localHead: string | null = null;
    let publishedRevision: string | null = null;
    try {
      if (repo.isCurrentHeadPublished) headPublished = await repo.isCurrentHeadPublished();
      if (headPublished === false && repo.unpublishedPaths) {
        for (const path of await repo.unpublishedPaths()) {
          if (isFilingReceiptPath(path) && !receipts.some(receipt => receipt.path === path)) {
            receipts.push({ path, evidenceRef: receiptEvidenceRef(path), phase: await phaseOf(path), where: "unpublished_commit" });
          }
        }
      }
    } catch (cause) {
      if (!tolerant) throw cause;
      error = cause instanceof Error ? cause.message : String(cause);
    }
    if (headPublished === false || receipts.length) {
      localHead = await repo.currentRevision().then(revision => revision.commitSha ?? revision.id).catch(() => null);
      publishedRevision = repo.currentPublishedRevision ? await repo.currentPublishedRevision().then(revision => revision.commitSha ?? revision.id).catch(() => null) : null;
    }
    const conditions: InterruptedFilingState["conditions"] = [];
    if (pending.some(change => isFilingReceiptPath(change.path))) conditions.push("pending_receipt");
    if (headPublished === false) conditions.push("unpublished_head");
    return { interrupted: conditions.length > 0, conditions, receipts,
      otherPendingPaths: pending.filter(change => !isFilingReceiptPath(change.path)).length,
      localHead, publishedRevision, headPublished, ...(error ? { error } : {}) };
  }

  const guardLogged = new Map<string, number>();
  async function assertNoInterruptedFiling(): Promise<void> {
    if (!repo) return;
    const state = await describeInterruptedFiling(false);
    if (!state.interrupted) return;
    // One structured line per distinct state per minute: no vault content, no secrets.
    const signature = JSON.stringify([state.conditions, state.receipts.map(receipt => [receipt.path, receipt.phase]), state.localHead, state.publishedRevision]);
    const at = now().getTime();
    if (at - (guardLogged.get(signature) ?? 0) >= 60_000) {
      guardLogged.set(signature, at);
      console.warn(`[vault-recovery] writes blocked by filing_recovery_pending: ${JSON.stringify(state)}`);
    }
    throw new Error("filing_recovery_pending");
  }

  async function inspectInterruptedFiling(): Promise<InterruptedFilingState> {
    assertVault(repo);
    // Serialized behind any live write so an in-flight filing is never mistaken for an interrupted one.
    return queue.run(() => describeInterruptedFiling(true), "background");
  }

  async function recoverUnpublishedHead(): Promise<UnpublishedHeadRecovery> {
    assertVault(repo);
    const publish = repo.publishLocalHead;
    if (!publish) return "unsupported";
    return queue.run(async () => publish.call(repo), "background");
  }

  /**
   * EPIC-24 M31. Runs behind any live write under the vault lock, so what it sees is abandoned, never in flight.
   * Eligible only when the head is published, the sole block is pending receipts, and no receipt can be replayed
   * (all unreadable: the file is gone or cut off). Anything else is left to the replay path.
   */
  async function setAsideAbandonedChanges(): Promise<SetAsideAbandonedChanges> {
    assertVault(repo);
    const setAside = repo.setAsidePendingChanges;
    if (!setAside) return { status: "unsupported" };
    return queue.run(async (): Promise<SetAsideAbandonedChanges> => {
      const state = await describeInterruptedFiling(false);
      if (!state.interrupted) return { status: "clean" };
      const eligible = state.conditions.length === 1 && state.conditions[0] === "pending_receipt" && state.headPublished === true
        && state.receipts.length > 0 && state.receipts.every(receipt => receipt.phase === "unreadable" && receipt.where === "pending_change");
      if (!eligible) return { status: "not_eligible" };
      const kept = await setAside.call(repo);
      return kept ? { status: "set_aside", ref: kept.ref, paths: kept.paths, receipts: state.receipts.length } : { status: "clean" };
    }, "background");
  }

  async function evidenceEnrichInput(evidenceRef: string): Promise<EnrichEvidenceInput | null> {
    assertVault(repo);
    try {
      const entry = await getEvidenceEntry(vaultPath, evidenceRef, sourceResolver);
      return { evidenceRef, content: entry.content, source: entry.source,
        ...(entry.verbatim ? { verbatim: true } : {}),
        ...(entry.contentType ? { contentType: entry.contentType } : {}),
        ...(entry.capturedAt ? { capturedAt: entry.capturedAt } : {}),
        ...(entry.sourceId ? { sourceId: entry.sourceId } : {}) };
    } catch { return null; }
  }

  /** EPIC-24 M3: enrichment inputs for Log entries since `since` that are filed nowhere (read-only, background lane). */
  async function unfiledEvidence(since: string): Promise<EnrichEvidenceInput[]> {
    assertVault(repo);
    return queue.run(async () => (await unfiledEvidenceEntries(vaultPath, since, sourceResolver)).map((entry) => ({
      evidenceRef: entry.evidenceRef, content: entry.content, source: entry.source,
      ...(entry.verbatim ? { verbatim: true } : {}),
      ...(entry.contentType ? { contentType: entry.contentType } : {}),
      ...(entry.capturedAt ? { capturedAt: entry.capturedAt } : {}),
      ...(entry.sourceId ? { sourceId: entry.sourceId } : {}),
    })), "background");
  }

  // T7-F3: concurrent answers share one in-flight probe instead of locking each
  // other out, and a probe waits briefly for a short holder (another probe, a
  // read-sync pull). Before this, 2-3 parallel answers all hit a false "busy"
  // after their model call was billed. A probe joined while it holds the lock
  // still reads the current revision: no writer can commit until it releases.
  let sharedRevisionProbe: Promise<VaultRevision> | undefined;
  let readSyncInFlight: Promise<void> | undefined;
  async function safeReadRevision(): Promise<VaultRevision> {
    assertVault(repo);
    if (sharedRevisionProbe) return sharedRevisionProbe;
    // T7-F6: a read-sync pull is a short read-side holder (seconds on a Drive vault), never a filing:
    // wait for it, then probe, so an answer's own search_entries pull cannot make its reads "busy".
    const pull = readSyncInFlight;
    sharedRevisionProbe = (pull ? pull.catch(() => {}) : Promise.resolve())
      .then(() => withVaultWriteLock(vaultPath, async () => { await assertNoInterruptedFiling(); return repo.currentRevision(); },
        options.readLockWaitMs ?? DEFAULT_READ_LOCK_WAIT_MS))
      .finally(() => { sharedRevisionProbe = undefined; });
    return sharedRevisionProbe;
  }

  /** T7-F3: true when a long writer (filing) holds the vault, so a memory answer would be thrown away. */
  async function vaultReadBusy(): Promise<boolean> {
    if (!repo) return false;
    try { await safeReadRevision(); return false; }
    catch (error) { if (error instanceof VaultWriteBusyError) return true; throw error; }
  }

  /**
   * Tier-0 BM25 index first (E9-5a: $0, milliseconds, lineage on every hit); the
   * two-pass scan stays the fallback when the index is absent, fails or finds nothing.
   */
  async function rankedSearch(query: string, searchOptions: { agentLogs?: number } = {}): Promise<Hit[]> {
    return (await timedSearch(query, searchOptions)).hits;
  }

  async function timedSearch(query: string, searchOptions: { agentLogs?: number } = {}): Promise<{ hits: Hit[]; tier: "index" | "scan"; ms: number; index?: { rows: number; bytes: number; refreshMs: number; queryMs: number } }> {
    const started = performance.now();
    const ms = () => Math.round((performance.now() - started) * 10) / 10;
    const index = openMemoryIndex();
    if (index) {
      try {
        const hits = await index.search(query, undefined, searchOptions);
        if (hits.length > 0) {
          const elapsed = ms();
          const { rows, bytes } = index.stats();
          return { tier: "index", ms: elapsed, index: { rows, bytes, refreshMs: index.lastFreshMs, queryMs: index.lastQueryMs }, hits: hits.map((hit) => {
            const [base, anchor] = hit.path.split("#^");
            return {
              snippet: hit.snippet || hit.title,
              score: hit.score,
              matchPercent: hit.matchPercent,
              ...(hit.title ? { title: hit.title } : {}),
              ...sourceResolver(base!, anchor ? `^${anchor}` : undefined),
              path: hit.path,
              ...(hit.treePath ? { treePath: hit.treePath } : {}),
              indexKind: hit.kind,
              ...(hit.relation ? { relation: hit.relation } : {}),
              ...(hit.via ? { via: hit.via } : {}),
              ...(hit.unlinked ? { unlinked: true } : {}),
              ...(hit.unwritten ? { unwritten: hit.unwritten } : {}),
              ...(hit.private ? { private: hit.private } : {}),
            };
          }) };
        }
      } catch (error) {
        console.warn(`[memory-index] search failed, using the scan search: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const hits = await searchVault(vaultPath, query, sourceResolver);
    return { hits, tier: "scan", ms: ms() };
  }

  async function syncForRead(): Promise<VaultPullTiming | { kind: "recent" | "busy" } | undefined> {
    if (!repo) return undefined; // vaultless: nothing to pull
    if (now().getTime() - lastSyncMs < readSyncTtl) return { kind: "recent" };
    // Never block an interactive turn on a best-effort freshness pull. If a
    // write is in flight (especially a slow background librarian filing), serve
    // the local clone now and sync on a later read — blocking here let
    // background filing stall replies for minutes (#96). lastSyncMs is left
    // untouched so the next idle read retries the pull.
    if (queue.busy) return { kind: "busy" };
    let outcome: VaultPullTiming | { kind: "recent" | "busy" } | undefined = { kind: "busy" };
    const sync = queue.run(async () => {
      if (now().getTime() - lastSyncMs < readSyncTtl) { outcome = { kind: "recent" }; return; } // a queued turn already synced
      repo.lastPull = undefined;
      await (repo.pullForFiling ? repo.pullForFiling() : repo.pull()).catch(() => {});
      lastSyncMs = now().getTime();
      outcome = repo.lastPull;
    }, "interactive", { lockWaitMs: 0 }).catch(error => { if (!(error instanceof VaultWriteBusyError)) throw error; });
    readSyncInFlight = sync;
    try { await sync; } finally { if (readSyncInFlight === sync) readSyncInFlight = undefined; }
    return outcome;
  }

  function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  function truncateInline(value: string, maxChars: number): string {
    const clean = value.replace(/\s+/g, " ").trim();
    if (clean.length <= maxChars) return clean;
    return `${clean.slice(0, maxChars - 12).trimEnd()} [truncated]`;
  }

  function reportTokenCost(
    operation: TokenCostOperation,
    parts: string[],
    briefing?: Briefing,
    stage?: string,
  ): void {
    options.onTokenCost?.({
      operation,
      ...(stage ? { stage } : {}),
      estimatedInputTokens: estimateTokens(parts.join("\n\n")),
      estimatedBriefingTokens: briefing?.estimatedTokens ?? 0,
      briefingChars: briefing?.chars ?? 0,
      ...(briefing ? { briefingSections: briefing.sections } : {}),
    });
  }

  async function vaultBriefing(briefingOptions: { tree?: boolean } = {}): Promise<Briefing> {
    if (!repo) {
      // Vaultless (Console shell): no vault to map and no TOOL CONTRACT to enforce —
      // just the persona. The chat loop runs as plain assistant chat.
      const text = options.persona ?? "You are a helpful assistant. Be direct and concise.";
      const empty = { included: 0, total: 0, omitted: 0 };
      return {
        text,
        estimatedTokens: estimateTokens(text),
        chars: text.length,
        sections: { meaningPages: empty, evidenceLogs: empty, attachments: empty },
      };
    }
    const agents = await readFile(join(vaultPath, "AGENTS.md"), "utf8").catch(() => "");
    const tree = briefingOptions.tree ? await memoryTreeBriefing(vaultPath) : "";
    const snapshot = await scanVault(vaultPath);
    const allLogFiles = snapshot.files.filter((f) => f.startsWith("Log/"));
    const allAttachmentFiles = await listAttachmentFiles(vaultPath);
    const meaningPages = snapshot.pages.slice(0, MAX_BRIEFING_MEANING_PAGES);
    const logFiles = allLogFiles.slice(-MAX_BRIEFING_LOG_FILES);
    const attachmentFiles = allAttachmentFiles.slice(-MAX_BRIEFING_ATTACHMENTS);
    const index = meaningPages
      .map((p) => `${p.path} — ${p.title} [${p.tags.join(",")}]: ${truncateInline(p.summary, MAX_BRIEFING_SUMMARY_CHARS)}`)
      .join("\n");
    const logs = logFiles.join("\n");
    const attachments = attachmentFiles.join("\n");
    const sections: Briefing["sections"] = {
      meaningPages: {
        included: meaningPages.length,
        total: snapshot.pages.length,
        omitted: Math.max(0, snapshot.pages.length - meaningPages.length),
      },
      evidenceLogs: {
        included: logFiles.length,
        total: allLogFiles.length,
        omitted: Math.max(0, allLogFiles.length - logFiles.length),
      },
      attachments: {
        included: attachmentFiles.length,
        total: allAttachmentFiles.length,
        omitted: Math.max(0, allAttachmentFiles.length - attachmentFiles.length),
      },
    };
    const text = [
      options.persona ?? "You are Zeno, the user's personal memory agent. Answer questions about their knowledge vault.",
      // The index below is a map, not the territory — a weaker model will happily
      // answer from it and skip the tools. Make tool use a hard, non-negotiable
      // contract so search_vault/read_note actually fire on every vault question.
      [
        "TOOL CONTRACT — applies to every question about the vault's contents, no exceptions:",
        "1. You MUST call search_vault (or search_entries when available) BEFORE you write any answer. Do not narrate 'let me search' and then answer — actually call the tool first, then answer from its results.",
        "2. Base quotes, summaries and citations on actual source passages. search_entries includes successful bounded host reads for some entries; those passage bodies count as source reads. Use read_note for unread notes/logs or passage continuations. Never describe contents from titles or discovery snippets alone.",
        "3. The page/log/attachment lists in this briefing are ONLY a table of contents so you know what to search for and read. They are NOT a source you may quote, count, rank, or answer from. Anything you state about vault content must come from a tool result in THIS turn.",
        "4. To conclude something is absent, you must have run search_vault (and retried with different terms) this turn — never infer absence from this index.",
        "The only questions exempt are pure chit-chat with no reference to the user's notes, projects, logs, or memory.",
      ].join("\n"),
      "The vault has two tiers. Meaning pages (Projects/, Areas/, Notes/) hold distilled knowledge. The evidence tier holds the originals: Log/ daily files contain immutable receipts — verbatim transcripts, quotes, and source links (e.g. Google Drive URLs) — and _attachments/ holds raw artifacts (images, documents).",
      "For provenance questions (where is the original / audio / transcript / source?), read the Log file bodies and the '## Sources' section of meaning pages — that is where artifact locations live.",
      "Summaries are lossy. read_note returns bounded sections with extent, version, omittedBefore and nextCursor. Use query to locate a literal passage, or follow nextCursor with the same path to read onward. A partial read or unmatched query is not proof of absence. If the turn budget prevents full coverage, explicitly say coverage is partial rather than claiming the information does not exist.",
      "Cite sources inline as vault paths. Be direct and concise.",
      "Beyond the vault, you can call search_chats to search your own past conversations with the user across every channel (WhatsApp, web, CLI, MCP) — not just this thread. Use it when the user refers to something discussed earlier ('the issue we talked about', 'we were speaking about…', 'what did I say yesterday'), especially when it may have happened on a different channel than the one you're replying on. The current thread's recent turns are already in context; search_chats reaches older turns and other channels. The vault holds durable knowledge; chats are the running conversation — check both when a question could be answered by either.",
      agents ? `Vault doctrine:\n${agents}` : "",
      tree ? `MAP — memory tree, levels 0–1. Start here: pick the root a question belongs to, then search/read the pages under it. Search hits show their tree path; the host cites the path of every source you rely on.\n${tree}` : "",
      `MAP — meaning pages (${meaningPages.length}/${snapshot.pages.length}). A table of contents only; call search_vault/read_note to use any of these, and search_vault to reach the omitted ones:\n${index || "(none yet)"}`,
      `MAP — recent evidence logs (${logFiles.length}/${allLogFiles.length}). Filenames only; call read_note to see a log's contents, search_vault to reach older logs:\n${logs || "(none yet)"}`,
      `MAP — recent attachments (${attachmentFiles.length}/${allAttachmentFiles.length}). Paths only; search_vault reaches the omitted ones:\n${attachments || "(none yet)"}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    return { text, estimatedTokens: estimateTokens(text), chars: text.length, sections };
  }

  function readTools(pinnedRefs: readonly string[] = [], entrySearch?: AskOptions["entrySearch"], typedEntries = false, onSearchHits?: (hits: Hit[]) => Promise<string>, packSections = false, onReadBusy?: () => void, searchOptions: { agentLogs?: number } = {}): VaultReadTools {
    // Parallel tools in one turn share only the in-flight revision probe. They
    // must not mistake each other's brief lock for a background filing writer.
    let revisionProbe: Promise<VaultRevision> | undefined;
    // T7-F3: once this turn met a busy vault its answer is the retry line, so later
    // reads fail at once instead of each waiting for the lock again.
    let busySeen = false;
    const filingBusy = () => new Error("filing_in_progress: Memory filing is in progress. Please retry shortly; no coherent source was read.");
    const readRevision = (): Promise<VaultRevision> => {
      if (busySeen) return Promise.reject(filingBusy());
      if (revisionProbe) return revisionProbe;
      revisionProbe = safeReadRevision().catch(error => {
        if (error instanceof VaultWriteBusyError) { busySeen = true; onReadBusy?.(); throw filingBusy(); }
        throw error;
      }).finally(() => { revisionProbe = undefined; });
      return revisionProbe;
    };
    // searchChats is state-backed (conversation history), not vault-backed — it
    // works in every mode, so it is the one read tool a vaultless agent keeps.
    const searchChats = async (query: string) => {
      const hits = await state.searchConversations(query, { limit: 6 });
      if (hits.length === 0) return "no results";
      return hits
        .map((hit) => {
          const header = `[${channelName(hit.surface)}] ${hit.matchCount} matching message${
            hit.matchCount === 1 ? "" : "s"
          }, latest ${formatChatTimestamp(hit.lastAt)}`;
          const lines = hit.messages
            .map((m) => `  ${m.role === "user" ? "User" : "Zeno"} (${formatChatTimestamp(m.at)}): ${chatSnippet(m.text)}`)
            .join("\n");
          return `${header}\n${lines}`;
        })
        .join("\n\n");
    };
    // Vaultless (Console shell): omit the vault tools entirely so the loop never
    // advertises a tool it can't run. The LLM layer registers only what's present.
    if (!repo) return { searchChats };
    return {
      readFacts: async (input) => {
        const note = await getNote(vaultPath, input.path, sourceResolver);
        const revision = await readRevision();
        return JSON.stringify(await projectFacts({ ...input, path: note.path }, note.frontmatter.memoryFacts, now(), async ref => {
          const [path, anchor] = ref.split("#^") as [string, string];
          await getNote(vaultPath, path, sourceResolver); // containment/symlink guard shared with ordinary reads
          const entry = await getEvidenceEntry(vaultPath, ref, sourceResolver);
          return { ...entry, ...repositorySourceRef(path, `^${anchor}`, revision), path };
        }));
      },
      searchVault: async (query: string) => {
        const hits = await rankedSearch(query, searchOptions);
        if (hits.length === 0) return "no results";
        const context = onSearchHits ? await onSearchHits(hits) : "";
        return [hits.map((h) => `${h.path} (score ${h.score}) — ${h.snippet}`).join("\n"), context].filter(Boolean).join("\n\n");
      },
      ...(typedEntries ? { searchEntries: async (input: EntrySearchInput) => {
        const search = entrySearch ?? options.entrySearch;
        if (search) return JSON.stringify(await search(input));
        const entries = await searchEvidenceEntries(vaultPath, { limit: null }, sourceResolver);
        const page = paginateMemoryEntries(entries, { ...input, limit: input.limit ?? 20 }, vaultPath, input.cursor);
        return JSON.stringify({ entries: memoryEntrySummaries(page.entries), pagination: {
          hasMore: page.hasMore, nextCursor: page.nextCursor, snapshot: page.snapshot,
          matchedEntries: page.matchedEntries, scannedEntries: page.scannedEntries, scannedVaultEntries: entries.length,
          scannedReceiptJobs: 0, receiptEnrichmentAvailable: false, scope: "all-local-vault-evidence",
        } } satisfies EntrySearchResult);
      } } : {}),
      readNote: async (path: string, readOptions?: NoteReadOptions) => {
        const revision = await readRevision();
        const anchors = path.includes("#") ? [] : pinnedRefs
          .filter((ref) => normalizeMarkdownNotePath(ref.split("#")[0]!) === normalizeMarkdownNotePath(path))
          .map((ref) => ref.split("#^")[1]!);
        return JSON.stringify(await (packSections ? readNotePacket : readNotePassage)(vaultPath, path, readOptions,
          (sourcePath, anchor) => repositorySourceRef(sourcePath, anchor, revision),
          anchors.length > 0 ? anchors : undefined));
      },
      listPages: async () => {
        const snapshot = await scanVault(vaultPath);
        return snapshot.pages.map((p) => `${p.path} — ${p.title}: ${p.summary}`).join("\n") || "(none)";
      },
      searchChats,
    };
  }

  /** Vault-relative path guard for the work tools: no escapes, no evidence-tier writes. */
  function guardedPath(rel: string): string {
    const clean = normalize(rel).replaceAll("\\", "/");
    if (isAbsolute(clean) || clean.startsWith("..") || clean.startsWith(".git/")) {
      throw new Error(`path escapes the vault: ${rel}`);
    }
    if (clean.startsWith("Log/") || clean.startsWith("_attachments/")) {
      throw new Error(`evidence tier is immutable — ${clean} cannot be written, moved, or deleted`);
    }
    return clean;
  }

  function writeTools() {
    return {
      listFiles: async () => {
        const snapshot = await scanVault(vaultPath);
        const attachments = await listAttachmentFiles(vaultPath);
        return [...snapshot.files, ...attachments].sort().join("\n") || "(empty vault)";
      },
      writeNote: async (path: string, content: string) => {
        const clean = normalizeMarkdownNotePath(guardedPath(path));
        await mkdir(dirname(join(vaultPath, clean)), { recursive: true });
        await writeFile(join(vaultPath, clean), content.endsWith("\n") ? content : `${content}\n`);
        return `wrote ${clean}`;
      },
      moveNote: async (from: string, to: string) => {
        const cleanFrom = normalizeMarkdownNotePath(guardedPath(from));
        const cleanTo = normalizeMarkdownNotePath(guardedPath(to));
        await mkdir(dirname(join(vaultPath, cleanTo)), { recursive: true });
        await rename(join(vaultPath, cleanFrom), join(vaultPath, cleanTo));
        return `moved ${cleanFrom} -> ${cleanTo}`;
      },
      deleteNote: async (path: string) => {
        const clean = normalizeMarkdownNotePath(guardedPath(path));
        await rm(join(vaultPath, clean));
        return `deleted ${clean}`;
      },
    };
  }

  function shouldDigestForBacklog(input: StoreInput): boolean {
    if (input.source !== "drive" && input.source !== "whatsapp") return false;
    if (input.content.length > 1200) return true;
    return /\b(action|backlog|blocker|issue|launch|must|need(?:s|ed)?|next step|question|remember to|should|todo)\b/i.test(
      input.content,
    );
  }

  function slugifyTitle(title: string): string {
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 70);
    return slug || "candidate";
  }

  function candidateMarkdown(candidate: BacklogCandidate): string {
    const sourceRefs = candidate.source_refs
      .map((ref) => `- ${ref.path}${ref.url ? ` — ${ref.url}` : ""}`)
      .join("\n");
    const list = (items: string[]) => (items.length > 0 ? items.map((item) => `- ${item}`).join("\n") : "- None stated");
    return [
      "---",
      `title: ${JSON.stringify(candidate.title)}`,
      "status: proposed",
      `type: ${candidate.type}`,
      `owner: ${candidate.owner}`,
      `priority: ${candidate.priority}`,
      `difficulty: ${candidate.difficulty}`,
      `target_repo: ${JSON.stringify(candidate.target_repo ?? "")}`,
      `labels: ${JSON.stringify(candidate.suggested_labels)}`,
      "---",
      "",
      `# ${candidate.title}`,
      "",
      candidate.summary,
      "",
      "## Context",
      candidate.context || "None stated",
      "",
      "## Acceptance Criteria",
      list(candidate.acceptance_criteria),
      "",
      "## Dependencies",
      list(candidate.dependencies),
      "",
      "## Open Questions",
      list(candidate.open_questions),
      "",
      "## Sources",
      sourceRefs || "- None",
      "",
    ].join("\n");
  }

  function ensureCandidateSources(candidates: BacklogCandidate[], sourceRefs: BacklogSourceRef[]): BacklogCandidate[] {
    return candidates.map((candidate) => ({
      ...candidate,
      source_refs: candidate.source_refs.length > 0 ? candidate.source_refs : sourceRefs,
    }));
  }

  function assertBacklogSourceRef(ref: BacklogSourceRef): void {
    assertVault(repo);
    if (ref.provider === "google_drive") assertVaultProviderUrl(ref.provider, ref.url);
    if (ref.githubUrl !== undefined && (repo.provider !== "github" || ref.provider !== "github")) {
      throw new Error("Google Drive backlog sources must not contain GitHub compatibility URLs");
    }
  }

  async function collectBacklogSource(input: BacklogDigestInput): Promise<{ content: string; sourceRefs: BacklogSourceRef[] }> {
    if (input.rawText?.trim()) {
      const sourceRefs = (input.sourceRefs ?? []).map((source) => "url" in source
        ? source
        : { path: source.path, url: source.githubUrl, provider: "github" as const, githubUrl: source.githubUrl });
      return { content: input.rawText.trim(), sourceRefs };
    }

    if (input.memoryPath?.trim()) {
      const note = await getNote(vaultPath, input.memoryPath.trim(), sourceResolver);
      return {
        content: note.body,
        sourceRefs: [{
          path: note.path,
          url: note.url,
          provider: note.provider,
          ...(note.revisionId ? { revisionId: note.revisionId } : {}),
          ...(note.githubUrl !== undefined ? { githubUrl: note.githubUrl } : {}),
        }],
      };
    }

    if (input.query?.trim()) {
      const hits = (await searchVault(vaultPath, input.query.trim(), sourceResolver)).slice(0, 5);
      const notes = await Promise.all(hits.map((hit) => getNote(vaultPath, hit.path, sourceResolver)));
      return {
        content: notes.map((note) => `# ${note.path}\n${note.body}`).join("\n\n"),
        sourceRefs: notes.map((note) => ({
          path: note.path,
          url: note.url,
          provider: note.provider,
          ...(note.revisionId ? { revisionId: note.revisionId } : {}),
          ...(note.githubUrl !== undefined ? { githubUrl: note.githubUrl } : {}),
        })),
      };
    }

    throw new Error("digestBacklog requires rawText, memoryPath, or query");
  }

  async function writeBacklogCandidates(candidates: BacklogCandidate[]): Promise<BacklogDigestResult["written"]> {
    const written: BacklogDigestResult["written"] = [];
    const stamp = now().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!;
      const path = `Backlog/${stamp}-${String(index + 1).padStart(2, "0")}-${slugifyTitle(candidate.title)}.md`;
      await mkdir(dirname(join(vaultPath, path)), { recursive: true });
      await writeFile(join(vaultPath, path), candidateMarkdown(candidate));
      written.push({ ...repositorySourceRef(path), title: candidate.title });
    }
    return written;
  }

  function pinBacklogSource(ref: BacklogSourceRef, revision: VaultRevision): BacklogSourceRef {
    assertVault(repo);
    assertBacklogSourceRef(ref);
    if (ref.provider !== repo.provider) return ref;
    const marker = ref.path.indexOf("#");
    const path = marker < 0 ? ref.path : ref.path.slice(0, marker);
    const anchor = marker < 0 ? undefined : ref.path.slice(marker + 1);
    const pinned = repositorySourceRef(path, anchor, revision);
    return {
      ...pinned,
      ...(repo.provider === "github" && ref.provider === "github" && ref.githubUrl !== undefined
        ? { githubUrl: ref.githubUrl }
        : {}),
    };
  }

  async function digestBacklog(input: BacklogDigestInput): Promise<BacklogDigestResult> {
    assertVault(repo);
    if (input.write) {
      return queue.run(async () => {
        await assertNoInterruptedFiling();
        await repo.pull().catch(() => {});
        lastSyncMs = now().getTime();
        const source = await collectBacklogSource(input);
        source.sourceRefs.forEach(assertBacklogSourceRef);
        const extracted = await llm.extractBacklog(source);
        const candidates = ensureCandidateSources(extracted.candidates, source.sourceRefs);
        candidates.flatMap((candidate) => candidate.source_refs).forEach(assertBacklogSourceRef);
        if (candidates.length === 0) {
          return { candidates, written: [], skipped: [{ reason: "no backlog candidates found" }], source_refs: source.sourceRefs };
        }
        const written = await writeBacklogCandidates(candidates);
        const revision = await repo.commitAndPublish(`backlog: propose ${candidates.length} item${candidates.length === 1 ? "" : "s"}`);
        const pinnedWritten = written.map((item) => ({
          ...pinBacklogSource(item, revision),
          title: item.title,
        }));
        const publication = publicationFields(revision, written.map((item) => ({ path: item.path })));
        const sourceRefs = source.sourceRefs.map((ref) => pinBacklogSource(ref, revision));
        const pinnedCandidates = candidates.map((candidate) => ({
          ...candidate,
          source_refs: candidate.source_refs.map((ref) => pinBacklogSource(ref, revision)),
        }));
        return {
          candidates: pinnedCandidates,
          ...publication,
          written: pinnedWritten,
          skipped: [],
          source_refs: sourceRefs,
        };
      });
    }

    await syncForRead();
    const source = await collectBacklogSource(input);
    source.sourceRefs.forEach(assertBacklogSourceRef);
    const extracted = await llm.extractBacklog(source);
    const candidates = ensureCandidateSources(extracted.candidates, source.sourceRefs);
    candidates.flatMap((candidate) => candidate.source_refs).forEach(assertBacklogSourceRef);
    return {
      candidates,
      written: [],
      skipped: input.write === false ? [] : [{ reason: "write not requested; returned proposed candidates only" }],
      source_refs: source.sourceRefs,
    };
  }

  function formatDigestResult(result: BacklogDigestResult): string {
    return [
      `Backlog candidates: ${result.candidates.length}`,
      ...result.candidates.map((candidate, index) => {
        const sources = candidate.source_refs.map((ref) => ref.path).join(", ");
        return `${index + 1}. [${candidate.priority}/${candidate.type}/${candidate.status}] ${candidate.title}${sources ? ` — ${sources}` : ""}`;
      }),
      ...(result.written.length > 0
        ? ["Written:", ...result.written.map((item) => `- ${item.path}${item.url ? ` (${item.url})` : ""}`)]
        : []),
      ...(result.skipped.length > 0
        ? ["Skipped:", ...result.skipped.map((item) => `- ${item.title ? `${item.title}: ` : ""}${item.reason}`)]
        : []),
    ].join("\n");
  }

  function defaultRepo(): string {
    return location.repo ?? "";
  }

  function noExternalTool(name: string): string {
    return JSON.stringify({
      error: {
        code: "github_connection_required",
        message: `Connect GitHub before using ${name}. Memory and local Markdown backlog tools remain available.`,
      },
    });
  }

  function buildTaskTools(surface: Surface, record?: (action: TaskingAction) => void, rawEvidence?: TaskingInput["rawEvidence"]): VaultTaskTools {
    const sameTurnMutations = new Map<string, Promise<string>>();
    let capture: Promise<StoreResult> | undefined;
    const recordAction = (
      tool: string,
      input: Record<string, unknown>,
      result: string,
      mutationAttempt = false,
    ) => {
      record?.({
        tool,
        input,
        result,
        ...(mutationAttempt ? { mutationAttempt: true } : {}),
      });
    };
    // Mutation tools must leave a recorded action whether they succeed OR throw,
    // so the reply can be reconciled against what really happened — a failed
    // create must never be narratable as success. The error is still re-thrown
    // so the LLM tool layer surfaces it to the model as before.
    const runMutation = async (tool: string, input: Record<string, unknown>, run: () => Promise<string>): Promise<string> => {
      const key = `${tool}:${stableJson(input)}`;
      const existing = sameTurnMutations.get(key);
      if (existing) return existing;
      const pending = (async () => {
        try {
          const result = await run();
          recordAction(tool, input, result, true);
          return result;
        } catch (err) {
          sameTurnMutations.delete(key);
          if (isGithubConnectionRequiredError(err)) {
            const result = JSON.stringify({ error: { code: err.code, message: err.message } });
            recordAction(tool, input, result, true);
            return result;
          }
          recordAction(tool, input, `ERROR: ${(err as Error).message}`, true);
          throw err;
        }
      })();
      sameTurnMutations.set(key, pending);
      return pending;
    };
    return {
      githubAvailable: Boolean(options.taskingTools),
      captureNote: (content: string, hints?: string[]) => {
        // A single inbound turn has one immutable original, even if the model
        // repeats the tool with different summaries or invokes it concurrently.
        if (capture) return capture;
        capture = (async () => {
          const input: StoreInput = {
            content: rawEvidence?.content ?? content, source: surface, verbatim: true,
            hints: [...(hints ?? []), ...(rawEvidence?.hints ?? [])],
          };
          let saved: StoreResult;
          try {
            saved = await captureEvidence(input);
          } catch (error) {
            recordAction("capture", {}, "ERROR: Durable evidence capture was not confirmed.", true);
            throw error;
          }
          let organization: NonNullable<StoreResult["organization"]> = { status: "not_queued", reason: "queue_unavailable" };
          if (options.enqueueEnrichment) {
            try {
              const job = await options.enqueueEnrichment({ ...input, evidenceRef: saved.evidenceRef }, `enrich:${saved.evidenceRef}`);
              if (!job.id?.trim()) throw new Error("missing_enrichment_job");
              organization = { status: "queued", jobId: job.id };
            } catch {
              // Raw custody succeeded. Never turn a queue failure into a false
              // 'nothing changed' reply, or launch an untracked fallback write.
              organization = { status: "not_queued", reason: "enqueue_failed" };
            }
          }
          const result = { ...saved, organization };
          recordAction("capture", {}, JSON.stringify(result), true);
          return result;
        })();
        return capture;
      },
      proposeTask: async (objective: string) => {
        if (!repo) return "Vault tasks are unavailable on this agent (it has no vault).";
        const proposal = await work({ objective });
        recordAction("proposeVaultTask", { objective }, proposal.text);
        return proposal.text;
      },
      executeTask: async (objective: string, plan: string) => {
        if (!repo) return "Vault tasks are unavailable on this agent (it has no vault).";
        const executed = await work({ objective, plan });
        const text = [
          executed.mode === "failed" ? "FAILED (rolled back, nothing saved)" : "DONE",
          executed.text,
          ...(executed.revision ? [`saved revision: ${executed.revision.provider}:${executed.revision.id}`] : []),
          ...(executed.commitSha ? [`commit: ${executed.commitSha}`] : []),
          ...(executed.changedPaths?.length ? [`changed: ${executed.changedPaths.join(", ")}`] : []),
        ].join("\n");
        recordAction("executeVaultTask", { objective, plan }, text, true);
        return text;
      },
      digestBacklog: async (input: BacklogDigestInput) => {
        if (!repo) {
          return {
            candidates: [],
            written: [],
            skipped: [{ reason: "Vault-backed digest is unavailable on this agent (it has no vault)." }],
            source_refs: [],
          } satisfies BacklogDigestResult;
        }
        const result = await digestBacklog(input);
        recordAction("runDigest", { ...input }, formatDigestResult(result));
        return result;
      },
      createIssue: async (input) => {
        // Stamp the chat channel this ticket was opened from (whatsapp/telegram)
        // as an `origin:` label, so the backlog monitor's later proactive pings
        // ("Codex working on #N", needs-review, blocked, merged) go back to the
        // SAME channel instead of always defaulting to WhatsApp. Only push-capable
        // chat surfaces are stamped; web/cli/mcp have no proactive channel and
        // fall back to the default notify target.
        const originLabels = surface === "whatsapp" || surface === "telegram" ? [`origin:${surface}`] : [];
        const normalized = { ...input, repo: input.repo || defaultRepo(), labels: normalizeCreateIssueLabels([...(input.labels ?? []), ...originLabels]) };
        return runMutation("createIssue", normalized, () =>
          options.taskingTools
            ? options.taskingTools.createIssue({
                title: normalized.title,
                body: normalized.body,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
                labels: normalized.labels,
              })
            : Promise.resolve(noExternalTool("createIssue")),
        );
      },
      labelIssue: async (input) => {
        const normalized = { ...input, repo: input.repo || defaultRepo(), labels: normalizeLabelIssueLabels(input.labels) };
        return runMutation("labelIssue", normalized, () =>
          options.taskingTools
            ? options.taskingTools.labelIssue({
                issueNumber: normalized.issueNumber,
                labels: normalized.labels,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
              })
            : Promise.resolve(noExternalTool("labelIssue")),
        );
      },
      // Revise an existing ticket in place. The underlying ExternalTaskingTools
      // (githubApp.editGithubIssue) normalizes labels and enforces the same
      // queue/merge gates as createIssue/labelIssue: this can never set
      // status:queued or status:approved-merge, so editing a ticket can revise
      // scope/body/status without escalating execution.
      editIssue: async (input) => {
        const nonBlank = (value: string | undefined): string | undefined => (value?.trim() ? value : undefined);
        const normalized = {
          ...input,
          repo: input.repo || defaultRepo(),
          title: nonBlank(input.title),
          body: nonBlank(input.body),
          comment: nonBlank(input.comment),
          status: nonBlank(input.status),
          stateReason: nonBlank(input.stateReason) as typeof input.stateReason | undefined,
        };
        return runMutation("editIssue", normalized, () =>
          options.taskingTools
            ? options.taskingTools.editIssue({
                issueNumber: normalized.issueNumber,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
                ...(normalized.title !== undefined ? { title: normalized.title } : {}),
                ...(normalized.body !== undefined ? { body: normalized.body } : {}),
                ...(normalized.labelsAdd ? { labelsAdd: normalized.labelsAdd } : {}),
                ...(normalized.labelsRemove ? { labelsRemove: normalized.labelsRemove } : {}),
                ...(normalized.labelsSet ? { labelsSet: normalized.labelsSet } : {}),
                ...(normalized.comment ? { comment: normalized.comment } : {}),
                ...(normalized.status !== undefined ? { status: normalized.status } : {}),
                ...(normalized.state !== undefined ? { state: normalized.state } : {}),
                ...(normalized.stateReason !== undefined ? { stateReason: normalized.stateReason } : {}),
              })
            : Promise.resolve(noExternalTool("editIssue")),
        );
      },
      closeIssue: async (input) => {
        const normalized = { ...input, repo: input.repo || defaultRepo() };
        return runMutation("closeIssue", normalized, () =>
          options.taskingTools
            ? options.taskingTools.closeIssue({
                issueNumber: normalized.issueNumber,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
                ...(normalized.comment ? { comment: normalized.comment } : {}),
                ...(normalized.notPlanned ? { notPlanned: true } : {}),
              })
            : Promise.resolve(noExternalTool("closeIssue")),
        );
      },
      queueExecution: async (input) => {
        const normalized = { ...input, repo: input.repo || defaultRepo() };
        return runMutation("queueExecution", normalized, () =>
          options.taskingTools
            ? options.taskingTools.queueExecution({
                target: normalized.target,
                title: normalized.title,
                context: normalized.context,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
              })
            : Promise.resolve(noExternalTool("queueExecution")),
        );
      },
      approveExecution: async (input) => {
        const normalized = { ...input, repo: input.repo || defaultRepo() };
        return runMutation("approveExecution", normalized, () =>
          options.taskingTools
            ? options.taskingTools.approveExecution({
                executionId: normalized.executionId,
                ...(normalized.finalContent ? { finalContent: normalized.finalContent } : {}),
                ...(normalized.repo ? { repo: normalized.repo } : {}),
              })
            : Promise.resolve(noExternalTool("approveExecution")),
        );
      },
      queryBacklog: async (query?: string) => {
        const result = options.taskingTools
          ? await options.taskingTools.queryBacklog(query)
          : formatDigestResult(await digestBacklog({ query: query || "open backlog and issue status" }));
        recordAction("queryBacklog", query ? { query } : {}, result);
        return result;
      },
      serviceBacklog: async (query?: string) => {
        const result = options.taskingTools
          ? await options.taskingTools.serviceBacklog(query)
          : ["Backlog servicing runner is not wired in this engine instance.", "Eligible set from backlog query:", await buildTaskTools(surface).queryBacklog(query)].join(
              "\n",
            );
        recordAction("serviceBacklog", query ? { query } : {}, result);
        return result;
      },
      // The ONLY path that sets status:queued — promotes proposed→queued on
      // explicit human approval relayed through chat (#58). No label
      // normalization (unlike createIssue/labelIssue, which can never queue);
      // promotion IS the approval.
      approveQueue: async (input: { repo: string; issueNumbers: number[] }) => {
        const normalized = { ...input, repo: input.repo || defaultRepo() };
        return runMutation("approveQueue", normalized, () =>
          options.taskingTools
            ? options.taskingTools.approveQueue({
                issueNumbers: normalized.issueNumbers,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
              })
            : Promise.resolve(noExternalTool("approveQueue")),
        );
      },
      // The ONLY path that sets status:approved-merge — promotes
      // needs-review→approved-merge on explicit human approval relayed through
      // chat. Zenod never merges; this just trips the gate the controller
      // (monitor) watches to merge the PR on green CI.
      approveMerge: async (input: { repo: string; issueNumbers: number[] }) => {
        const normalized = { ...input, repo: input.repo || defaultRepo() };
        return runMutation("approveMerge", normalized, () =>
          options.taskingTools
            ? options.taskingTools.approveMerge({
                issueNumbers: normalized.issueNumbers,
                ...(normalized.repo ? { repo: normalized.repo } : {}),
              })
            : Promise.resolve(noExternalTool("approveMerge")),
        );
      },
    };
  }

  /**
   * The librarian work loop — propose (read-only plan) then execute (approved
   * plan, validated, one durable revision per objective). The model arranges
   * the working tree; this function guarantees what lands: lint + evidence
   * immutability, publication or full rollback. Same contract as store, wider verbs.
   */
  async function work(input: WorkInput): Promise<WorkResult> {
    assertVault(repo);
    if (!input.plan) {
      await syncForRead();
      const briefing = await vaultBriefing();
      reportTokenCost("work", [briefing.text, input.objective], briefing, "proposal");
      const result = await llm.work(
        { objective: input.objective, vaultBriefing: briefing.text },
        readTools(),
      );
      return { mode: "proposal", text: result.text, committed: false };
    }

    return queue.run(async (): Promise<WorkResult> => {
      await assertNoInterruptedFiling();
      await repo.pull().catch(() => {});
      lastSyncMs = now().getTime();

      const briefing = await vaultBriefing();
      let loopInput = {
        objective: input.objective,
        plan: input.plan,
        vaultBriefing: briefing.text,
      } as import("../llm/types.js").WorkLoopInput;

      for (let attempt = 0; attempt <= WORK_RETRIES; attempt++) {
        reportTokenCost(
          "work",
          [
            briefing.text,
            input.objective,
            input.plan ?? "",
            ...(loopInput.previousErrors?.map((e) => `${e.path} [${e.rule}] ${e.message}`) ?? []),
          ],
          briefing,
          attempt === 0 ? "execute" : "retry",
        );
        const result = await llm.work(loopInput, readTools(), writeTools());

        const changes = await repo.pendingChanges();
        if (changes.length === 0) {
          return { mode: "executed", text: result.text, committed: false, changedPaths: [] };
        }

        const lintTargets = changes.filter((c) => c.path.endsWith(".md") && c.after !== null).map((c) => c.path);
        const report = await lintVault(vaultPath, lintTargets);
        const errors = [...report.errors, ...checkEvidenceImmutability(changes)];

        if (errors.length === 0) {
          const summary = result.text.split("\n")[0]?.slice(0, 120) || input.objective.slice(0, 120);
          const revision = await repo.commitAndPublish(`work: ${summary}`);
          const changedPaths = changes.map((c) => c.path);
          return {
            mode: "executed",
            text: result.text,
            committed: true,
            ...publicationFields(revision, changedPaths.map((path) => ({ path }))),
            changedPaths,
          };
        }

        if (attempt === WORK_RETRIES) {
          await repo.discardChanges();
          return {
            mode: "failed",
            text: `rolled back — validation failed after ${WORK_RETRIES + 1} attempts: ${errors
              .map((e) => `${e.path} [${e.rule}] ${e.message}`)
              .join("; ")}`,
            committed: false,
          };
        }
        loopInput = { ...loopInput, previousErrors: errors };
      }
      throw new Error("unreachable");
    });
  }

  async function writeInboxStub(content: string, question: string, evidenceRef: string): Promise<string> {
    const stamp = now().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const path = `Inbox/needs-filing-${stamp}.md`;
    const stub = [
      "---",
      "status: needs-filing",
      `question: ${JSON.stringify(question)}`,
      `evidence: ${JSON.stringify(evidenceRef)}`,
      "---",
      "",
      content.trimEnd(),
      "",
    ].join("\n");
    await mkdir(dirname(join(vaultPath, path)), { recursive: true });
    await writeFile(join(vaultPath, path), stub);
    return path;
  }

  function uncertaintyBlock(
    content: string,
    question: string,
    evidence: Awaited<ReturnType<typeof appendEvidence>>,
    confidence: number,
  ): string {
    const normalizedQuestion = question
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ");
    const quotedContent = content
      .trimEnd()
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    return [
      `## Unverified capture — ${evidence.date}  ^uc-${evidence.anchor}`,
      "#filing/uncertain",
      `> [!question] ${normalizedQuestion}`,
      `> Evidence: [[${evidence.date}#^${evidence.anchor}]] · confidence ${confidence.toFixed(2)}`,
      "",
      "> [!quote] Captured content",
      quotedContent,
      "",
    ].join("\n");
  }

  function storePublication(
    revision: VaultRevision,
    evidencePath: string,
    evidenceAnchor: string | undefined,
    pagePaths: string[],
  ): Pick<StoreResult, "revision" | "urls" | "commitSha" | "githubUrls" | "evidenceUrl" | "pageUrls"> {
    const evidenceUrl = repositoryUrl(evidencePath, evidenceAnchor, revision);
    const pageUrls = pagePaths.map((path) => repositoryUrl(path, undefined, revision)).filter(Boolean);
    return {
      ...(evidenceUrl ? { evidenceUrl } : {}),
      pageUrls,
      ...publicationFields(revision, [
        { path: evidencePath, ...(evidenceAnchor ? { anchor: evidenceAnchor } : {}) },
        ...pagePaths.map((path) => ({ path })),
      ]),
    };
  }

  async function evidenceResult(
    entry: { evidenceRef: string; path: string },
    revision: VaultRevision,
    filing: StoreResult["filing"] = "pending",
  ): Promise<StoreResult> {
    return {
      evidenceRef: entry.evidenceRef,
      pagesTouched: [],
      ...storePublication(revision, entry.path, undefined, []),
      filing,
    };
  }

  async function classifyMeaning(snapshot: Awaited<ReturnType<typeof scanVault>>, input: ClassifyInput, sourceContent: string, exhaustedRetry = false, decisions?: ClassificationDecisions) {
    const result = await classifyCandidates({ classify: async (bounded: ClassifyInput) => {
      const classifyInput=decisions?decisions.input(bounded):bounded;
      reportTokenCost("classify", [bounded.sourcePassages ? JSON.stringify(bounded.sourcePassages) : bounded.content, bounded.sourcePassages ? "" : bounded.context ?? "", ...bounded.hints,
        bounded.pageIndex.map((page) => `${page.path} | ${page.title} | ${page.tags.join(",")} | ${page.summary}`).join("\n"), bounded.tagVocabulary.join(","),classifyInput.retryDecisions?JSON.stringify(classifyInput.retryDecisions):""], undefined, "bounded-candidates");
      const raw = await llm.classify(classifyInput);
      if (decisions && raw.topics) {
        const retained = decisions.accept(raw);
        try { checkAssignedPassageCoverage(retained, sourceContent, bounded, false); }
        catch (error) {
          if (!(error instanceof ClassificationSourceCoverageError)) throw error;
          const reviewed = reviewedSourceSpans(sourceContent, retained, {range:bounded.sourceRange!,passages:bounded.sourcePassages!});
          decisions.coveragePending(bounded.sourcePassages!.filter(passage=>passage.start>=bounded.sourceRange!.start && passage.end<=bounded.sourceRange!.end
            && retained.passageReviews?.some(review=>review.passageId===passage.id && review.status==="assigned")
            && !reviewed.some(span=>span.start===passage.start && span.end===passage.end)).map(passage=>passage.id));
        }
        return decisions.result()!;
      }
      const routed = checkTopicDestinations(raw, exhaustedRetry);
      const addressed = checkTopicSourceAddresses(routed, sourceContent, bounded, exhaustedRetry);
      return checkAssignedPassageCoverage(addressed, sourceContent, bounded, exhaustedRetry);
    } }, vaultPath, snapshot, input);
    return decisions ? decisions.settled(result) : result;
  }

  async function composeMeaning(input: ComposePageInput) {
    // A private page (family, people, health, own money) is flagged as it is filed (E15-S2).
    return flagPrivatePage(vaultPath, input.path, await composeFocusedPage({ composePage: async (bounded: ComposePageInput) => {
      reportTokenCost("compose", [bounded.path, bounded.currentContent ?? bounded.template, bounded.evidenceEntry,
        bounded.citation, bounded.linkHints.join(" ")], undefined, "focused-section");
      return llm.composePage(bounded);
    } }, input));
  }

  /** Shared bounded classifier for synchronous stores and capture-first enrichment. */
  async function classifySource(snapshot: Awaited<ReturnType<typeof scanVault>>, config: Awaited<ReturnType<typeof loadBrainConfig>>,
    input: StoreInput, captured: boolean, onlyRanges?: Array<{ start: number; end: number }>, retryTopics?: import("../llm/types.js").ClassificationTopic[]): Promise<Classification> {
    const windows = sourceWindows(input);
    const segments = windows.map(window => window.content);
    const entities = verbatimEntityCandidates(segments.join(""));
    const classifications: Classification[] = [];
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      if (onlyRanges && !onlyRanges.some(range => range.start === windows[segmentIndex]!.range.start && range.end === windows[segmentIndex]!.range.end)) continue;
      const segment = segments[segmentIndex]!;
      let classified: Classification | null = null;
      let lastError: unknown;
      const host:ClassifyInput={content:segment,sourceRange:windows[segmentIndex]!.range,sourcePassages:windows[segmentIndex]!.passages,hints:[],pageIndex:snapshot.pages,tagVocabulary:config.tags};
      const decisions=new ClassificationDecisions(input.content,host,retryTopics?.filter(topic=>topic.sourceRange?.start===host.sourceRange!.start&&topic.sourceRange?.end===host.sourceRange!.end));
      for (let attempt = 0; attempt <= CLASSIFY_RETRIES; attempt += 1) {
        const hints = [
          ...(input.hints ?? []),
          ...(lastError instanceof Error && lastError.message === "classify: structured_output_invalid" ? [COMPACT_CLASSIFICATION_RETRY_HINT] : []),
          ...(lastError instanceof ClassificationDestinationError ? [DESTINATION_CORRECTION_HINT] : []),
          ...(lastError instanceof ClassificationSourceAddressError ? [SOURCE_ADDRESS_CORRECTION_HINT] : []),
          ...(lastError instanceof ClassificationSourceCoverageError ? [SOURCE_COVERAGE_CORRECTION_HINT] : []),
          ...(captured ? ["Stage 2: raw capture is complete, but organizing this evidence is NOT complete. Extract and route every substantive proposition now, including repeated ideas. Capture status never justifies evidence_only; reconciliation decides whether to add or link its source."] : []),
          ...(segments.length > 1
            ? [`Long capture segment ${segmentIndex + 1}/${segments.length}; identify every subject in this segment.`]
            : []),
          ...(entities.length > 0
            ? [`Preserve these source spellings verbatim when uncertain: ${entities.join(", ")}`]
            : []),
        ];
        try {
          classified = await classifyMeaning(snapshot, {
            content: segment,
            sourcePassages: windows[segmentIndex]!.passages,
            sourceRange: windows[segmentIndex]!.range,
            context: windows[segmentIndex]!.context,
            hints,
            pageIndex: snapshot.pages,
            tagVocabulary: config.tags,
          }, input.content, attempt === CLASSIFY_RETRIES, decisions);
          if (!decisions.failed || attempt === CLASSIFY_RETRIES) break;
          lastError = classified.topics?.some(topic=>topic.question?.includes("classification_source_address_invalid")) ? new ClassificationSourceAddressError()
            : classified.topics?.some(topic=>topic.question?.includes("classification_assigned_passage_unsupported")) ? new ClassificationSourceCoverageError() : new ClassificationDestinationError();
        } catch (error) {
          lastError = error;
          decisions.unavailable(error);
          classified = decisions.result();
        }
      }
      if (classified) classified = safeCandidateClassification(classified,snapshot,!!lastError || !!snapshot.catalogCoverage?.unreadable.length);
      if (!classified && segments.length > 1) classified = {
        confidence: 0, summary: "classification pending", tags: [], pages: [], topics: [{
          topic: `Unclassified segment ${segmentIndex + 1}`, summary: "classification pending", evidenceQuotes: [segment],
          confidence: 0, disposition: "needs_clarification", pages: [], classificationFailed: true, retryDiscovery:true,
          question:lastError instanceof Error && /^classify: [a-z_]+$/.test(lastError.message) ? lastError.message.replace("classify: ","classification_") : "classification_unavailable",
        }],
      };
      if (!classified) throw lastError ?? new Error("classification returned no result");
      if ((segments.length > 1 || input.semanticRange || llm.reconcile) && !classified.topics) classified.topics = [{
        topic: classified.summary, summary: classified.summary, evidenceQuotes: [segment],
        confidence: classified.confidence, disposition: classified.disposition ?? "integrate_page",
        pages: classified.pages, ...(classified.question ? { question: classified.question } : {}),
      }];
      if (classified.topics) {
        classified.topics = classified.topics.map((topic) => ({ ...topic,
          // An explicit known destination is a routing decision, not permission to
          // discard its idea as already known. Reconciliation decides novelty.
          // Never infer missing paths or increase the classifier's confidence.
          disposition: llm.reconcile && topic.disposition === "evidence_only" && topic.pages.length > 0
            && topic.pages.every(page => page.action === "update" && snapshot.pages.some(known => known.path === page.path))
            ? "append_compact_note" as const : topic.disposition,
          sourceRange: windows[segmentIndex]!.range, sourcePassages: windows[segmentIndex]!.passages }))
          // Exact, valid support wholly in neighbor context belongs to its owning
          // window. Malformed/ambiguous assignments remain visible as pending.
          .filter(topic => !resolveTopicSpans(input.content, topic).nonOwnedContext);
      }
      classified.reviewedSourceSpans = reviewedSourceSpans(input.content, classified, windows[segmentIndex]!);
      classified.passageReviews = ownedFilingReviews(classified,windows[segmentIndex]!);
      classifications.push(classified);
    }
    return mergeSegmentClassifications(classifications);
  }

  /** File independently validated topic assignments; a failed page cannot erase another page or raw evidence. */
  async function fileTopicAssignments(
    content: string, evidenceRef: string, logPath: string, classification: Classification,
    snapshot: Awaited<ReturnType<typeof scanVault>>, config: Awaited<ReturnType<typeof loadBrainConfig>>, evidenceLine?: number, semanticRange?: StoreInput["semanticRange"],
    filingPlan?: { input: EnrichEvidenceInput; baseRevision: VaultRevision; prior?: FilingReceipt },
  ): Promise<StoreResult> {
    assertVault(repo);
    type Outcome = NonNullable<StoreResult["topics"]>[number];
    const outcomes: Outcome[] = [];
    const addCandidates=new Map<string,import("./reconciliation.js").ReconciliationAddCandidate>();
    const groups = new Map<string, { page: Classification["pages"][number]; outcomes: Outcome[]; facts: FactProposal[] }>();
    for (const topic of classification.topics ?? []) {
      const { spans: identitySpans, supportSpans, invalid } = resolveTopicSpans(content, topic, {
        completePropositions: !!topic.evidenceAssignments?.length && topic.pages.length > 0
          && (topic.disposition === "integrate_page" || topic.disposition === "append_compact_note"),
        semanticRange,
      });
      const spans = supportSpans ?? identitySpans;
      const pages = [...new Map(topic.pages.map((page) => {
        const path = normalizeMarkdownNotePath(page.path);
        return [path, { ...page, path }];
      })).values()];
      const uncertain = invalid || !Number.isFinite(topic.confidence) || topic.confidence < config.confidenceThreshold
        || topic.disposition === "needs_clarification" || (topic.disposition !== "evidence_only" && !pages.length);
      topic.ideaId ??= reconciliationIdeaId(evidenceRef,(classification.topics??[]).indexOf(topic),topic.topic,identitySpans);
      if(!invalid && !topic.classificationFailed && !topic.retryDiscovery)for(const span of identitySpans){
        const id=`source:${span.start}:${span.end}`;
        const candidate=addCandidates.get(id)??{id,start:span.start,end:span.end,text:content.slice(span.start,span.end),ideaIds:[]};
        if(!candidate.ideaIds.includes(topic.ideaId))candidate.ideaIds.push(topic.ideaId);
        addCandidates.set(id,candidate);
      }
      const outcome: Outcome = {
        topic: topic.topic, ideaId:topic.ideaId,evidenceRef, sourceSpans: spans.sort((a, b) => a.start - b.start),
        confidence: Number.isFinite(topic.confidence) ? Math.max(0, Math.min(1, topic.confidence)) : 0, disposition: topic.disposition, pages: pages.map((page) => page.path), filedPages: [],
        status: topic.classificationFailed ? "pending" : uncertain ? "uncertain" : "filed",
        ...(topic.classificationFailed ? { reason: topic.question ?? "classification_unavailable" } : uncertain ? { reason: invalid ? "source_assignment_invalid" : topic.question ?? "filing_needs_clarification" } : {}),
      };
      const priorOutcome = filingPlan?.prior?.outcomes.find(item => item.ideaId === topic.ideaId);
      if (priorOutcome && !filingPlan?.prior?.classification.topics.find(previous=>previous.ideaId===topic.ideaId)?.classificationFailed) Object.assign(outcome, structuredClone(priorOutcome));
      else if (filingPlan && !uncertain && topic.disposition !== "evidence_only") { outcome.status = "pending"; outcome.reason = "filing_not_started"; }
      outcomes.push(outcome);
      if (uncertain || topic.disposition === "evidence_only" || priorOutcome?.status === "filed" || priorOutcome?.status === "uncertain") continue;
      for (const page of pages.filter(page => !outcome.filedPages.includes(page.path))) {
        const group = groups.get(page.path) ?? { page, outcomes: [], facts: [] };
        if (groups.has(page.path) && page.aliases?.length) group.page = { ...group.page, aliases: [...(group.page.aliases ?? []), ...page.aliases] };
        group.outcomes.push(outcome);
        group.facts.push(...(topic.facts ?? []).filter(fact => spans.some(span => content.slice(span.start, span.end).includes(fact.statement))));
        groups.set(page.path, group);
      }
    }
    // Exact identity evidence, not broad passage discovery or qualifier envelopes,
    // determines which original source remains visibly unassigned in the receipt.
    const uncovered = unassignedFilingSpans(content,classification,semanticRange);
    if (uncovered.length) outcomes.push({ topic: "Unassigned source content", evidenceRef, sourceSpans: uncovered,
      confidence: 0, disposition: "needs_clarification", pages: [], filedPages: [], status: "uncertain", reason: "source_not_assigned" });
    let receipt: FilingReceipt | undefined;
    const receiptPath = filingPlan ? filingReceiptPath(evidenceRef) : undefined;
    const checkpoint = async (phase: "prepared" | "ready" = "prepared") => {
      if (!filingPlan || !receiptPath) return;
      filingPlan.input.assertActive?.();
      await assertFilingTarget(vaultPath, receiptPath, true);
      receipt = sealFilingReceipt({ version: 1, evidenceRef, inputFingerprint: filingInputFingerprint(filingPlan.input),
        baseRevision: filingPlan.baseRevision, phase,
        classification: freezeFilingClassification(classification as Classification & { topics: FrozenTopic[] }),
        outcomes: structuredClone(outcomes), files: phase === "ready" ? slimFilingFiles(receipt?.files ?? {}) : receipt?.files ?? {} });
      await mkdir(join(vaultPath, "Inbox"), { recursive: true });
      const absolute = join(vaultPath, receiptPath); const temporary = join(vaultPath, ".git", "zenod-filing-receipt.tmp");
      await writeFile(temporary, renderFilingReceipt(receipt)); await rename(temporary, absolute);
    };
    const prepareFile = async (path: string, before: string | null, after: string) => {
      if (!filingPlan) return;
      await assertFilingTarget(vaultPath, path);
      if (!receipt) await checkpoint();
      // A page written twice in one filing (a re-routed memory joining another
      // topic's page) keeps the hash of its content before this filing.
      // (null there means the page is new, and stays so on its second write.)
      const planned = receipt!.files[path];
      const beforeHash = planned ? planned.beforeHash : publicationContentHash(before);
      const afterHash = publicationContentHash(after);
      if (afterHash === beforeHash) delete receipt!.files[path];
      else receipt!.files[path] = { beforeHash, after, afterHash };
      await checkpoint();
    };
    await checkpoint();
    const factEvidence = await getEvidenceEntry(vaultPath, evidenceRef, sourceResolver);
    const touched: string[] = [];
    const citation = `[[${logPath.slice(4, -3)}#^${evidenceRef.split("#^")[1]}]]`;
    const template = await readFile(join(vaultPath, "_templates/Area.md"), "utf8").catch(() => DEFAULT_TEMPLATE);
    type PageGroup = { page: Classification["pages"][number]; outcomes: Outcome[]; facts: FactProposal[] };
    type GroupPlan = { currentContent: string | null; linkHints: string[]; sources?: Array<{id:string;start:number;end:number;text:string}>;
      prepared?: ReturnType<typeof prepareReconciliation>; operations?: Promise<import("./reconciliation.js").ReconciliationOperation[]> };
    /** Everything a page's filing reads before it writes: link hints and, with a reconciler, its bounded request. */
    const planGroup = async (path: string, group: PageGroup, currentContent: string | null, sourceSpans: Array<{start:number;end:number}>, assignedEvidence: string): Promise<GroupPlan> => {
      const linkHints = await relevantLinks(vaultPath, snapshot, path, assignedEvidence);
      if (!llm.reconcile) return { currentContent, linkHints };
      const requiredType = MEANING_FOLDERS[path.split("/")[0] ?? ""]!;
      // Each existing per-page reconciliation gets its own bounded packet;
      // unrelated destinations must not consume this target's context budget.
      const atomicContext = await branchContext(vaultPath, snapshot, group.outcomes.map(outcome => ({
        topic: outcome.topic, query: outcome.sourceSpans.map(span => content.slice(span.start,span.end)).join("\n"), paths:[path],
      })));
      if (currentContent !== null && !atomicContext.branches.some(branch => branch.path === path)) throw new Error("branch_context_unavailable");
      // Adjacent ASR ideas can have overlapping complete context envelopes.
      // Union host ranges before chunking so the source table stays coherent;
      // immutable idea identity remains based on the original assignments.
      const sourceRanges: Array<{start:number;end:number}> = [];
      for (const span of sourceSpans) {
        const previous=sourceRanges.at(-1);
        if(previous && span.start<=previous.end) previous.end=Math.max(previous.end,span.end);
        else sourceRanges.push({start:span.start,end:span.end});
      }
      const sources = sourceRanges.flatMap(span => {
        const chunks: Array<{id:string;start:number;end:number;text:string}> = [];
        for (let start = span.start; start < span.end;) {
          let end = Math.min(span.end, start + 1600);
          if (/^[\uDC00-\uDFFF]$/.test(content[end] ?? "")) end--;
          chunks.push({id:`source:${start}:${end}`,start,end,text:content.slice(start,end)}); start=end;
        }
        return chunks;
      });
      const prepared = prepareReconciliation({path,raw:currentContent,sourceContent:content,title:group.page.title,type:requiredType,today:todayString(now()),evidence:factEvidence,sources,facts:group.facts,context:atomicContext,links:linkHints,repositoryRevision:await repo.currentRevision(),
        addCandidates:[...addCandidates.values()].map(candidate=>({...candidate,ideaIds:candidate.ideaIds.filter(id=>group.outcomes.some(outcome=>outcome.ideaId===id))})).filter(candidate=>candidate.ideaIds.length>0),
        completedIdeaIds:filingPlan?.prior?.outcomes.filter(outcome=>outcome.filedPages.includes(path)).map(outcome=>outcome.ideaId!).filter(Boolean) ?? [],
        ideas:group.outcomes.map(outcome=>({id:outcome.ideaId!,topic:outcome.topic,...(outcome.reason && outcome.reason!=="filing_not_started" ? {priorFailure:outcome.reason.slice(0,240)} : {}),sourceIds:sources.filter(source=>outcome.sourceSpans.some(span=>source.start<span.end&&source.end>span.start)).map(source=>source.id)}))});
      return { currentContent, linkHints, sources, prepared };
    };
    /**
     * E15-Q4: on a long note one reconcile call per page, one after another, took most of a 14-minute
     * filing. Before any page is written, plan every page and start its reconcile call, at most
     * RECONCILE_CONCURRENCY at a time; the pages are then filed one by one in the same order as before,
     * each with its own call's answer. The calls and writes are the same; each page is planned on the
     * memory as it was before this note, not after the note's earlier pages were written.
     */
    const plannedGroups = new Map<string, GroupPlan>();
    const planAhead = async () => {
      if (!llm.reconcile || groups.size < 2) return;
      const limit = boundedConcurrency(RECONCILE_CONCURRENCY);
      for (const [path, group] of groups) {
        if (!MEANING_FOLDERS[path.split("/")[0] ?? ""] || isAbsolute(path) || path.split("/").includes("..") || path.includes("\\")) continue;
        const currentContent = await readFile(join(vaultPath, path), "utf8").catch(() => null);
        if (currentContent === null) continue;
        const sourceSpans = [...new Map(group.outcomes.flatMap((outcome) => outcome.sourceSpans).map((span) => [`${span.start}:${span.end}`, span])).values()].sort((a, b) => a.start - b.start);
        try {
          const plan = await planGroup(path, group, currentContent, sourceSpans, sourceSpans.map((span) => content.slice(span.start, span.end)).join("\n\n"));
          if (plan.prepared?.request.ideas.length) {
            const request = plan.prepared.request;
            plan.operations = limit(() => llm.reconcile!(request));
            plan.operations.catch(() => undefined); // its failure is reported when the page is filed
          }
          plannedGroups.set(path, plan);
        } catch {
          // The page plans again when it is filed and reports its own failure there.
        }
      }
    };
    const fileGroup = async (path: string, group: PageGroup): Promise<void> => {
      if (!MEANING_FOLDERS[path.split("/")[0] ?? ""] || isAbsolute(path) || path.split("/").includes("..") || path.includes("\\")) {
        for (const outcome of group.outcomes) { outcome.status = "pending"; outcome.reason = "invalid_meaning_path"; }
        return;
      }
      const priorFile = receipt?.files[path];
      const restoreFile = () => { if (!receipt) return; if (priorFile) receipt.files[path] = priorFile; else delete receipt.files[path]; };
      const absolute = join(vaultPath, path);
      const currentContent = await readFile(absolute, "utf8").catch(() => null);
      let lastWrittenContent: string | null = null;
      const previousOutcomes = group.outcomes.map(outcome => structuredClone(outcome));
      try {
        if (group.page.action === "update" && currentContent === null) throw new Error("update_target_missing");
        const folder = path.split("/")[0] ?? "";
        const requiredType = MEANING_FOLDERS[folder];
        if (!requiredType || isAbsolute(path) || path.split("/").includes("..")) throw new Error("invalid_meaning_path");
        const sourceSpans = [...new Map(group.outcomes.flatMap((outcome) => outcome.sourceSpans).map((span) => [`${span.start}:${span.end}`, span])).values()].sort((a, b) => a.start - b.start);
        const assignedEvidence = sourceSpans.map((span) => content.slice(span.start, span.end)).join("\n\n");
        const pageClassification: Classification = { tags: classification.tags,
          summary: group.outcomes.map((outcome) => outcome.topic).join("; "), pages: [group.page],
          confidence: Math.min(...group.outcomes.map((outcome) => outcome.confidence)) };
        // E15-Q4: a page planned before the loop (its reconcile call already running) is used as planned.
        const planned = plannedGroups.get(path);
        const plan = planned && planned.currentContent === currentContent ? planned
          : await planGroup(path, group, currentContent, sourceSpans, assignedEvidence);
        const linkHints = plan.linkHints;
        if (llm.reconcile) {
          if (!plan.prepared || !plan.sources) throw new Error("reconciliation_unavailable");
          const { sources, prepared } = plan;
          if(prepared.request.ideas.length)reportTokenCost("compose",[JSON.stringify(prepared.request)],undefined,"atomic-reconciliation");
          // A page that does not exist yet has nothing to reconcile against.
          // Asking the reconciler to relate ideas to an absent branch subject only
          // ever returns CLARIFY, which left every new-page filing pending forever.
          const operations = prepared.request.ideas.length
            ? currentContent === null ? newPageAdditions(prepared) : await (plan.operations ?? llm.reconcile(prepared.request))
            : [];
          const reconciled = await applyReconciliation(prepared,operations);
          for (const outcome of group.outcomes) {
            const sourceIds=sources.filter(source => outcome.sourceSpans.some(span => source.start < span.end && source.end > span.start)).map(source=>source.id);
            const pending=reconciled.pending.filter(item=>item.ideaIds.includes(outcome.ideaId!));
            outcome.appliedOperationIds=[...new Set([...(outcome.appliedOperationIds??[]),...reconciled.appliedOperations.filter(operation=>operation.ideaIds.includes(outcome.ideaId!)).map(operation=>operation.id)])];
            const retryable = pending.filter(item=>item.reason!=="conflict_retained");
            if (retryable.length) {outcome.status="pending";outcome.reason=retryable.map(item=>item.reason).join("; ");}
            else {
              if (!outcome.filedPages.includes(path)) outcome.filedPages.push(path);
              if (pending.some(item=>item.reason==="conflict_retained")) outcome.uncertainPages=[...new Set([...(outcome.uncertainPages??[]),path])];
              const complete=outcome.pages.every(page=>outcome.filedPages.includes(page));
              outcome.status=complete ? outcome.uncertainPages?.length ? "uncertain" : "filed" : "pending";
              if (outcome.status === "filed") delete outcome.reason;
              else if (outcome.uncertainPages?.length) outcome.reason="conflict_retained";
            }
          }
          // EPIC-20: the plan lists a page only when it is written. A new page with nothing applied comes back
          // as "" (not null); planned and never written, that receipt could never publish and blocked every save.
          const changed = reconciled.content !== currentContent && reconciled.appliedOperationIds.length > 0;
          if (changed) {
            reconciled.content = await flagPrivatePage(vaultPath, path, boundExistingSummary(reconciled.content));
            await prepareFile(path, currentContent, reconciled.content);
          }
          // The model's awaited work cannot overwrite a page changed since context preparation.
          if ((await readFile(absolute,"utf8").catch(() => null)) !== currentContent) throw new Error("reconciliation_revision_changed");
          if (changed) {
            filingPlan?.input.assertActive?.();
            await mkdir(dirname(absolute),{recursive:true});
            await writeFile(absolute,reconciled.content); lastWrittenContent=reconciled.content;
            const report=await lintVault(vaultPath,[path]);
            if (report.errors.length || checkEvidenceImmutability(await repo.pendingChanges()).length) throw new Error("reconciliation_validation_failed");
            touched.push(path);
          }
          await checkpoint();
          return;
        }
        let previousErrors: import("../types.js").LintError[] | undefined;
        let valid = false;
        for (let attempt = 0; attempt <= COMPOSE_RETRIES; attempt += 1) {
          const compact = group.outcomes.every((outcome) => outcome.disposition === "append_compact_note");
          if (compact && currentContent === null) throw new Error("compact_target_missing");
          const next = compact
            ? `${boundExistingSummary(currentContent!)}\n\n## Captured update — ${todayString(now())}\n\n${assignedEvidence.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${citation}\n`
            : await composeMeaning({ path, currentContent, template, evidenceEntry: assignedEvidence, citation,
              classification: pageClassification, tagVocabulary: config.tags, today: todayString(now()), requiredType, linkHints,
              ...(previousErrors ? { previousErrors } : {}) });
          await mkdir(dirname(absolute), { recursive: true });
          lastWrittenContent = await flagPrivatePage(vaultPath, path, appendMemoryFacts(compact ? appendAliasEvidence(next, group.page, assignedEvidence, citation) : next, currentContent, group.facts, factEvidence, assignedEvidence));
          for (const outcome of group.outcomes) { if (!outcome.filedPages.includes(path)) outcome.filedPages.push(path); outcome.status = outcome.pages.every(page => outcome.filedPages.includes(page)) ? "filed" : "pending"; if (outcome.status === "filed") delete outcome.reason; }
          await prepareFile(path, currentContent, lastWrittenContent);
          filingPlan?.input.assertActive?.();
          await writeFile(absolute, lastWrittenContent);
          const report = await lintVault(vaultPath, [path]);
          previousErrors = [...report.errors, ...checkEvidenceImmutability(await repo.pendingChanges())];
          if (!previousErrors.length) { valid = true; break; }
        }
        if (!valid) throw new Error("composition_validation_failed");
        touched.push(path);
        for (const outcome of group.outcomes) { if (!outcome.filedPages.includes(path)) outcome.filedPages.push(path); outcome.status = outcome.pages.every(page => outcome.filedPages.includes(page)) ? "filed" : "pending"; if (outcome.status === "filed") delete outcome.reason; }
        await checkpoint();
      } catch (error) {
        // Restore only this page. Evidence and independently successful pages remain intact.
        if (lastWrittenContent !== null && (await readFile(absolute,"utf8").catch(() => null)) === lastWrittenContent) {
          if (currentContent === null) await rm(absolute, { force: true });
          else await writeFile(absolute, currentContent);
        }
        restoreFile();
        group.outcomes.forEach((outcome, index) => { Object.assign(outcome, previousOutcomes[index]); outcome.appliedOperationIds = previousOutcomes[index]!.appliedOperationIds ?? []; outcome.uncertainPages = previousOutcomes[index]!.uncertainPages ?? []; });
        for (const outcome of group.outcomes) { outcome.filedPages = outcome.filedPages.filter(page => page !== path); outcome.status = "pending"; outcome.reason = error instanceof Error && /^(reconciliation_|branch_context_)/.test(error.message) ? error.message : "page_filing_failed"; }
      }
    };
    await planAhead();
    for (const [path, group] of groups) await fileGroup(path, group);
    plannedGroups.clear();
    // E12-S8 (S6 round 5, cause "rejected, then dropped"): a memory never ends only in
    // the filing receipt. A topic the reconciler rejected for its page is classified
    // again without that page and filed where it fits. Failing that, a topic the
    // organiser could not place, or one still pending on its last attempt, becomes a
    // provisional leaf under the closest tree node (vaults with a Tree.md); the weekly
    // sweep reviews it and roots still emerge from content (EPIC-9 L-1).
    const rejectedForPage = REJECTED_FOR_PAGE_RE;
    const finalAttempt = !!filingPlan?.prior;
    const unplaced = outcomes.filter(outcome => outcome.ideaId && !outcome.filedPages.length && outcome.sourceSpans.length
      && outcome.disposition !== "evidence_only" && outcome.status !== "filed"
      && !["source_not_assigned", "source_assignment_invalid", "invalid_meaning_path"].includes(outcome.reason ?? "")
      && !classification.topics?.find(topic => topic.ideaId === outcome.ideaId)?.classificationFailed
      && (rejectedForPage.test(outcome.reason ?? "") || (outcome.status === "uncertain" && !outcome.uncertainPages?.length)
        || (finalAttempt && outcome.status === "pending")));
    for (const outcome of unplaced) {
      const why = outcome.reason ?? "filing_needs_clarification";
      const text = outcome.sourceSpans.map(span => content.slice(span.start, span.end)).join("\n\n");
      const rejectedPages = rejectedForPage.test(why) ? [...outcome.pages] : [];
      // E12-S20: the subject page a rescued leaf hangs beside. A page the reconciler rejected as another
      // subject is no anchor; the re-route's own pick is. A point that failed for another reason keeps its page.
      let anchors = rejectedPages.length ? [] : [...outcome.pages];
      if (rejectedPages.length) {
        try {
          const rerouted = await classifyCandidates({ classify: async (bounded: ClassifyInput) => {
            reportTokenCost("classify", [bounded.content, ...bounded.hints, bounded.pageIndex.map(page => `${page.path} | ${page.title} | ${page.summary}`).join("\n")], undefined, "reroute-rejected");
            return llm.classify(bounded);
          } }, vaultPath, snapshot, { content: text, hints: [rerouteHint(outcome.topic, rejectedPages, snapshot)], pageIndex: snapshot.pages, tagVocabulary: config.tags }, rejectedPages);
          const page = (rerouted.topics ?? [rerouted])
            .filter(topic => Number.isFinite(topic.confidence) && topic.confidence >= config.confidenceThreshold
              && (topic.disposition === "integrate_page" || topic.disposition === "append_compact_note"))
            .flatMap(topic => topic.pages.map(page => ({ ...page, path: normalizeMarkdownNotePath(page.path) })))
            .find(page => !rejectedPages.includes(page.path));
          if (page) {
            const before = structuredClone(outcome);
            Object.assign(outcome, { pages: [page.path], reroutedFrom: rejectedPages, status: "pending", reason: `rerouted after ${why}`.slice(0, 240) });
            await fileGroup(page.path, { page, outcomes: [outcome], facts: [] });
            if (outcome.status === "filed") { await checkpoint(); continue; }
            if (!rejectedForPage.test(outcome.reason ?? "")) anchors = [page.path];
            Object.assign(outcome, before, { filedPages: before.filedPages });
          }
        } catch (error) {
          console.warn(`[librarian] re-route unavailable for a rejected topic of ${evidenceRef}: ${(error as Error).message}`);
        }
      }
      if (!(await readTree(vaultPath))) continue;
      // E22-S5: a one-off note ("And the reply now done.") stays in the Log only; it makes no file.
      if (isOneOff(content)) continue;
      const writes = new TrackedWrites(vaultPath);
      const treeIndex = await buildTreeIndex(vaultPath);
      const leafAnchors = [...new Set(anchors.map(normalizeMarkdownNotePath))];
      // E22-S6: the pages this same note already reached (its other points, a leaf it made a moment ago).
      const notePages = [...new Set(outcomes.filter(other => other !== outcome).flatMap(other => other.filedPages))];
      // E22-S6: with no page of its own and only a weak word match, the classifier picks among the root topics first.
      let fallback: NodeChoice | null = null;
      if (!(await notePageChoice(vaultPath, treeIndex, `${outcome.topic}\n\n${text}`, notePages, evidenceRef)) && !anchorNode(treeIndex, leafAnchors)) {
        const byWords = await chooseTreeNode(vaultPath, treeIndex, `${outcome.topic}\n\n${text}`, { rootsOnly: true });
        if (!byWords || byWords.weak) {
          fallback = await pickRootTopic(vaultPath, treeIndex, { title: outcome.topic, content: text, note: content }, async (bounded: ClassifyInput) => {
            reportTokenCost("classify", [bounded.content, ...bounded.hints, bounded.pageIndex.map(page => `${page.path} | ${page.title} | ${page.summary}`).join("\n")], undefined, "root-topic-pick");
            return llm.classify(bounded);
          }, { threshold: Math.min(config.confidenceThreshold, ROOT_PICK_MIN_CONFIDENCE), tags: config.tags });
        }
      }
      // E12-S20: a rescued memory hangs on the branch of its subject page when that page is in the tree;
      // otherwise under a top-level branch, never deep under a page that only shares a word with it.
      const leaf = await writeProvisionalLeaf(vaultPath, treeIndex,
        { title: outcome.topic, content: text, evidenceRef, reason: why, today: todayString(now()) }, writes,
        { rootsOnly: true, anchors: leafAnchors, notePages, fallback }).catch(() => null);
      const written = leaf ? await readFile(join(vaultPath, leaf.path), "utf8").catch(() => null) : null;
      // EPIC-20: a page that already quotes the point is returned unwritten: its bytes on disk are the "before"
      // (null only for a page this call created), so it is not planned as a change that never happens.
      const original = leaf ? writes.original(leaf.path) : null;
      const before = original === undefined ? written : original;
      await writes.revert();
      if (!leaf || written === null) continue;
      // A rescued note under a private branch is private too (E15-S2).
      const after = await flagPrivatePage(vaultPath, leaf.path, written);
      const absolute = join(vaultPath, leaf.path);
      const priorFile = receipt?.files[leaf.path];
      try {
        // Same order as page filing: the receipt holds the approved bytes before the page changes.
        await prepareFile(leaf.path, before, after);
        filingPlan?.input.assertActive?.();
        await mkdir(dirname(absolute), { recursive: true });
        await writeFile(absolute, after);
        if ((await lintVault(vaultPath, [leaf.path])).errors.length || checkEvidenceImmutability(await repo!.pendingChanges()).length) throw new Error("provisional_leaf_validation_failed");
      } catch (error) {
        if ((await readFile(absolute, "utf8").catch(() => null)) === after) {
          if (before === null) await rm(absolute, { force: true }); else await writeFile(absolute, before);
        }
        if (receipt) { if (priorFile) receipt.files[leaf.path] = priorFile; else delete receipt.files[leaf.path]; }
        console.warn(`[librarian] provisional leaf unavailable for ${evidenceRef}: ${(error as Error).message}`);
        continue;
      }
      Object.assign(outcome, { ...(rejectedPages.length ? { reroutedFrom: rejectedPages } : {}), pages: [leaf.path], filedPages: [leaf.path],
        status: "uncertain", reason: `${leaf.grown ? "grown_topic" : "provisional_leaf"}: ${why}`.slice(0, 240) });
      if (!touched.includes(leaf.path)) touched.push(leaf.path);
      await checkpoint();
    }
    const unresolved = outcomes.filter((outcome) => outcome.status !== "filed");
    // Stable per-evidence record preserves assignments and unresolved names without polluting candidate pages.
    if (!filingPlan && unresolved.length) {
      const recordPath = `Inbox/filing-${logPath.slice(4, -3)}-${evidenceRef.split("#^")[1]}.md`;
      const record = ["---", "status: filing-record", `evidence: ${JSON.stringify(evidenceRef)}`, "---", "", "# Topic filing receipt", "",
        "```json", JSON.stringify(outcomes, null, 2), "```", "",
        ...unresolved.map((outcome) => `## ${outcome.topic} (${outcome.status})\n\n${outcome.sourceSpans.map((span) => content.slice(span.start, span.end)).join("\n\n")}\n`)].join("\n");
      await mkdir(join(vaultPath, "Inbox"), { recursive: true });
      await writeFile(join(vaultPath, recordPath), record);
      touched.push(recordPath);
    }
    await checkpoint("ready");
    if (receiptPath) touched.push(receiptPath);
    const pendingChanges = await repo.pendingChanges();
    const revision = pendingChanges.length
      ? filingPlan && receiptPath ? await repo.commitAndPublish(`memory: topic filing ${classification.summary}`, {
        expectedRevision: filingPlan.baseRevision, receiptPath,
        expectedFiles: Object.fromEntries([...Object.entries(receipt!.files).map(([path, file]) => [path, file.afterHash]), [receiptPath, publicationContentHash(renderFilingReceipt(receipt!))]]),
        ...(filingPlan.input.assertActive ? { assertActive: filingPlan.input.assertActive } : {}),
      }) : await commitFiling(`memory: topic filing ${classification.summary}`, { evidenceRef, content, confidence: pageConfidences(outcomes) })
      : await repo.currentRevision();
    return { evidenceRef, pagesTouched: touched, ...storePublication(revision, logPath, evidenceLine ? `L${evidenceLine}` : undefined, touched), topics: outcomes,
      filing: outcomes.some((outcome) => outcome.status === "pending") ? "pending" : unresolved.length ? "uncertain" : "filed" };
  }

  /**
   * Capture is deliberately boring: one immutable Log append and one durable publication.
   * It performs no classification, composition, or semantic recognition, so a
   * transport can truthfully acknowledge custody before expensive filing.
   */
  async function captureEvidence(input: StoreInput): Promise<StoreResult> {
    assertVault(repo);
    return queue.run(async () => {
      await assertNoInterruptedFiling();
      await repo.pull().catch(() => {
        // offline or empty remote — proceed against the local clone
      });
      lastSyncMs = now().getTime();

      if (input.sourceId) {
        const existing = (await searchEvidenceEntries(vaultPath, {
          source: input.source,
          ...(input.contentType ? { contentType: input.contentType } : {}),
          sourceId: input.sourceId,
          limit: 1,
        }, sourceResolver))[0];
        if (existing) return evidenceResult(existing, await repo.currentRevision());
      }

      const evidence = await appendEvidence(
        vaultPath,
        input.content,
        input.source,
        input.verbatim ?? false,
        now(),
        {
          ...(input.contentType ? { contentType: input.contentType } : {}),
          ...(input.capturedAt ? { capturedAt: input.capturedAt } : {}),
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
        },
      );
      const evidenceRef = `${evidence.logPath}#^${evidence.anchor}`;
      const revision = await repo.commitAndPublish(`memory: capture ${input.contentType ?? "evidence"}`);
      return {
        evidenceRef,
        pagesTouched: [],
        ...storePublication(revision, evidence.logPath, `L${evidence.line}`, []),
        filing: "pending",
      };
    }, "interactive");
  }

  /**
   * Background-only semantic filing for evidence that is already immutable.
   * The typed classifier is a spend gate: only integrate_page may call the
   * full-page composer. Evidence-only captures require no second commit.
   */
  function receiptFilingResult(receipt: FilingReceipt, revision: VaultRevision, paths: string[] = []): StoreResult {
    const logPath = receipt.evidenceRef.split("#^")[0]!;
    return { evidenceRef: receipt.evidenceRef, pagesTouched: paths,
      ...storePublication(revision, logPath, undefined, paths), topics: receipt.outcomes,
      filing: receipt.outcomes.some(outcome => outcome.status === "pending") ? "pending"
        : receipt.outcomes.some(outcome => outcome.status !== "filed") ? "uncertain" : "filed" };
  }

  /** EPIC-9 E9-2b rule 5: in a vault with a Tree.md, an agent ops report becomes one dated rollup line on its project node. */
  const rolledUp = new Set<string>();
  /** Enrichment results that settled without a page after a successful classification (reason by result). */
  const noPageFilings = new WeakMap<StoreResult, string>();
  async function fileOpsRollup(content: string, evidenceRef: string, source: string | null | undefined): Promise<string | null> {
    assertVault(repo);
    if (!isAgentOpsReport(content, source) || !(await readTree(vaultPath))) return null;
    const writes = new TrackedWrites(vaultPath);
    try {
      const page = await appendOpsRollup(vaultPath, await buildTreeIndex(vaultPath), { content, evidenceRef }, writes);
      if (!page) return null;
      // Judged on the line it adds: an error the page already had is not the rollup's (E12-S15).
      const errors = [...await newLintErrors(vaultPath, [page], (path) => writes.original(path)), ...checkEvidenceImmutability(await repo.pendingChanges())];
      if (errors.length > 0) throw new Error(errors.map((entry) => `${entry.path} [${entry.rule}] ${entry.message}`).join("; "));
      rolledUp.add(evidenceRef);
      return page;
    } catch (error) {
      // Undo only the rollup; the caller keeps the report in the Log (keepReportInLog), never on a topic page.
      await writes.revert();
      console.warn(`[librarian] ops rollup unavailable for ${evidenceRef}: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * E12-S15: in a vault with a Tree.md, an agent report whose rollup is unavailable
   * stays in the Log with a `filed: log only (agent report, kept in the Log)` line. It is
   * never topic-filed onto the person's pages: that fallback is how reports kept
   * reaching them after the E9-2h filter. A tree-less vault files as before.
   */
  async function keepReportInLog(evidenceRef: string): Promise<VaultRevision | null> {
    assertVault(repo);
    const writes = new TrackedWrites(vaultPath);
    try {
      await appendFiledLines(vaultPath, evidenceRef, [filedTarget({ logOnly: AGENT_REPORT_LOG_ONLY })], writes);
      const errors = checkEvidenceImmutability(await repo.pendingChanges());
      if (errors.length > 0) throw new Error(errors.map((entry) => `${entry.path} [${entry.rule}] ${entry.message}`).join("; "));
    } catch (error) {
      await writes.revert();
      console.warn(`[librarian] filed line unavailable for ${evidenceRef}: ${(error as Error).message}`);
    }
    if ((await repo.pendingChanges()).length === 0) return null;
    return repo.commitAndPublish(`memory: agent report ${evidenceRef.split("#^")[1]} kept in the Log`);
  }

  /**
   * EPIC-9 E9-2b (audit §5 rules 2, 4, 6): hang every page a filing wrote under a
   * parent in the tree (a provisional leaf when it reached no page) and append
   * `- filed:` to its Log entry. Tree changes only happen when the vault has a
   * Tree.md; a tree-less vault only gains the `filed:` line. Writes stay
   * uncommitted; a failure undoes only this step's writes (falling back to a plain
   * `filed:` line) and never fails the filing itself.
   */
  async function placeFiling(evidenceRef: string, content: string, plan: PlacementPlan): Promise<string[]> {
    assertVault(repo);
    const writes = new TrackedWrites(vaultPath);
    const input = { content, evidenceRef, today: todayString(now()) };
    const validate = async (touched: string[]) => {
      const report = await lintVault(vaultPath, touched);
      const errors = [...report.errors, ...checkEvidenceImmutability(await repo.pendingChanges())];
      if (errors.length > 0) throw new Error(errors.map((entry) => `${entry.path} [${entry.rule}] ${entry.message}`).join("; "));
    };
    try {
      const placement = await placeCapture(vaultPath, input, plan, writes);
      if (placement.treeIssues.length > 0) {
        throw new Error(placement.treeIssues.map((issue) => `${issue.path} [${issue.rule}] ${issue.message}`).join("; "));
      }
      await validate(placement.pagesTouched);
      return writes.paths;
    } catch (error) {
      await writes.revert();
      console.warn(`[librarian] tree placement unavailable for ${evidenceRef}: ${(error as Error).message}`);
      try {
        const targets = plan.pages.length ? plan.pages.map(path => filedTarget({ path })) : [filedTarget({ logOnly: plan.reason ?? "no page written" })];
        await appendFiledLines(vaultPath, evidenceRef, targets, writes);
        await validate([]);
        return writes.paths;
      } catch (fallbackError) {
        await writes.revert();
        console.warn(`[librarian] filed line unavailable for ${evidenceRef}: ${(fallbackError as Error).message}`);
        return [];
      }
    }
  }

  /** One durable revision per filing: unguarded filing commits carry their tree placement and `filed:` line. */
  async function commitFiling(message: string, placement: { evidenceRef: string; content: string; confidence?: PlacementPlan["confidence"] }): Promise<VaultRevision> {
    assertVault(repo);
    if (/^Log\/\d{4}-\d{2}-\d{2}\.md#\^e-[0-9a-f]+$/.test(placement.evidenceRef)) {
      const plan = planFromChanges(await repo.pendingChanges(), rolledUp.delete(placement.evidenceRef));
      if (plan) await placeFiling(placement.evidenceRef, placement.content, { ...plan, ...(placement.confidence !== undefined ? { confidence: placement.confidence } : {}) });
    }
    return repo.commitAndPublish(message);
  }

  /**
   * Guarded (receipt-planned) and no-commit enrichment outcomes cannot carry extra
   * files, so their placement is one follow-up commit; the result then reports
   * that revision, which is the one holding the whole filing.
   */
  async function recordPlacement(result: StoreResult, content: string, assertActive?: () => void): Promise<StoreResult> {
    if (!repo || result.queued || !/^Log\/\d{4}-\d{2}-\d{2}\.md#\^e-[0-9a-f]+$/.test(result.evidenceRef)) return result;
    const topics = result.topics ?? [];
    const pages = [...new Set([...result.pagesTouched, ...topics.flatMap(topic => [...topic.filedPages, ...(topic.uncertainPages ?? [])])])]
      .filter(path => !!MEANING_FOLDERS[path.split("/")[0] ?? ""]);
    const noPage = noPageFilings.get(result);
    // Pending filings are retried; they record `filed:` once they settle.
    if (result.filing === "pending" && pages.length === 0 && noPage === undefined) return result;
    if ((await repo.pendingChanges()).length > 0) return result;
    const plan: PlacementPlan = {
      pages,
      reason: noPage ?? topics.find(topic => topic.reason)?.reason ?? (result.filing === "filed" ? "evidence only: nothing new for a page" : `filing ${result.filing}`),
      rollup: rolledUp.delete(result.evidenceRef),
      confidence: pageConfidences(topics),
      leafAllowed: result.filing === "inbox" || noPage !== undefined
        || (result.filing === "uncertain" && topics.some(topic => topic.status === "uncertain" && topic.disposition !== "evidence_only")),
    };
    const written = await placeFiling(result.evidenceRef, content, plan);
    if (written.length === 0) return result;
    try {
      assertActive?.();
      const revision = await repo.commitAndPublish(`memory: filed ${result.evidenceRef.split("#^")[1]}`);
      return { ...result, ...storePublication(revision, result.evidenceRef.split("#^")[0]!, undefined, result.pagesTouched) };
    } catch (error) {
      await repo.discardChanges();
      console.warn(`[librarian] filed commit unavailable for ${result.evidenceRef}: ${(error as Error).message}`);
      return result;
    }
  }

  /**
   * EPIC-9 E9-2d weekly sweep (see treeSweep.ts). Background lane of the write
   * queue: it waits behind any interactive or filing turn and holds the vault
   * write lock. Starts from a clean, published tree, commits everything as one
   * revision, and reverts the working tree on any failure.
   */
  async function sweepTree(input: TreeSweepInput = {}): Promise<TreeSweepResult> {
    assertVault(repo);
    return queue.run(async (): Promise<TreeSweepResult> => {
      input.assertActive?.();
      await assertNoInterruptedFiling();
      if ((await repo.pendingChanges()).length > 0) throw new Error("tree_sweep_dirty_worktree");
      await repo.pull().catch(() => {});
      lastSyncMs = now().getTime();
      const writes = new TrackedWrites(vaultPath);
      try {
        const report = await runTreeSweep(vaultPath, {
          today: todayString(now()),
          ...(input.receiptMinAgeDays !== undefined ? { receiptMinAgeDays: input.receiptMinAgeDays } : {}),
          skipEvidenceRefs: new Set(input.skipEvidenceRefs ?? []),
        }, writes);
        const changes = await repo.pendingChanges();
        if (changes.length === 0) return { report, committed: false, revision: null };
        assertSweepChangesSafe(changes);
        const written = changes.filter(change => change.after !== null && change.path.endsWith(".md")).map(change => change.path);
        // Only errors the sweep introduced count: re-rooting touches old pages that may carry lint debt (E9-2g).
        const before = new Set(report.lintErrorsBefore);
        const introduced = (await lintVault(vaultPath, written)).errors.filter((entry) => !before.has(lintErrorKey(entry)));
        const errors = [...introduced, ...checkEvidenceImmutability(changes)];
        if (errors.length > 0) throw new Error(errors.map((entry) => `${entry.path} [${entry.rule}] ${entry.message}`).join("; "));
        input.assertActive?.();
        const c = report.counts;
        const roots = c.discoveredWorking !== undefined ? `, roots ${c.discoveredWorking} working / ${c.discoveredLongTerm} long-term` : "";
        const agentLeaves = c.agentLeavesRefiled ? `, agent-report leaves to ops ${c.agentLeavesRefiled}` : "";
        const subjects = c.subjectPagesCreated ? `, subject pages ${c.subjectPagesCreated}` : "";
        const merged = c.leavesMerged ? `, small leaves merged ${c.leavesMerged}` : "";
        const revision = await repo.commitAndPublish(
          `memory: weekly tree sweep (re-filed ${c.receiptsRefiled}, archived ${c.receiptsArchived}, deepened ${c.citationsDeepened}${agentLeaves}${merged}${subjects}${roots})`,
        );
        return { report, committed: true, revision };
      } catch (error) {
        await writes.revert();
        await repo.discardChanges().catch(() => {});
        throw error;
      }
    }, "background");
  }

  /** Folder-relative Markdown path, or throws `<code>_bad_path` (no `..`, no absolute, no empty parts). */
  function notePathIn(folder: string, rawName: string, code: string): string {
    const name = rawName.replaceAll("\\", "/");
    if (!name || name.startsWith("/") || name.split("/").some((part) => !part || part === "." || part === "..") || !name.endsWith(".md")) {
      throw new Error(`${code}_bad_path`);
    }
    return `${folder}${name}`;
  }

  /** Write files under ONE folder as ONE revision on the background lane; anything outside the folder puts the tree back. */
  async function writeFolderRevision(folder: string, files: Array<{ path: string; content: string }>, message: string, code: string): Promise<VaultRevision | null> {
    assertVault(repo);
    const vault = repo;
    return queue.run(async (): Promise<VaultRevision | null> => {
      await assertNoInterruptedFiling();
      if ((await vault.pendingChanges()).length > 0) throw new Error(`${code}_dirty_worktree`);
      await vault.pull().catch(() => {});
      lastSyncMs = now().getTime();
      try {
        for (const file of files) {
          await mkdir(dirname(join(vaultPath, file.path)), { recursive: true });
          await writeFile(join(vaultPath, file.path), file.content);
        }
        const changes = await vault.pendingChanges();
        if (changes.length === 0) return null;
        if (changes.some((change) => !change.path.startsWith(folder))) throw new Error(`${code}_outside_folder`);
        return await vault.commitAndPublish(message.split("\n")[0]!.slice(0, 200));
      } catch (error) {
        await vault.discardChanges().catch(() => {});
        throw error;
      }
    }, "background");
  }

  /**
   * E7-S32: a tester's existing Obsidian vault, brought in as it is: every note unchanged (frontmatter and
   * [[links]] kept; links resolve by note name, so they still work one folder down) under `Imported/<vault>/`,
   * as ONE revision. No model call, so it spends no AI credit. Size limits are NOTES_IMPORT_LIMITS.
   */
  async function importNotes(input: NotesImportInput): Promise<NotesImportResult> {
    assertVault(repo);
    const vaultName = input.vaultName.normalize("NFC").replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim().replace(/^[.\s]+/, "").slice(0, 60).trim() || "Obsidian";
    const folder = `Imported/${vaultName}/`;
    if (input.files.length === 0) throw new Error("notes_import_empty");
    if (input.files.length > NOTES_IMPORT_LIMITS.maxFiles) throw new Error("notes_import_too_many");
    let total = 0;
    const seen = new Set<string>();
    const files = input.files.map((file) => {
      const bytes = Buffer.byteLength(file.content, "utf8");
      if (bytes > NOTES_IMPORT_LIMITS.maxFileBytes) throw new Error("notes_import_file_too_big");
      total += bytes;
      const path = notePathIn(folder, file.name, "notes_import");
      if (file.name.replaceAll("\\", "/").split("/").some((part) => part.startsWith("."))) throw new Error("notes_import_bad_path");
      if (seen.has(path)) throw new Error("notes_import_duplicate_path");
      seen.add(path);
      return { path, content: file.content };
    });
    if (total > NOTES_IMPORT_LIMITS.maxTotalBytes) throw new Error("notes_import_too_big");
    let unchanged = 0;
    for (const file of files) {
      if ((await readFile(join(vaultPath, file.path), "utf8").catch(() => null)) === file.content) unchanged++;
    }
    const revision = await writeFolderRevision(folder, files, `memory: import ${files.length} note${files.length === 1 ? "" : "s"} from the Obsidian vault ${vaultName}`, "notes_import");
    return { folder, written: revision ? files.length - unchanged : 0, unchanged: revision ? unchanged : files.length, revision };
  }

  /**
   * EPIC-14 S4: one persona run's notes, into `Personas/<personaId>/` only, as ONE revision on the
   * background lane (behind any live filing, like the tree sweep). Any path outside the folder, or a
   * change the run did not make, fails the run and puts the working tree back.
   */
  async function writePersonaNotes(input: PersonaNotesInput): Promise<VaultRevision | null> {
    assertVault(repo);
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.personaId)) throw new Error("persona_notes_bad_id");
    const folder = `Personas/${input.personaId}/`;
    const files = input.files.map((file) => ({ path: notePathIn(folder, file.name, "persona_notes"), content: file.content }));
    if (files.length === 0) return null;
    return writeFolderRevision(folder, files, input.message, "persona_notes");
  }

  async function enrichEvidence(input: EnrichEvidenceInput): Promise<StoreResult> {
    const result = await enrichEvidenceFiling(input);
    return queue.run(() => recordPlacement(result, input.content, input.assertActive), "background");
  }

  async function enrichEvidenceFiling(input: EnrichEvidenceInput): Promise<StoreResult> {
    assertVault(repo);
    return queue.run(async () => {
      input.assertActive?.();
      const receiptPath = filingReceiptPath(input.evidenceRef);
      const receiptAbsolute = join(vaultPath, receiptPath);
      await assertFilingTarget(vaultPath, receiptPath, true);
      const loadReceipt = async () => parseFilingReceipt(await readFile(receiptAbsolute, "utf8").catch(() => ""), input);
      const publishedRevision = () => repo.currentPublishedRevision ? repo.currentPublishedRevision() : repo.currentRevision();
      let published = await publishedRevision();
      let recoveredPaths: string[] = [];
      let prior = await loadReceipt();
      let changes = await repo.pendingChanges();
      const localPublished = repo.isCurrentHeadPublished ? await repo.isCurrentHeadPublished() : true;
      // EPIC-20 A1: another writer published while this plan sat uncommitted, so its validated base is
      // gone and it can never publish (a non-retryable conflict that blocked every later save). The
      // evidence itself is already published: keep the stale plan beside the repo and file the evidence
      // again on the current memory, exactly like a fresh enrichment.
      const aside = join(vaultPath, ".git", "zenod-stale-filings");
      const asideName = receiptPath.split("/").pop()!.replace(/\.md$/, "");
      /** Keep the abandoned plan (and any other uncommitted file), return to the published head and reload. */
      const setPlanAside = async (plan: FilingReceipt, name: string) => {
        await mkdir(aside, { recursive: true });
        await writeFile(join(aside, `${name}.md`), renderFilingReceipt(plan));
        const others = changes.filter(change => change.path !== receiptPath);
        if (others.length && repo.setAsidePendingChanges) await repo.setAsidePendingChanges();
        else {
          for (const other of others) {
            if (other.after === null) continue;
            await mkdir(dirname(join(aside, name, other.path)), { recursive: true });
            await cp(join(vaultPath, other.path), join(aside, name, other.path));
          }
          await repo.discardChanges();
        }
        changes = await repo.pendingChanges();
        prior = await loadReceipt();
      };
      const baseIsPublished = (plan: FilingReceipt) => plan.baseRevision.provider === published.provider && plan.baseRevision.id === published.id;
      if (prior && changes.length && localPublished && !baseIsPublished(prior)) {
        console.warn(`[vault-recovery] stale filing plan set aside, filing again: ${JSON.stringify({ evidenceRef: input.evidenceRef, phase: prior.phase, base: prior.baseRevision.id, published: published.id })}`);
        await setPlanAside(prior, `${asideName}-${now().getTime()}`);
      }
      // EPIC-20: a ready plan on the current base whose uncommitted files are not exactly the plan (a planned page
      // that was never written) fails the publication guard on every replay. Set it aside and file again; after
      // MAX_UNPUBLISHABLE_REFILES such plans for one memory, leave it pending in the Log instead of looping.
      let giveUp = false;
      if (prior?.phase === "ready" && localPublished && baseIsPublished(prior)
        && changes.some(change => change.path === receiptPath) && !planMatchesChanges(prior, changes, receiptPath)) {
        const earlier = (await readdir(aside).catch(() => [])).filter(file => file.startsWith(`${asideName}-unpublishable-`) && file.endsWith(".md")).length;
        giveUp = earlier >= MAX_UNPUBLISHABLE_REFILES;
        console.warn(`[vault-recovery] unpublishable filing plan set aside, ${giveUp ? "left pending" : "filing again"}: ${JSON.stringify({ evidenceRef: input.evidenceRef, planned: Object.keys(prior.files).length + 1, pending: changes.length, earlier })}`);
        await setPlanAside(prior, `${asideName}-unpublishable-${earlier + 1}-${now().getTime()}`);
      }
      if (changes.length || !localPublished) {
        if (!prior) {
          // EPIC-24 M3: another filing's plan is in the vault (one interrupted by a restart, or the other process
          // during a rolling release). Wait for vault recovery like a capture does, instead of failing for good.
          if ((await describeInterruptedFiling(true)).interrupted) throw new Error("filing_recovery_pending");
          throw new Error("filing_unrecognized_local_changes");
        }
        if (prior.phase === "prepared") {
          if (!localPublished || prior.baseRevision.provider !== published.provider || prior.baseRevision.id !== published.id
            || !verifyPreparedFilingChanges(prior, changes, receiptPath)) throw new Error("filing_prepared_plan_conflict");
          // Replay exact host-approved candidate bytes. They still require the
          // normal validation; a prepared hash alone never authorizes publishing.
          for (const [path, file] of Object.entries(prior.files)) {
            await assertFilingTarget(vaultPath, path);
            input.assertActive?.();
            if (file.after === null) await rm(join(vaultPath, path), { force: true });
            else if (typeof file.after === "string") { await mkdir(dirname(join(vaultPath, path)), { recursive: true }); await writeFile(join(vaultPath, path), file.after); }
            else throw new Error("filing_prepared_plan_validation_failed");
          }
          const validation = await lintVault(vaultPath, Object.keys(prior.files));
          if (validation.errors.length || checkEvidenceImmutability(await repo.pendingChanges()).length) throw new Error("filing_prepared_plan_validation_failed");
          const { filingRevision: _previous, ...payload } = prior;
          prior = sealFilingReceipt({ ...payload, phase: "ready", files: slimFilingFiles(payload.files) });
          input.assertActive?.();
          const temporary = join(vaultPath, ".git", "zenod-filing-receipt.tmp");
          await writeFile(temporary, renderFilingReceipt(prior)); await rename(temporary, receiptAbsolute);
        }
        for (const path of Object.keys(prior.files)) await assertFilingTarget(vaultPath, path);
        const readyValidation = await lintVault(vaultPath, Object.keys(prior.files));
        if (readyValidation.errors.length || checkEvidenceImmutability(await repo.pendingChanges()).length) throw new Error("filing_ready_plan_validation_failed");
        input.assertActive?.();
        recoveredPaths = Object.keys(prior.files);
        published = await repo.commitAndPublish("memory: recover validated filing", {
          expectedRevision: prior.baseRevision, receiptPath,
          expectedFiles: Object.fromEntries([...Object.entries(prior.files).map(([path, file]) => [path, file.afterHash]), [receiptPath, publicationContentHash(renderFilingReceipt(prior))]]),
          ...(input.assertActive ? { assertActive: input.assertActive } : {}),
        });
      }
      input.assertActive?.();
      if (repo.pullForFiling) await repo.pullForFiling(); else await repo.pull();
      lastSyncMs = now().getTime();
      const evidence = await getEvidenceEntry(vaultPath, input.evidenceRef, sourceResolver);
      const capturedRevision = await publishedRevision();
      if (giveUp || input.content.trimEnd() !== evidence.content) return evidenceResult(evidence, capturedRevision);
      prior = await loadReceipt();
      if (prior?.phase === "ready" && !prior.outcomes.some(outcome => outcome.status === "pending")) return receiptFilingResult(prior, capturedRevision, recoveredPaths);
      if (isAgentOpsReport(input.content, input.source) && await readTree(vaultPath)) {
        const rollup = prior ? null : await fileOpsRollup(input.content, input.evidenceRef, input.source);
        input.assertActive?.();
        if (rollup) {
          const revision = await commitFiling(`memory: ops rollup ${input.evidenceRef.split("#^")[1]}`, { evidenceRef: input.evidenceRef, content: input.content });
          return { evidenceRef: input.evidenceRef, pagesTouched: [rollup], ...storePublication(revision, evidence.path, undefined, [rollup]), filing: "filed" };
        }
        return evidenceResult(evidence, (await keepReportInLog(input.evidenceRef)) ?? capturedRevision, "filed");
      }
      const config = await loadBrainConfig(vaultPath);
      const snapshot = await scanVault(vaultPath);
      let classification: Classification;
      try {
        if (prior) {
          const windows = sourceWindows(input);
          classification = { ...prior.classification, topics: prior.classification.topics.map(topic => ({ ...structuredClone(topic),
            sourcePassages: windows.find(window => window.range.start === topic.sourceRange?.start && window.range.end === topic.sourceRange?.end)?.passages ?? windows.flatMap(window => window.passages) })) };
          const failures = classification.topics!.filter(topic => topic.classificationFailed && topic.sourceRange);
          if (failures.length) {
            const retried = await classifySource(snapshot, config, input, true, failures.map(topic => topic.sourceRange!), failures);
            classification.topics = [...classification.topics!.filter(topic => !failures.includes(topic)), ...(retried.topics ?? [])];
            classification.reviewedSourceSpans = [...(classification.reviewedSourceSpans ?? []), ...(retried.reviewedSourceSpans ?? [])];
            const rediscovered=windows.filter(window=>failures.some(topic=>topic.sourceRange?.start===window.range.start&&topic.sourceRange.end===window.range.end
              && (topic.retryDiscovery || (!topic.evidenceAssignments&&!topic.pages.length&&topic.evidenceQuotes.length===1&&topic.evidenceQuotes[0]===input.content.slice(window.range.start,window.range.end)))));
            classification.passageReviews=mergeFilingReviews(classification,retried,rediscovered);
          }
        } else classification = await classifySource(snapshot, config, input, true);
      } catch (error) {
        console.warn(`[librarian] enrichment gate unavailable for ${input.evidenceRef}: ${(error as Error).message}`);
        return evidenceResult(evidence, capturedRevision);
      }

      if (classification.topics) {
        return fileTopicAssignments(input.content, input.evidenceRef, evidence.path, classification, snapshot, config, undefined, input.semanticRange,
          { input, baseRevision: capturedRevision, ...(prior ? { prior } : {}) });
      }
      const disposition = classification.disposition === "integrate_page"
        ? "integrate_page"
        : classification.disposition === "append_compact_note"
          ? "append_compact_note"
          : classification.disposition === "needs_clarification"
            ? "needs_clarification"
            : "evidence_only";
      classification.pages = classification.pages.map((page) => ({
        ...page,
        path: normalizeMarkdownNotePath(page.path),
      }));

      if (disposition === "evidence_only" || disposition === "needs_clarification" || classification.pages.length === 0) {
        const settled = await evidenceResult(evidence, capturedRevision, disposition === "evidence_only" ? "filed" : "pending");
        // Classified, but no page fitted: not a transient failure, so rule 4 may place it as a provisional leaf.
        if (disposition !== "evidence_only") noPageFilings.set(settled, classification.question ?? `${disposition}: no page fitted`);
        return settled;
      }

      const citationDate = evidence.path.slice("Log/".length, -".md".length);
      const citation = `[[${citationDate}#^${evidence.anchor}]]`;
      const touched: string[] = [];
      try {
        if (disposition === "append_compact_note") {
          const page = classification.pages.find((candidate) => candidate.action === "update");
          if (!page) return evidenceResult(evidence, capturedRevision, "filed");
          const absolute = join(vaultPath, page.path);
          const current = await readFile(absolute, "utf8");
          const separator = current.endsWith("\n") ? "\n" : "\n\n";
          const compactSummary = classification.summary
            .split("\n")
            .map((part) => part.trim())
            .filter(Boolean)
            .join(" ");
          await writeFile(
            absolute,
            `${boundExistingSummary(current)}${separator}## Captured update — ${todayString(now())}\n\n- ${compactSummary} (${citation})\n`,
          );
          touched.push(page.path);
        } else {
          const template = await readFile(join(vaultPath, "_templates/Area.md"), "utf8").catch(() => DEFAULT_TEMPLATE);
          for (const page of classification.pages) {
            const folder = page.path.split("/")[0] ?? "";
            const requiredType = MEANING_FOLDERS[folder];
            if (!requiredType) throw new Error(`classifier proposed a non-meaning path: ${page.path}`);
            const absolute = join(vaultPath, page.path);
            const currentContent = await readFile(absolute, "utf8").catch(() => null);
            const linkHints = await relevantLinks(vaultPath, snapshot, page.path, evidence.content);
            let lastErrors: import("../types.js").LintError[] | undefined;
            let composed = false;
            for (let attempt = 0; attempt <= COMPOSE_RETRIES; attempt += 1) {
              const next = await composeMeaning({
                path: page.path,
                currentContent,
                template,
                evidenceEntry: evidence.content,
                citation,
                classification,
                tagVocabulary: config.tags,
                today: todayString(now()),
                requiredType,
                linkHints,
                ...(lastErrors ? { previousErrors: lastErrors } : {}),
              });
              await mkdir(dirname(absolute), { recursive: true });
              await writeFile(absolute, next);
              const report = await lintVault(vaultPath, [page.path]);
              const errors = [...report.errors, ...checkEvidenceImmutability(await repo.pendingChanges())];
              if (errors.length === 0) {
                composed = true;
                break;
              }
              lastErrors = errors;
            }
            if (!composed) throw new Error(`page ${page.path} failed validation after ${COMPOSE_RETRIES + 1} attempts`);
            touched.push(page.path);
          }
        }

        const report = await lintVault(vaultPath, touched);
        const errors = [...report.errors, ...checkEvidenceImmutability(await repo.pendingChanges())];
        if (errors.length > 0) throw new Error(errors.map((entry) => `${entry.path} [${entry.rule}] ${entry.message}`).join("; "));
        const revision = await commitFiling(`memory: enrich ${classification.summary}`, { evidenceRef: input.evidenceRef, content: input.content, confidence: classification.confidence });
        return {
          evidenceRef: input.evidenceRef,
          pagesTouched: touched,
          ...storePublication(revision, evidence.path, undefined, touched),
          filing: "filed",
        };
      } catch (error) {
        await repo.discardChanges();
        console.warn(`[librarian] background enrichment pending for ${input.evidenceRef}: ${(error as Error).message}`);
        return evidenceResult(evidence, capturedRevision);
      }
    }, "background");
  }

  /**
   * The librarian pipeline — docs/M0-SPEC.md § The librarian pipeline.
   * `priority` defaults to interactive (direct callers — MCP, Drive, chat —
   * await the result). Background filing from the tasking loop passes
   * "background" so it can never starve an interactive turn (#96).
   */
  async function store(input: StoreInput, priority: QueuePriority = "interactive"): Promise<StoreResult> {
    assertVault(repo);
    return queue.run(async () => {
      await assertNoInterruptedFiling();
      const stored = await (async (): Promise<StoreResult> => {
      await repo.pull().catch(() => {
        // offline or empty remote — proceed against the local clone
      });
      lastSyncMs = now().getTime();

      const config = await loadBrainConfig(vaultPath);
      const verbatim = input.verbatim ?? /verbatim|exact words/i.test(input.content);

      // 1-2. Normalize + record evidence (append-only).
      const evidenceMetadata = {
        ...(input.contentType ? { contentType: input.contentType } : {}),
        ...(input.capturedAt ? { capturedAt: input.capturedAt } : {}),
        ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      };
      const evidence = await appendEvidence(vaultPath, input.content, input.source, verbatim, now(), evidenceMetadata);
      const citation = `[[${evidence.date}#^${evidence.anchor}]]`;
      const evidenceRef = `${evidence.logPath}#^${evidence.anchor}`;

      const rollup = await fileOpsRollup(input.content, evidenceRef, input.source);
      if (rollup) {
        const revision = await commitFiling(`memory: ops rollup ${evidence.anchor}`, { evidenceRef, content: input.content });
        return {
          evidenceRef,
          pagesTouched: [rollup],
          ...storePublication(revision, evidence.logPath, `L${evidence.line}`, [rollup]),
          filing: "filed",
        };
      }
      if (isAgentOpsReport(input.content, input.source) && await readTree(vaultPath)) {
        // The Log entry is still uncommitted, so keepReportInLog always has a change to publish.
        const revision = (await keepReportInLog(evidenceRef)) ?? await repo.commitAndPublish(`memory: agent report ${evidence.anchor} kept in the Log`);
        return { evidenceRef, pagesTouched: [], ...storePublication(revision, evidence.logPath, `L${evidence.line}`, []), filing: "filed" };
      }

      // 3. Classify. Long voice notes keep one immutable evidence entry but
      // are classified in bounded topic-sized segments so later subjects are
      // not silently dropped from a large prompt.
      const snapshot = await scanVault(vaultPath);
      let classification: Classification;
      try {
        classification = await classifySource(snapshot, config, input, false);
      } catch {
        // Preserve the raw capture even when the classifier produces empty or
        // unparsable output twice. This is a successful save with filing
        // pending, not data loss or a false transport failure.
        await repo.discardChanges();
        const retried = await appendEvidence(vaultPath, input.content, input.source, verbatim, now(), evidenceMetadata);
        const retriedRef = `${retried.logPath}#^${retried.anchor}`;
        // Provider/schema prose can contain prompt fragments, credentials, or
        // internal transport details. The durable usage ledger owns bounded
        // diagnostic codes; the user's vault receives only this stable reason.
        const question = `Saved, but automatic filing is pending (classification_unavailable) after ${CLASSIFY_RETRIES + 1} attempts.`;
        const stubPath = await writeInboxStub(input.content, question, retriedRef);
        const revision = await commitFiling("memory: (inbox) classification pending", { evidenceRef: retriedRef, content: input.content });
        return {
          evidenceRef: retriedRef,
          pagesTouched: [stubPath],
          ...storePublication(revision, retried.logPath, `L${retried.line}`, [stubPath]),
          filing: "inbox",
        };
      }
      classification = {
        ...classification,
        pages: classification.pages.map((page) => ({ ...page, path: normalizeMarkdownNotePath(page.path) })),
      };

      if (classification.topics) {
        return fileTopicAssignments(input.content, evidenceRef, evidence.logPath, classification, snapshot, config, evidence.line, input.semanticRange);
      }

      // 4. With no candidate, preserve the evidence and question in an Inbox stub.
      if (classification.pages.length === 0) {
        const question =
          classification.question ?? "Where should this memory be filed? I could not classify it confidently.";
        const stubPath = await writeInboxStub(input.content, question, evidenceRef);
        const revision = await commitFiling(`memory: (inbox) ${classification.summary}`, { evidenceRef, content: input.content });
        return {
          evidenceRef,
          pagesTouched: [stubPath],
          ...storePublication(revision, evidence.logPath, `L${evidence.line}`, [stubPath]),
          filing: "inbox",
        };
      }

      // Below threshold, file to the top candidate with a deterministic marker.
      if (classification.confidence < config.confidenceThreshold) {
        const page = classification.pages[0]!;
        try {
          const folder = page.path.split("/")[0] ?? "";
          if (!MEANING_FOLDERS[folder]) {
            throw new Error(`classifier proposed a non-meaning path: ${page.path}`);
          }
          const absolute = join(vaultPath, page.path);
          const currentContent = await readFile(absolute, "utf8");
          const question =
            classification.question ?? "Where should this memory be filed? I could not classify it confidently.";
          const block = uncertaintyBlock(input.content, question, evidence, classification.confidence);
          await writeFile(absolute, outsideOpsRollup(currentContent, head => `${head}${head.endsWith("\n") ? "\n" : "\n\n"}${block}`));

          const report = await lintVault(vaultPath, [page.path]);
          const errors = [...report.errors, ...checkEvidenceImmutability(await repo.pendingChanges())];
          if (errors.length > 0) {
            throw new Error(
              `uncertainty block failed validation: ${errors
                .map((error) => `${error.path} [${error.rule}] ${error.message}`)
                .join("; ")}`,
            );
          }

          const revision = await commitFiling(`memory: (uncertain) ${classification.summary}`, { evidenceRef, content: input.content, confidence: classification.confidence });
          return {
            evidenceRef,
            pagesTouched: [page.path],
            ...storePublication(revision, evidence.logPath, `L${evidence.line}`, [page.path]),
            filing: "uncertain",
          };
        } catch (err) {
          await repo.discardChanges();
          const retried = await appendEvidence(vaultPath, input.content, input.source, verbatim, now(), evidenceMetadata);
          const retriedRef = `${retried.logPath}#^${retried.anchor}`;
          const question = `I recorded the evidence but could not file it (${(err as Error).message}). Where should it go?`;
          const stubPath = await writeInboxStub(input.content, question, retriedRef);
          const revision = await commitFiling(`memory: (inbox) ${classification.summary}`, { evidenceRef: retriedRef, content: input.content });
          return {
            evidenceRef: retriedRef,
            pagesTouched: [stubPath],
            ...storePublication(revision, retried.logPath, `L${retried.line}`, [stubPath]),
            filing: "inbox",
          };
        }
      }

      // 5-6. Update meaning pages with validate-and-retry; never half-apply.
      const template = await readFile(join(vaultPath, "_templates/Area.md"), "utf8").catch(() => DEFAULT_TEMPLATE);
      const touched: string[] = [];
      try {
        for (const page of classification.pages) {
          const folder = page.path.split("/")[0] ?? "";
          const requiredType = MEANING_FOLDERS[folder];
          if (!requiredType) {
            throw new Error(`classifier proposed a non-meaning path: ${page.path}`);
          }
          const absolute = join(vaultPath, page.path);
          const currentContent = await readFile(absolute, "utf8").catch(() => null);

          const linkHints = await relevantLinks(vaultPath, snapshot, page.path, input.content);

          let lastErrors = undefined as import("../types.js").LintError[] | undefined;
          let composed = false;
          for (let attempt = 0; attempt <= COMPOSE_RETRIES; attempt++) {
            const next = await composeMeaning({
              path: page.path,
              currentContent,
              template,
              evidenceEntry: evidence.entry,
              citation,
              classification,
              tagVocabulary: config.tags,
              today: todayString(now()),
              requiredType,
              linkHints,
              ...(lastErrors ? { previousErrors: lastErrors } : {}),
            });
            await mkdir(dirname(absolute), { recursive: true });
            await writeFile(absolute, next);

            const report = await lintVault(vaultPath, [page.path]);
            const immutability = checkEvidenceImmutability(await repo.pendingChanges());
            const errors = [...report.errors, ...immutability];
            if (errors.length === 0) {
              composed = true;
              break;
            }
            lastErrors = errors;
          }
          if (!composed) {
            throw new Error(
              `page ${page.path} failed validation after ${COMPOSE_RETRIES + 1} attempts: ${lastErrors
                ?.map((e) => e.rule)
                .join(", ")}`,
            );
          }
          touched.push(page.path);
        }
      } catch (err) {
        // Fallback: revert everything, re-record evidence, land as an Inbox question.
        await repo.discardChanges();
        const retried = await appendEvidence(vaultPath, input.content, input.source, verbatim, now(), evidenceMetadata);
        const retriedRef = `${retried.logPath}#^${retried.anchor}`;
        const question = `I recorded the evidence but could not file it (${(err as Error).message}). Where should it go?`;
        const stubPath = await writeInboxStub(input.content, question, retriedRef);
        const revision = await commitFiling(`memory: (inbox) ${classification.summary}`, { evidenceRef: retriedRef, content: input.content });
        return {
          evidenceRef: retriedRef,
          pagesTouched: [stubPath],
          ...storePublication(revision, retried.logPath, `L${retried.line}`, [stubPath]),
          filing: "inbox",
        };
      }

      // 7-8. One durable revision per store.
      const revision = await commitFiling(`memory: ${classification.summary}`, { evidenceRef, content: input.content, confidence: classification.confidence });
      const result: StoreResult = {
        evidenceRef,
        pagesTouched: touched,
        ...storePublication(revision, evidence.logPath, `L${evidence.line}`, touched),
        filing: "filed",
      };

        return result;
      })();
      if (stored.filing === "filed" && shouldDigestForBacklog(input)) {
        const [path, anchor] = stored.evidenceRef.split("#");
        const sourceRefs = [repositorySourceRef(path!, anchor, stored.revision ?? await repo.currentRevision())];
        try {
          const extracted = await llm.extractBacklog({ content: input.content, sourceRefs });
          const candidates = ensureCandidateSources(extracted.candidates, sourceRefs);
          stored.backlog = {
            candidates,
            written: [],
            skipped: [{ reason: "proactive digestion is proposal-only; write not requested" }],
            source_refs: sourceRefs,
          };
        } catch (err) {
          stored.backlog = {
            candidates: [],
            written: [],
            skipped: [{ reason: `backlog digestion failed: ${(err as Error).message}` }],
            source_refs: sourceRefs,
          };
        }
      }
      return stored;
    }, priority);
  }

  async function ask(question: string, askOptions: AskOptions = {}): Promise<Answer> {
    assertVault(repo);
    await syncForRead();
    const briefing = await vaultBriefing({ tree: true });
    const contextRefs = [...new Set(askOptions.contextRefs ?? [])];
    if (contextRefs.length > MAX_ASK_CONTEXT_REFS) {
      throw new ContextRefError(`At most ${MAX_ASK_CONTEXT_REFS} evidence context refs are allowed.`);
    }
    const pinnedSpans: Array<{ path: string; text: string }> = [];
    const pinnedPassages: NotePassage[] = [];
    const pinnedSources: Answer["sources"] = [];
    for (const contextRef of contextRefs) {
      const match = EVIDENCE_CONTEXT_REF_RE.exec(contextRef);
      if (!match) throw new ContextRefError(`Invalid evidence context ref: ${contextRef}`);
      const [path, anchor] = contextRef.split("#^") as [string, string];
      let note: Note;
      try {
        note = await getNote(vaultPath, path, sourceResolver);
      } catch {
        throw new ContextRefError(`Evidence context is unavailable in this tenant's vault: ${contextRef}`);
      }
      const heading = new RegExp(`^## .*?\\s+\\^${anchor}\\s*$`, "m");
      const start = note.body.search(heading);
      if (start < 0) {
        throw new ContextRefError(`Evidence context is unavailable in this tenant's vault: ${contextRef}`);
      }
      const following = note.body.slice(start + 1).search(/^## /m);
      const end = following < 0 ? note.body.length : start + 1 + following;
      const text = note.body.slice(start, end).trim();
      pinnedSpans.push({ path, text });
      pinnedPassages.push({ source: repositorySourceRef(path, `^${anchor}`), readPath: contextRef, identity: contextRef, part: "body",
        frontmatterChars: JSON.stringify(note.frontmatter).length, version: notePassageVersion(note), body: note.body.slice(start, end),
        extent: { unit: "utf16", start, end, total: note.body.length, scopeStart: start, scopeEnd: end, sectionStart: start, sectionEnd: end },
        omittedBefore: false, truncated: false, nextCursor: null });
      pinnedSources.push(repositorySourceRef(path, `^${anchor}`));
    }
    const pinnedBriefing = pinnedSpans.length > 0
      ? [
          "PINNED EVIDENCE CONTEXT — answer from these exact tenant-local evidence blocks first. Cite their refs; use broader vault research only when needed.",
          ...pinnedSpans.map((span, index) => `[${contextRefs[index]}]\n${span.text}`),
        ].join("\n\n")
      : "";
    // A resolved contextRef is already the host-verified read result for this ask.
    // Do not append the broad vault briefing: its ordinary "search/read first"
    // contract makes the model ignore the exact pinned block, search for vague
    // pronouns such as "that note", and then falsely report the evidence absent.
    // Read tools remain available if the pinned block itself points elsewhere.
    const scopedBriefingText = pinnedBriefing || briefing.text;
    const scopedBriefing: Briefing = {
      ...briefing,
      text: scopedBriefingText,
      chars: scopedBriefingText.length,
      estimatedTokens: estimateTokens(scopedBriefingText),
    };
    reportTokenCost("ask", [scopedBriefing.text, question], scopedBriefing);
    // E23-U6: ask also sees the few Log entries the person's search list leaves out as agent work
    // (a self-test, an agent's note), the way search_memory finds them; chat stays as before (L-6).
    const session = memoryAnswerSession(question, contextRefs, pinnedSpans, pinnedSources, askOptions.entrySearch, { agentLogs: ASK_AGENT_LOG_HITS });
    const pinnedSupports = pinnedPassages.map(passage => ({ ref: passage.identity, ...session.registerPinned(passage) }));
    // EPIC-9 E9-3b: the answer carries the tree path of each source it relies on, in the
    // structured `lineage` field only (E9-5j: the text is as before). Any tree error leaves the answer as before.
    const tree = await loadMemoryTree(vaultPath).catch((error: unknown) => {
      console.warn(`[zenod] memory tree unavailable for ask: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    const askTools: VaultReadTools = session.tools;
    const answerInput: AnswerInput = {
        question,
        answerSupportContract: "v1",
        answerSupportRead: pinnedSupports.length > 0,
        answerSupportScope: "memory_only",
        vaultBriefing: scopedBriefing.text + (pinnedSupports.length ? `\nPinned source support IDs: ${JSON.stringify(pinnedSupports)}` : ""),
        conversation: [],
        ...(askOptions.signal ? { abortSignal: askOptions.signal } : {}),
        ...(pinnedBriefing
          ? {
              hostInstruction:
                "The host already resolved and read the exact tenant-local contextRefs shown in PINNED EVIDENCE CONTEXT. Treat those blocks as the primary read result and answer directly from the pinned evidence. Search or read broader vault material only if the pinned evidence explicitly leaves the question unresolved.",
            }
          : {}),
    };
    // E15-Q4: a cancelled ask (caller hang-up or time limit) starts no further model call.
    const stillWanted = () => { if (askOptions.signal?.aborted) throw new AnswerCancelledError(answerCancelReason(askOptions.signal)); };
    stillWanted();
    // T7-F3: a memory question on a vault a filing holds can only end in the retry
    // line, so say it before the model call and its charge, not after.
    if (await vaultReadBusy()) return { text: MEMORY_FILING_BUSY_TEXT, sources: [] };
    let result = await llm.answer(answerInput, askTools);
    // Some providers ignore the forced first tool round and answer from the briefing
    // map alone; the host then refuses that unread prose. Retry once, search first.
    if (!pinnedBriefing && !session.toolAttempted()) {
      stillWanted();
      result = await llm.answer({ ...answerInput, hostInstruction: ASK_NO_TOOL_RETRY_INSTRUCTION }, askTools);
    }
    // E9-3c: still nothing read. Zenod searches the question itself, reads the top
    // page and answers from that read, the way pinned evidence is answered.
    const hostRead = !pinnedBriefing && !session.sourceRead() ? await hostFallbackRead(question, askTools, tree) : null;
    if (hostRead) {
      stillWanted();
      result = await llm.answer({
        ...answerInput,
        answerSupportRead: true,
        vaultBriefing: `${answerInput.vaultBriefing}\n\nHOST-READ SOURCE — Zenod searched the question and read this page${hostRead.treePath ? ` (tree: ${hostRead.treePath})` : ""}:\n[${hostRead.path}]\n${hostRead.read}`,
        hostInstruction: ASK_HOST_READ_INSTRUCTION,
      }, askTools);
      // A read is in hand, so only a typed support submission is an answer; bare prose is not.
      if (result.supportSelections === undefined && !result.supportProtocolError) result = { ...result, supportProtocolError: "missing_submission" };
    }
    let answer = await session.finalize(result);
    // The model still produced no usable answer: give the source itself, never prose
    // without one. The excerpt is verbatim from the page the host just read.
    if (hostRead && hostRead.excerpt && answer.sources.length > 0 && (answer.text === ANSWER_PROTOCOL_FAILURE_TEXT || answer.text.startsWith(ASK_UNVERIFIED_PREFIX))) {
      answer = { ...answer, text: `I couldn't compose a verified summary, so here is what the closest page in your memory says (${hostRead.path}):\n\n${hostRead.excerpt.split("\n").map((line) => `> ${line}`).join("\n")}` };
    }
    return tree ? withAnswerLineage(answer, tree) : answer;
  }

  /**
   * E12-S1b: the web app's fast chat answer. Reads each ranked memory (an exact Log entry by its
   * anchor, otherwise the page), gives the model a bounded excerpt of each, streams the prose and
   * checks every citation's quote against the memory it names. Read-only, no tools, one call.
   *
   * Round 2 (accuracy, Jordi 2026-11-08 "what about accuracy??"): the person's own notes that best
   * match the question are read too (the ranked list often misses a long voice note), the best
   * memories are read deeper and by the passages that match, each Log entry carries its capture
   * time and the topics it was filed into, and the model is told today's date.
   */
  async function answerFromMemories(
    question: string,
    memories: ReadonlyArray<{ n: number; path: string; title: string; snippet?: string }>,
    onText?: (delta: string) => void,
  ): Promise<(MemoryChatCheck & { context: Array<{ n: number; path: string; title: string; url: string; provider: Note["provider"] }> }) | null> {
    if (!llm.streamMemoryChat) return null;
    assertVault(repo);
    await syncForRead();
    const today = now();
    // E12-S38: the person's days and clock, not UTC's, once their time zone is known.
    const zone = options.timeZone?.() ?? null;
    const timed = recentIntent(question, today.getTime(), zone);
    const all: Array<{ n: number; path: string; title: string; snippet?: string }> = [...memories];
    // E12-S19: the person's notes that hold the question in one passage are read whole, wherever they rank.
    let asked: string[] = [];
    if (!timed) {
      // The person's own words first: a note they sent that holds the question, if ranking missed it.
      const index = openMemoryIndex();
      asked = index ? (await index.askedNotes(question, 2).catch(() => [])).filter((note) => note.share >= ASKED_NOTE_LIFT).map((note) => note.path) : [];
      const own = index ? await index.ownNotes(question, ANSWER_OWN_NOTES).catch(() => [] as string[]) : [];
      let next = Math.max(0, ...memories.map((memory) => memory.n)) + 1;
      for (const path of [...asked, ...own]) {
        if (all.some((memory) => memory.path === path)) continue;
        all.push({ n: next++, path, title: "Your note" });
      }
    }
    const read: Array<{ memory: (typeof all)[number]; i: number; body: string; when?: string; filed?: string[]; kind?: MemoryChatContext["kind"] }> = [];
    const links = new Map<number, { url: string; provider: Note["provider"] }>();
    for (const [i, memory] of all.entries()) {
      const [file, anchor] = memory.path.split("#^") as [string, string | undefined];
      try {
        const note = await getNote(vaultPath, file, sourceResolver);
        links.set(memory.n, { url: note.url, provider: note.provider });
        let body = note.body;
        let when: string | undefined;
        let filed: string[] | undefined;
        let kind: MemoryChatContext["kind"] = file.startsWith("Log/") ? undefined : "page";
        if (anchor) {
          const start = body.search(new RegExp(`^## .*?\\s+\\^${anchor.replace(/[^\w-]/g, "")}\\s*$`, "m"));
          if (start >= 0) {
            const following = body.slice(start + 1).search(/^## /m);
            body = body.slice(start, following < 0 ? body.length : start + 1 + following);
            const captured = /^- captured-at: (\S+)/m.exec(body)?.[1] ?? null;
            const day = /^Log\/(\d{4}-\d{2}-\d{2})\.md$/.exec(file)?.[1];
            const clock = /^## (\d{2}:\d{2})/.exec(body)?.[1];
            const type = /^- content-type: (\S+)/m.exec(body)?.[1]?.replace(/_/g, " ");
            const moment = captured && !Number.isNaN(Date.parse(captured)) ? Date.parse(captured) : day && clock ? Date.parse(`${day}T${clock}:00Z`) : null;
            const at = moment !== null ? zonedMinute(moment, zone) : day ? `${day} UTC` : null;
            if (at) when = `${at}${type ? `, ${type}` : ""}`;
            filed = [...body.matchAll(/^- filed: \[\[([^\]|#]+)/gm)].map((m) => m[1]!.split("/").pop()!).filter((title, k, list) => list.indexOf(title) === k);
            // E12-S16: the model is told what each note is: what the person said or sent, or an agent's note.
            const source = /^- source: (\S+)/m.exec(body)?.[1] ?? null;
            kind = /voice|audio/.test(type ?? "") ? "voice" : isPersonSource(source) ? "own" : captureOrigin(source, body) === "agent" ? "agent" : "note";
            // The heading is the start of the note: the excerpt does not need it twice.
            body = body.replace(/^## [^\n]*\n/, "");
          }
        }
        read.push({ memory, i, body, ...(when ? { when } : {}), ...(filed?.length ? { filed } : {}), ...(kind ? { kind } : {}) });
      } catch {
        // A memory that cannot be read now is left out; the rest still answer.
      }
    }
    // E12-S16: the notes with a passage that holds the question are read whole, so a decision late in
    // a long voice note is not cut; E12-S19: so is the best asked note. Not for time questions: those
    // read every note captured then.
    const askedNumbers = all.filter((memory) => asked.includes(memory.path)).map((memory) => memory.n);
    const whole = new Set(timed ? [] : [...askedNumbers.slice(0, 1), ...memoryChatFocus(question, read.map(({ memory, body, kind }) => ({ n: memory.n, title: memory.title, text: memoryChatExcerpt(body, "", Number.MAX_SAFE_INTEGER), own: kind === "voice" || kind === "own" })))]);
    const context: MemoryChatContext[] = read.map(({ memory, i, body, when, filed, kind }) => {
      const ranked = i < 3 ? MEMORY_CHAT_TOP_CONTEXT_CHARS : i < 10 ? MEMORY_CHAT_CONTEXT_CHARS : ANSWER_TAIL_CHARS;
      // E12-S32: the person's own notes are read to at least ANSWER_OWN_CHARS wherever they rank: the
      // asked note often ranked 11th or later, or was added as their own note, and gave only 1,000 characters.
      const own = kind === "voice" || kind === "own";
      const budget = whole.has(memory.n) ? MEMORY_CHAT_WHOLE_CONTEXT_CHARS : timed?.window.kind === "range" ? ANSWER_PERIOD_CHARS : own && !timed ? Math.max(ranked, ANSWER_OWN_CHARS) : ranked;
      const title = memory.title === "Your note" && when ? `Your ${/voice/.test(when) ? "voice note" : "note"}` : memory.title;
      return { n: memory.n, path: memory.path, title, text: memoryChatExcerpt(body, `${question} ${memory.snippet ?? ""}`, budget), ...(when ? { when } : {}), ...(filed?.length ? { filed } : {}), ...(kind ? { kind } : {}) };
    });
    const shown = context.map(({ n, path, title }) => ({ n, path, title, url: links.get(n)?.url ?? "", provider: links.get(n)?.provider ?? "github" }));
    if (context.length === 0) return { checked: false, reason: "no_answer", text: "", cited: [], context: shown };
    const [day, clock, zoneName] = zonedMinute(today.getTime(), zone).split(" ") as [string, string, string];
    const weekday = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
    const { system, prompt } = memoryChatPrompt(question, context, `${day} (${weekday}), now ${clock} ${zoneName}`);
    reportTokenCost("ask", [system, prompt]);
    const filter = memoryChatStreamFilter((text) => onText?.(text));
    const output = await llm.streamMemoryChat({ system, prompt }, (delta) => filter.push(delta));
    filter.end();
    // E12-S32: for a question about one thing the host narrows the ABOUT line to the asked note.
    return { ...checkMemoryChatAnswer(output || "", context, timed ? undefined : { question, picks: [...whole] }), context: shown };
  }

  /**
   * EPIC-22 E22-2, Talk it over: one turn of a read-only talk with a persona. The ranked memories
   * are read (an excerpt each, by the passages that match), then one streamed call answers. No
   * tools, no store, no citation check: the reply is labelled Talking, not a checked answer.
   */
  async function talkOverMemories(
    input: { persona: TalkPersona; message: string; history: readonly TalkTurn[]; memories: ReadonlyArray<{ n: number; path: string; title: string; snippet?: string }> },
    onText?: (delta: string) => void,
  ): Promise<{ text: string; cited: number[] } | null> {
    if (!llm.streamMemoryChat) return null;
    assertVault(repo);
    await syncForRead();
    const today = now();
    const read: TalkMemory[] = [];
    for (const [i, memory] of input.memories.entries()) {
      const [file, anchor] = memory.path.split("#^") as [string, string | undefined];
      try {
        const note = await getNote(vaultPath, file, sourceResolver);
        let body = note.body;
        let when: string | undefined;
        if (anchor) {
          const start = body.search(new RegExp(`^## .*?\\s+\\^${anchor.replace(/[^\w-]/g, "")}\\s*$`, "m"));
          if (start >= 0) {
            const following = body.slice(start + 1).search(/^## /m);
            body = body.slice(start, following < 0 ? body.length : start + 1 + following);
            const day = /^Log\/(\d{4}-\d{2}-\d{2})\.md$/.exec(file)?.[1];
            const type = /^- content-type: (\S+)/m.exec(body)?.[1]?.replace(/_/g, " ");
            if (day) when = `${day}${type ? `, ${type}` : ""}`;
            body = body.replace(/^## [^\n]*\n/, "");
          }
        }
        read.push({ n: memory.n, title: memory.title, ...(when ? { when } : {}), text: memoryChatExcerpt(body, `${input.message} ${memory.snippet ?? ""}`, i < 3 ? MEMORY_CHAT_TOP_CONTEXT_CHARS : MEMORY_CHAT_CONTEXT_CHARS) });
      } catch {
        // A memory that cannot be read now is left out; the talk goes on with the rest.
      }
    }
    const { system, prompt } = memoryTalkPrompt(input.persona, input.message, read, input.history, today.toISOString().slice(0, 10));
    reportTokenCost("ask", [system, prompt]);
    const output = (await llm.streamMemoryChat({ system, prompt }, (delta) => onText?.(delta))).trim();
    const known = new Set(read.map((memory) => memory.n));
    return { text: output, cited: talkCitations(output).filter((n) => known.has(n)) };
  }

  /**
   * E16-B1: the one Send button's decision. One small call on the chat model, no tools, no vault
   * read; the plain rules decide when there is no chat model or its reply does not parse. Read-only.
   */
  async function routeSend(message: string): Promise<SendRoute> {
    if (!llm.streamMemoryChat) return ruleSendRoute(message);
    const { system, prompt } = sendRoutePrompt(message);
    reportTokenCost("ask", [system, prompt]);
    const output = await llm.streamMemoryChat({ system, prompt }, () => {});
    return parseSendRoute(output, message) ?? ruleSendRoute(message);
  }

  /** The desk's before and after search: the top five memories, each with its place in the tree. */
  async function deskSearch(query: string): Promise<string[]> {
    openMemoryIndex()?.markDirty();
    const hits = await rankedSearch(query).catch(() => [] as Hit[]);
    return hits.slice(0, 5).map((hit) => {
      const title = hit.title || hit.path.split("/").pop()!.replace(/\.md(#.*)?$/, "");
      return hit.treePath ? `${title} · ${hit.treePath}` : title;
    });
  }

  /**
   * EPIC-14 S3, the memory desk: a job on the memory. The agent reads first, outside the write
   * lane (the chat model, step-capped, metered like every call); then, in the background lane like
   * the weekly sweep, its plan is applied, checked (no words rewritten, nothing deleted, Log/
   * untouched, tree lint no worse) and published as ONE commit. A plan touching more than
   * maxTouched memories is put back and returned as needs_go for the person's yes.
   */
  async function deskJob(input: DeskJobInput): Promise<DeskJobResult> {
    assertVault(repo);
    const step = (text: string) => { try { input.onStep?.(text); } catch { /* progress is best effort */ } };
    let plan = input.plan ?? null;
    let agent = { steps: 0, inputChars: 0 };
    if (!plan) {
      if (!llm.streamMemoryChat) return { status: "refused", reason: "The memory desk needs Zenod's chat model, which is not set up here.", agent };
      await syncForRead();
      const outcome = await runDeskAgent({
        request: input.request,
        call: ({ system, prompt }) => {
          reportTokenCost("ask", [system, prompt], undefined, "memory_desk");
          // Background work: DeepSeek when the host routes desk jobs there (EPIC-14 S11).
          return (llm.streamBackgroundChat ?? llm.streamMemoryChat)!.call(llm, { system, prompt }, () => {});
        },
        tools: deskReadTools(vaultPath, (query) => rankedSearch(query), now),
        check: (plan) => checkDeskPlan(vaultPath, plan),
        ...(input.maxSteps ? { maxSteps: input.maxSteps } : {}),
        onStep: step,
        ...(input.assertActive ? { assertActive: input.assertActive } : {}),
      });
      agent = { steps: outcome.steps, inputChars: outcome.inputChars };
      if (outcome.status === "refused") return { status: "refused", reason: outcome.reason, agent };
      if (outcome.status === "answer") return { status: "answered", answer: outcome.answer, agent };
      plan = outcome.plan;
    }
    const approved = plan;
    const maxTouched = input.maxTouched ?? DESK_MAX_TOUCHED;
    step(`Making ${approved.changes.length} change${approved.changes.length === 1 ? "" : "s"}`);
    const result = await queue.run(async (): Promise<DeskJobResult> => {
      input.assertActive?.();
      await assertNoInterruptedFiling();
      if ((await repo.pendingChanges()).length > 0) throw new Error("desk_dirty_worktree");
      await repo.pull().catch(() => {});
      lastSyncMs = now().getTime();
      const query = approved.search || approved.title;
      const before = await deskSearch(query);
      const treeBefore = await buildTreeIndex(vaultPath);
      const errorsOf = async () => (await lintTree(vaultPath)).issues.filter((issue) => issue.severity === "error").length;
      const lintBefore = await errorsOf();
      const writes = new TrackedWrites(vaultPath);
      try {
        const { edits, views } = await applyDeskChanges(vaultPath, approved.changes, writes);
        const changes = await repo.pendingChanges();
        if (changes.length === 0) return { status: "nothing", reason: "Your memory is already filed that way. Nothing changed.", plan: approved, agent };
        const problems = [...checkDeskChanges(changes), ...checkEvidenceImmutability(changes).map((entry) => `${entry.path}: ${entry.message}`)];
        const lintAfter = await errorsOf();
        if (lintAfter > lintBefore) problems.push(`the tree would have ${lintAfter - lintBefore} more problem${lintAfter - lintBefore === 1 ? "" : "s"}`);
        if (problems.length > 0) throw new DeskChangeError(`The desk stopped before changing anything: ${problems.slice(0, 3).join("; ")}`);
        const touched = await deskTouched(treeBefore, vaultPath, writes.paths);
        if (touched > maxTouched) {
          await writes.revert();
          await repo.discardChanges().catch(() => {});
          return { status: "needs_go", plan: approved, changes: views, touched, agent };
        }
        input.assertActive?.();
        const revision = await repo.commitAndPublish(`memory desk: ${approved.title}`);
        return { status: "done", plan: approved, edits, changes: views, touched, search: { query, before, after: [] }, revision, agent };
      } catch (error) {
        await writes.revert();
        await repo.discardChanges().catch(() => {});
        throw error;
      }
    }, "background");
    if (result.status === "done") result.search.after = await deskSearch(result.search.query);
    return result;
  }

  /** Undo a desk job: each of its edits put back (a line changed since is left alone), as ONE commit. */
  async function undoDeskJob(input: { title: string; edits: DeskEdit[] }): Promise<DeskUndoResult> {
    assertVault(repo);
    return queue.run(async (): Promise<DeskUndoResult> => {
      await assertNoInterruptedFiling();
      if ((await repo.pendingChanges()).length > 0) throw new Error("desk_dirty_worktree");
      await repo.pull().catch(() => {});
      lastSyncMs = now().getTime();
      const writes = new TrackedWrites(vaultPath);
      try {
        const { undone, skipped } = await undoDeskEdits(vaultPath, input.edits, writes);
        const changes = await repo.pendingChanges();
        if (changes.length === 0) return { revision: null, undone, skipped };
        const restoring = new Set(input.edits.flatMap((edit) => (edit.kind === "line_remove" ? [edit.line] : [])));
        const problems = [...checkDeskChanges(changes, restoring), ...checkEvidenceImmutability(changes).map((entry) => `${entry.path}: ${entry.message}`)];
        if (problems.length > 0) throw new DeskChangeError(`Undo stopped before changing anything: ${problems.slice(0, 3).join("; ")}`);
        const revision = await repo.commitAndPublish(`memory desk: undo ${input.title}`);
        return { revision, undone, skipped };
      } catch (error) {
        await writes.revert();
        await repo.discardChanges().catch(() => {});
        throw error;
      }
    }, "background");
  }

  /** E12-S27: the filings to check, Zenod's least sure first (placementReview.ts). Read only. */
  async function placementReview(request: { limit?: number } = {}): Promise<PlacementReview> {
    assertVault(repo);
    await syncForRead();
    return readPlacementReview(vaultPath, request);
  }

  /**
   * E12-S27: the person says where a page belongs, on the tree in the app. `to` moves it under that
   * page (the memory desk's move, so the same guard: only `parent:`, `memory:` and `provisional:`
   * change, Log/ untouched, tree lint no worse); no `to` confirms it where it is. Either way it is
   * no longer provisional, and a correction record in the S6 landing feedback shape is written to
   * `.brain/tree-corrections.jsonl`. ONE commit; no model call.
   */
  async function correctPlacement(input: { page: string; to?: string | null }): Promise<PlacementCorrectionResult> {
    assertVault(repo);
    return queue.run(async (): Promise<PlacementCorrectionResult> => {
      await assertNoInterruptedFiling();
      if ((await repo.pendingChanges()).length > 0) throw new Error("desk_dirty_worktree");
      await repo.pull().catch(() => {});
      lastSyncMs = now().getTime();
      // A move creates no file: one scan serves the lint before and after.
      const snapshot = await scanVault(vaultPath);
      const index = await buildTreeIndex(vaultPath, snapshot);
      const page = index.fields.has(input.page) ? input.page : index.resolveRef(input.page.replace(/\.md$/, ""));
      if (!page || !index.fields.has(page)) throw new DeskChangeError("That memory is not a page in your tree.");
      const title = index.rootsByPath.get(page.toLowerCase())?.name ?? index.fields.get(page)!.title;
      const before = placeOf(index, page);
      const from = parentTitle(index, page);
      const writes = new TrackedWrites(vaultPath);
      try {
        const move = input.to ? { op: "move" as const, page, to: input.to, confirm: true } : { op: "confirm" as const, page };
        const { edits } = await applyDeskChanges(vaultPath, [move], writes);
        const after = await buildTreeIndex(vaultPath);
        const to = input.to ? (after.fields.has(input.to) ? input.to : after.resolveRef(input.to.replace(/\.md$/, ""))) : null;
        const toTitle = to ? after.rootsByPath.get(to.toLowerCase())?.name ?? after.fields.get(to)?.title ?? to : null;
        const note = await latestNoteFor(vaultPath, page);
        const record = newCorrection({
          title, action: input.to ? "move" : "confirm", note_id: note.noteId, memory_id: page, zenod_page: title, zenod_parent: from,
          verdict: input.to ? "no" : "yes", confidence: note.confidence,
          correction: input.to ? `wrong parent: moved from ${from ?? "the root"} to ${toTitle}` : "right place",
          ...(to ? { moved_to: toTitle!, moved_to_path: to } : {}), ...(edits.length ? { edits } : {}),
        }, now());
        await appendCorrection(vaultPath, record, writes);
        const changes = await repo.pendingChanges();
        const problems = [...checkDeskChanges(changes.filter((change) => change.path !== CORRECTIONS_PATH)),
          ...checkEvidenceImmutability(changes).map((entry) => `${entry.path}: ${entry.message}`)];
        // Only the moved page and the pages below it changed place: the tree lint must find nothing wrong with them.
        const moved = new Set<string>();
        const below = (path: string) => { if (moved.has(path)) return; moved.add(path); for (const child of after.children(path)) below(child); };
        below(page);
        const errorKeys = (tree: typeof index) => lintTreeIndex(tree, snapshot.files).issues
          .filter((issue) => issue.severity === "error" && moved.has(issue.path)).map((issue) => ({ key: `${issue.path}\n${issue.rule}`, issue }));
        // An old problem on a moved page (the person's vault may have some) is no reason to refuse; a new one is.
        const had = new Set(errorKeys(index).map((entry) => entry.key));
        const broken = errorKeys(after).filter((entry) => !had.has(entry.key)).map((entry) => entry.issue);
        if (broken.length > 0) problems.push(`the tree would have ${broken.length} more problem${broken.length === 1 ? "" : "s"}: ${broken[0]!.message}`);
        if (problems.length > 0) throw new DeskChangeError(`Nothing was changed: ${problems.slice(0, 3).join("; ")}`);
        const revision = await repo.commitAndPublish(input.to ? `memory: you moved ${title} under ${toTitle}` : `memory: you confirmed ${title}`);
        openMemoryIndex()?.markDirty();
        return { id: record.id, action: record.action, page, title, before, after: placeOf(after, page), revision };
      } catch (error) {
        await writes.revert();
        await repo.discardChanges().catch(() => {});
        throw error;
      }
    }, "background");
  }

  /** E12-S27: put a move or confirm back (its edits, last first), with an undo record. ONE commit. */
  async function undoPlacementCorrection(input: { id: string }): Promise<PlacementCorrectionResult> {
    assertVault(repo);
    return queue.run(async (): Promise<PlacementCorrectionResult> => {
      await assertNoInterruptedFiling();
      if ((await repo.pendingChanges()).length > 0) throw new Error("desk_dirty_worktree");
      await repo.pull().catch(() => {});
      lastSyncMs = now().getTime();
      const records = await readCorrections(vaultPath);
      const record = records.find((item) => item.id === input.id && item.action !== "undo");
      if (!record) throw new DeskChangeError("That change is not in your memory's history.");
      if (records.some((item) => item.undoes === record.id)) throw new DeskChangeError("That change was already undone.");
      const writes = new TrackedWrites(vaultPath);
      try {
        const { skipped } = await undoDeskEdits(vaultPath, record.edits ?? [], writes);
        if (skipped > 0) throw new DeskChangeError("The page changed since, so it was left as it is.");
        const index = await buildTreeIndex(vaultPath);
        const undo = newCorrection({
          title: record.zenod_page, action: "undo", undoes: record.id, note_id: record.note_id, memory_id: record.memory_id, zenod_page: record.zenod_page,
          zenod_parent: record.moved_to ?? record.zenod_parent, verdict: null, confidence: record.confidence, correction: "undone",
        }, now());
        await appendCorrection(vaultPath, undo, writes);
        const changes = await repo.pendingChanges();
        const problems = [...checkDeskChanges(changes.filter((change) => change.path !== CORRECTIONS_PATH)),
          ...checkEvidenceImmutability(changes).map((entry) => `${entry.path}: ${entry.message}`)];
        if (problems.length > 0) throw new DeskChangeError(`Undo stopped before changing anything: ${problems.slice(0, 3).join("; ")}`);
        const revision = await repo.commitAndPublish(`memory: undo ${record.action === "move" ? "move of" : "confirm of"} ${record.zenod_page}`);
        openMemoryIndex()?.markDirty();
        return { id: undo.id, action: "undo", page: record.memory_id, title: record.zenod_page, before: record.moved_to ?? "", after: placeOf(index, record.memory_id), revision };
      } catch (error) {
        await writes.revert();
        await repo.discardChanges().catch(() => {});
        throw error;
      }
    }, "background");
  }

  /**
   * E9-3c host fallback: search the question's content words, then read the best
   * relevant hit (a page placed in the tree first) through the ask's own tracked
   * read tool, so the read registers supports and sources exactly like a model read.
   */
  async function hostFallbackRead(question: string, tools: VaultReadTools, tree: MemoryTreeIndex | null): Promise<{ path: string; treePath: string | null; read: string; excerpt: string } | null> {
    if (!tools.readNote) return null;
    try {
      // Search ORs its terms, so question words like "what" would match everything:
      // search the content words only, and read nothing when none of them hit.
      const terms = [...new Set((question.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? [])
        .filter((term) => term.length >= 3 && !ASK_FALLBACK_STOP_WORDS.has(term)))];
      if (terms.length === 0) return null;
      // Plain ranked search, untracked: discovery alone never counts as a read here.
      const hits = await Promise.all((await rankedSearch(terms.join(" "))).slice(0, 5).map(async (hit) => ({
        path: hit.path,
        treePath: hit.treePath || (tree && !hit.path.startsWith("Log/") ? await tree.lineageOf(hit.path).then(formatMemoryLineage, () => null) || null : null),
      })));
      // A hit on one common word is not an answer: the page itself must carry at least
      // half the question's content words. Checked untracked, before any read counts.
      const flat = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const relevant = async (path: string): Promise<boolean> => {
        try {
          const note = await getNote(vaultPath, path, sourceResolver);
          const text = ` ${flat(`${path} ${note.body}`)} `;
          return terms.filter((term) => text.includes(` ${flat(term)}`)).length >= Math.ceil(terms.length / 2);
        } catch { return false; }
      };
      // Best ranked relevant hit, preferring a page placed in the tree among the top few.
      const ordered = [...hits.filter((hit) => hit.treePath), ...hits.filter((hit) => !hit.treePath)];
      let top: (typeof hits)[number] | undefined;
      for (const hit of ordered) if (await relevant(hit.path)) { top = hit; break; }
      if (!top) return null;
      const read = await tools.readNote(top.path);
      let excerpt = "";
      try {
        const parsed = JSON.parse(read) as { body?: string; passages?: Array<{ body?: string }> };
        const body = parsed.passages ? parsed.passages.map((passage) => passage.body ?? "").join("\n") : parsed.body ?? "";
        excerpt = body.trim().slice(0, ASK_HOST_EXCERPT_CHARS).trim();
      } catch { /* a plain-text pinned read: no structured excerpt */ }
      return { ...top, read, excerpt };
    } catch (error) {
      console.warn(`[zenod] ask fallback read failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  async function withAnswerLineage(answer: Answer, tree: MemoryTreeIndex): Promise<Answer> {
    if (answer.sources.length === 0) return answer;
    try {
      const lineage = await tree.answerLineage(answer.sources.map((source) => source.path));
      if (lineage.length === 0) return answer;
      return {
        ...answer,
        lineage,
      };
    } catch (error) {
      console.warn(`[zenod] answer lineage failed: ${error instanceof Error ? error.message : String(error)}`);
      return answer;
    }
  }

  // A single retrieval/finalization session is shared by ask and customer chat.
  // The model never owns citation identity, coverage, or temporal-state rendering.
  function memoryAnswerSession(
    question: string,
    contextRefs: string[] = [],
    pinnedSpans: Array<{ path: string; text: string }> = [],
    pinnedSources: Answer["sources"] = [],
    entrySearch?: AskOptions["entrySearch"],
    searchOptions: { agentLogs?: number } = {},
  ) {
    const supportRegistry = new AnswerSupportRegistry();
    // Search discovers candidate paths. Only an actual note/fact read may
    // register source supports and enable typed answer submission.
    let readBusy = false;
    const tools = readTools(contextRefs, entrySearch, true, async hits => {
      if (contextRefs.length) return ""; // Pinned evidence already owns this scope.
      // A Log file (scan search) or one exact Log entry (tier-0 index hit, E9-5a).
      // Discovery hints (pending topics) are never raw hits, even though they carry a ref.
      const rawHits = hits.filter(hit => /^Log\/[^#]+\.md$/.test(hit.path) || (hit.indexKind === "log" && /^Log\/[^#]+\.md#\^e-[0-9a-f]{6}$/.test(hit.path)));
      if (rawHits.length !== 1) return "";
      try {
        const hit = rawHits[0]!;
        if (!hit.snippet.trim()) return "";
        const [file, anchor] = hit.path.split("#^");
        const note = await getNote(vaultPath, file!, sourceResolver);
        const ref = anchor ? `${note.path}#^${anchor}` : uniqueEvidenceRef(note.path, note.body, hit.snippet);
        if (!ref) return "";
        // Search text only locates an entry; actual tracked reads establish support.
        const evidence = await groundedTools.readNote!(ref, { completeSource: true });
        return `Read source evidence:\n${evidence}`;
      } catch {
        return "Automatic source read unavailable; discovery alone is not supporting evidence.";
      }
    }, true, () => { readBusy = true; }, searchOptions);
    const coverageTracker = new RetrievalCoverage(question, contextRefs);
    const readSpans = new Map<string, string>();
    const readPassages: NotePassage[] = [];
    const passageSources = new Map<string, VaultSourceRef>();
    const catalogEntries = new Map<string, EntrySearchResult["entries"][number]>();
    const automaticEntryReads = new Map<string, { snapshot: string; result: Promise<{ passage?: NotePassage | NotePassagePacket; error?: string }> }>();
    let automaticEntryCharsRemaining = 20_000;
    const completeSourceReads = new Map<string, Promise<string>>();
    let catalogSnapshotValid = true;
    const conversationReadSpans: Array<{ path: string; text: string }> = [];
    let factReadAttempts = 0;
    let explicitFactReadAttempts = 0;
    const factViews: FactView[] = [];
    const factReadWarnings: string[] = [];
    const factSources: Answer["sources"] = [];
    const factReads: Array<{ input: import("./temporalFacts.js").FactReadInput; result: string }> = [];
    const automaticFactFailures = new Set<string>();
    const historicalQuestion = /\b(?:was|were|previously|formerly|histor(?:y|ical)|before|as\s+of|used\s+to|back\s+then)\b/i.test(question)
      || (!/\b(?:current|now|today)\b/i.test(question) && /\b(?:19|20)\d{2}\b/.test(question));
    const automaticFacts = new Map<string, { input: import("./temporalFacts.js").FactReadInput; result: string; view: FactView }>();
    const automaticFactReads = new Map<string, Promise<void>>();
    async function automaticFactProjection(path: string) {
      const normalizedPath = normalizeMarkdownNotePath(path);
      const explicit = () => factReads.some(read => normalizeMarkdownNotePath(read.input.path) === normalizedPath);
      if (contextRefs.length > 0 || path.includes("#") || normalizedPath.startsWith("Log/") || !tools.readFacts || explicit()) return;
      if (!automaticFactReads.has(normalizedPath)) {
        automaticFactReads.set(normalizedPath, (async () => {
          const note = await getNote(vaultPath, normalizedPath, sourceResolver);
          // Unverified metadata is only an applicability signal, never evidence.
          if (!Array.isArray(note.frontmatter.memoryFacts) || !note.frontmatter.memoryFacts.length) return;
          try {
            if (++factReadAttempts > 4) throw new Error("Fact read budget exhausted");
            const input = { path: normalizedPath };
            const result = await tools.readFacts!(input);
            automaticFacts.set(normalizedPath, { input, result, view: JSON.parse(result) as FactView });
          } catch {
            // Optional enrichment cannot invalidate a successful prose/search read.
            automaticFactFailures.add(normalizedPath);
          }
        })());
      }
      await automaticFactReads.get(normalizedPath);
      return explicit() ? undefined : automaticFacts.get(normalizedPath);
    }
    let attempted = false;
    const groundedTools: VaultReadTools = {
      ...tools,
      ...(tools.readFacts ? { readFacts: async (input: import("./temporalFacts.js").FactReadInput) => {
        explicitFactReadAttempts++;
        let text: string;
        try {
          if (++factReadAttempts > 4) throw new Error("Fact read budget exhausted; narrow the selected notes/keys.");
          text = await tools.readFacts!(input);
        } catch (error) {
          factReadWarnings.push("A requested fact read failed or exceeded the four-note read budget. The answer is partial; repeat with a narrower note/key/date scope.");
          throw error;
        }
        const view = JSON.parse(text) as FactView;
        factViews.push(view);
        factReads.push({ input, result: text });
        factSources.push(...view.facts.flatMap(fact => fact.source ? [fact.source] : []));
        return JSON.stringify({ ...view, answerSupports: supportRegistry.addFacts(view), answerInstruction: ANSWER_SUPPORT_INSTRUCTION });
      } } : {}),
      searchChats: async (query: string) => {
        const result = await tools.searchChats(query); coverageTracker.chats = true;
        if (result.trim() && result.trim() !== "no results") conversationReadSpans.push({ path: "conversation-history", text: result });
        return result;
      },
      ...(tools.searchEntries ? { searchEntries: async (input: EntrySearchInput) => {
        coverageTracker.exhaustive ||= input.exhaustive === true;
        const entries: EntrySearchResult["entries"] = [];
        let nextInput = { ...input, limit: Math.min(input.limit ?? 20, 20) };
        let page: EntrySearchResult | undefined;
        const exhaustive = input.exhaustive === true || coverageTracker.exhaustive;
        do {
          if (!coverageTracker.reserveEntryPage()) {
            if (!page) {
              coverageTracker.failSearch(nextInput, "search_entries: page budget exhausted");
              throw new Error("Entry page budget exhausted; coverage is partial. Continue in another ask using the reported search query and cursor.");
            }
            break;
          }
          try { page = JSON.parse(await tools.searchEntries!(nextInput)) as EntrySearchResult; }
          catch (error) { coverageTracker.failSearch(nextInput, "search_entries: " + String(error)); throw error; }
          coverageTracker.recordSearch(nextInput, page);
          entries.push(...page.entries);
          if (!exhaustive || !page.pagination.nextCursor) break;
          nextInput = { ...nextInput, cursor: page.pagination.nextCursor };
        } while (true);
        const evidence = [];
        const eligible = [...new Set(entries.map(entry=>entry.evidenceRef))]
          .filter(ref=>!automaticEntryReads.has(ref)).slice(0,Math.max(0,5-automaticEntryReads.size-completeSourceReads.size));
        for (const entry of entries) {
          catalogEntries.set(entry.evidenceRef, entry);
          // Reuse the ordinary tracked reader: exact anchors, budgets, failed reads,
          // source identity and continuation coverage obey the same contract.
          // Pinned follow-ups keep their explicit-read authority, as fact projection does.
          if (contextRefs.length === 0 && !automaticEntryReads.has(entry.evidenceRef) && automaticEntryReads.size + completeSourceReads.size < 5 && automaticEntryCharsRemaining >= 256) {
            // Reserve this entry's share before awaiting any read. Concurrent and
            // repeated searches share the same allowance; short entries refund it.
            const remainingEntries=eligible.filter(ref=>!automaticEntryReads.has(ref)).length;
            const allowance=Math.max(256,Math.floor(automaticEntryCharsRemaining/Math.max(1,remainingEntries)));
            automaticEntryCharsRemaining-=allowance;
            automaticEntryReads.set(entry.evidenceRef, { snapshot: page!.pagination.snapshot, result: (async () => {
              const pieces:NotePassage[]=[];let consumed=0,error:string|undefined;
              try {
                let cursor:string|undefined;
                do {
                  const piece=JSON.parse(await groundedTools.readNote!(entry.evidenceRef,{maxChars:Math.min(8000,allowance-consumed),...(cursor?{cursor}:{})})) as NotePassage;
                  pieces.push(piece);consumed+=piece.body.length;
                  cursor=piece.nextCursor??undefined;
                  if(!piece.body.length)break;
                }while(cursor&&allowance-consumed>=256);
              }catch(cause){error=String(cause);}
              finally{automaticEntryCharsRemaining+=Math.max(0,allowance-consumed);}
              const first=pieces[0],last=pieces.at(-1);
              const passage=pieces.length===1?first:first&&last?{
                source:first.source,readPath:entry.evidenceRef,version:first.version,part:first.part,passages:pieces,
                nextCursor:last.nextCursor,bodyChars:consumed,
                readPartial:!!error||first.extent.start>first.extent.sectionStart||last.extent.end<last.extent.sectionEnd,
              }:undefined;
              return {...(passage?{passage}:{}),...(error?{error}:{})};
            })() });
          }
          const read = automaticEntryReads.get(entry.evidenceRef);
          if (read && read.snapshot !== page!.pagination.snapshot) {
            catalogSnapshotValid = false;
            coverageTracker.invalidate(input);
          }
          if (read) evidence.push({
            evidenceRef: entry.evidenceRef,
            capture: { capturedAt: entry.capturedAt, contentType: entry.contentType, source: entry.source },
            ...(read.snapshot === page!.pagination.snapshot ? await read.result : { error: "Entry snapshot changed; restart retrieval before using the earlier passage." }),
          });
        }
        return JSON.stringify({ entries, pagination: page!.pagination, evidence,
          coverage: coverageTracker.result(),
          instruction: "Evidence contains actual exact-entry passage reads (up to 5 entries and 20000 characters shared per answer). Use capture.capturedAt as the source time; raw Log headings are processing time. Synthesize only from successful passage bodies, not discovery snippets. Follow passage nextCursor or read unread exact refs when needed. Partial passages do not establish absence or complete coverage. Complete means only the echoed lexical/metadata scope, not all semantic matches or unsynced/deleted history." });
      } } : {}),
      ...(tools.readNote
        ? {
            readNote: async (path: string, readOptions?: NoteReadOptions & { completeSource?: boolean | undefined }) => {
              if (readOptions?.completeSource) {
                if (readOptions.part === "frontmatter" || readOptions.cursor) throw new Error("Complete-source reads start at the beginning of body scope. Continue an existing cursor with an ordinary bounded read instead.");
                const key = JSON.stringify([path, readOptions]);
                const cached = completeSourceReads.get(key);
                if (cached) return cached;
                if (completeSourceReads.size + automaticEntryReads.size >= 5 || automaticEntryCharsRemaining < 256) {
                  throw new Error("Automatic source allowance exhausted; continue with ordinary bounded source reads and report partial coverage.");
                }
                // Reserve before any await; whole-source and catalog reads
                // share the same existing automatic allowance, not a second budget.
                const allowance = automaticEntryCharsRemaining;
                automaticEntryCharsRemaining -= allowance;
                const result = (async () => {
                  const pieces: Array<NotePassage & { answerSupports?: import("./answerSupport.js").AnswerSupportHint[] }> = [];
                  let consumed = 0;
                  let error: string | undefined;
                  let exactPath = path;
                  try {
                    if (!/^Log\/.+\.md#\^e-[0-9a-f]{6}$/i.test(exactPath)) {
                      // Resolve exactly one entry using the reader's structural and
                      // literal-query rules. Metadata lookup is not answer support;
                      // the anchored chunks below must still be read and validated.
                      const note = await getNote(vaultPath, path, sourceResolver);
                      const resolved = uniqueEvidenceRef(note.path, note.body, readOptions.query)
                        // An unmatched locator cannot make a structurally unique
                        // source ambiguous. Never widen to a multi-entry daily log.
                        ?? uniqueEvidenceRef(note.path, note.body);
                      if (!resolved) {
                        const bounded = JSON.parse(await groundedTools.readNote!(path, { ...readOptions, completeSource: false, maxChars: Math.min(8000, readOptions.maxChars ?? 8000, allowance) }));
                        consumed += "passages" in bounded ? bounded.passages.reduce((sum: number, piece: NotePassage) => sum + piece.body.length, 0) : bounded.body?.length ?? 0;
                        return JSON.stringify({ ...bounded, readPartial: true, instruction: "No unique exact source was identified. Select one evidenceRef before a whole-source summary; these bounded excerpts do not establish whole-log coverage." });
                      }
                      exactPath = resolved;
                    }
                    let cursor: string | undefined;
                    do {
                      const piece = JSON.parse(await groundedTools.readNote!(exactPath, {
                        maxChars: Math.min(8000, readOptions.maxChars ?? 8000, allowance-consumed), ...(cursor ? { cursor } : {}),
                      })) as typeof pieces[number];
                      consumed += piece.body.length;
                      const first = pieces[0];
                      if (piece.identity !== exactPath || (first && piece.version !== first.version)) throw new Error("Source snapshot changed during complete reading; repeat its reads.");
                      pieces.push(piece);
                      cursor = piece.nextCursor ?? undefined;
                      if (!piece.body.length) break;
                    } while (cursor && allowance-consumed >= 256);
                  } catch (cause) { error = String(cause); }
                  finally { automaticEntryCharsRemaining += Math.max(0, allowance-consumed); }
                  if (!pieces.length) throw new Error(error ?? "No source passage could be read within the automatic allowance.");
                  const first = pieces[0]!, last = pieces.at(-1)!;
                  return JSON.stringify({ source: first.source, readPath: exactPath, identity: first.identity, version: first.version, part: first.part,
                    passages: pieces, nextCursor: last.nextCursor, bodyChars: consumed,
                    readPartial: !!error || first.extent.start > first.extent.sectionStart || last.extent.end < last.extent.sectionEnd,
                    ...(error ? { error } : {}), answerInstruction: ANSWER_SUPPORT_INSTRUCTION });
                })();
                completeSourceReads.set(key, result);
                return result;
              }
              const normalizedPath = normalizeMarkdownNotePath(path.split("#")[0]!);
              const pinnedForPath = pinnedSpans.filter(
                (span) => normalizeMarkdownNotePath(span.path) === normalizedPath,
              );
              if (pinnedForPath.length > 0 && !path.includes("#") && !Object.values(readOptions ?? {}).some((value) => value !== undefined)) {
                const text = pinnedForPath.map((span) => span.text).join("\n\n");
                readSpans.set(normalizedPath, text);
                return text;
              }
              let text: string;
              try {
                if (!coverageTracker.reserveRead()) throw new Error("Passage read budget exhausted; coverage is partial. Continue with the reported unread refs/cursors.");
                text = await tools.readNote!(path, readOptions);
                coverageTracker.failedReads.delete(path);
              } catch (error) { coverageTracker.failedReads.add(path); throw error; }
              const passage = JSON.parse(text) as NotePassage | NotePassagePacket;
              const sections = "passages" in passage ? passage.passages : [passage];
              let answerSupportPartial = false;
              let remainingHintBudget = 32;
              const answerSupports = sections.flatMap(section => {
                coverageTracker.recordRead(section);
                readPassages.push(section);
                const hints = supportRegistry.addPassage(section, remainingHintBudget);
                remainingHintBudget -= hints.length;
                answerSupportPartial ||= supportRegistry.lastPassageSelectionPartial;
                passageSources.set(section.identity, { ...section.source, path: section.identity.includes("#^") ? section.identity : section.source.path });
                return hints;
              });
              const readPartial = "readPartial" in passage ? passage.readPartial : passage.truncated;
              // Ordinary meaning-page body reads must not hide source-qualified
              // facts behind a stale prefix. Reuse the bounded verified projection.
              // Exact/pinned evidence and explicit metadata inspection keep their scope.
              {
                const facts = await automaticFactProjection(path);
                if (facts) return JSON.stringify({ ...passage, answerSupports, answerSupportPartial, readPartial, factView: { ...facts.view, answerSupports: supportRegistry.addFacts(facts.view) },
                  instruction: ANSWER_SUPPORT_INSTRUCTION });
              }
              return JSON.stringify({ ...passage, answerSupports, answerSupportPartial, readPartial, answerInstruction: ANSWER_SUPPORT_INSTRUCTION });
            },
          }
        : {}),
    };
    const trackedTools = Object.fromEntries(Object.entries(groundedTools).map(([name, tool]) => [name,
      (...args: unknown[]) => {
        attempted = true;
        return (tool as (...args: unknown[]) => unknown)(...args);
      },
    ])) as unknown as VaultReadTools;
    return {
      tools: trackedTools,
      registerPinned: (passage: NotePassage) => {
        const answerSupports = supportRegistry.addPassage(passage);
        return { answerSupports, answerSupportPartial: supportRegistry.lastPassageSelectionPartial };
      },
      toolAttempted: () => attempted,
      /** True once the ask read anything: a passage, a fact view, or an entry enumeration (even an empty one). */
      sourceRead: () => passageSources.size > 0 || factSources.length > 0 || readSpans.size > 0 || automaticFacts.size > 0
        || factViews.length > 0 || explicitFactReadAttempts > 0 || conversationReadSpans.length > 0 || coverageTracker.scopes().length > 0,
      required: (readPaths: string[]) => readBusy || attempted || readPaths.length > 0 || coverageTracker.exhaustive
        || (Boolean(repo) && explicitMemoryRequest(question)),
      finalize: async (result: import("../llm/types.js").AnswerResult): Promise<Answer> => {
        if (readBusy) return { text: MEMORY_FILING_BUSY_TEXT, sources: [] };
        // Projection and source evidence must still describe the same local snapshot.
        // An explicit key/date read supersedes the automatic page projection,
        // regardless of tool order. Never mix current auto facts into historical scope.
        // Current projections cannot resolve a requested historical scope. Let the
        // model select read_facts(asOf) or retain its grounded historical prose.
        const automatic = [...automaticFacts.values()].filter(auto => !historicalQuestion && !factReads.some(read => normalizeMarkdownNotePath(read.input.path) === auto.input.path));
        const relevantAutomaticFailure = [...automaticFactFailures].some(path => !factReads.some(read => normalizeMarkdownNotePath(read.input.path) === path));
        const allFactViews = [...factViews, ...automatic.map(read => read.view)];
        const finalFactViews = allFactViews;
        const useFactAnswer = explicitFactReadAttempts > 0 || automatic.length > 0 || relevantAutomaticFailure;
        const finalFactWarnings = [...factReadWarnings, ...(relevantAutomaticFailure
          ? ["A relevant page fact projection failed or exceeded the four-note budget; current state is not established for that page."] : [])];
        // T7-F11: the re-checks run together, so they share one vault revision probe. One after another, each
        // probed the Drive vault again (production 4011d6ae: 25 s between the last round and the reply).
        const factSnapshotChanged = (await Promise.all([...factReads, ...automatic].map(async read => {
          try { return await tools.readFacts!(read.input) !== read.result; }
          catch { return true; }
        }))).some(Boolean);
        if (factSnapshotChanged) factSources.length = 0;
        // Sources must come from successful host reads, never model-supplied readPaths or search hits.
        const sources = [
          ...pinnedSources,
          ...factSources,
          ...(factSnapshotChanged ? [] : automatic.flatMap(read => read.view.facts.flatMap(fact => fact.source ? [fact.source] : []))),
          ...passageSources.values(),
        ].filter((source, index, all) => all.findIndex((candidate) => candidate.path === source.path) === index);
        // Enumeration and subsequent reads must still describe the same local snapshot.
        for (const scope of coverageTracker.scopes()) {
          try {
            const current = JSON.parse(await tools.searchEntries!({ ...scope.query, limit: 1 })) as EntrySearchResult;
            if (current.pagination.snapshot !== scope.snapshot) { catalogSnapshotValid = false; coverageTracker.invalidate(scope.query); }
          } catch { catalogSnapshotValid = false; coverageTracker.invalidate(scope.query); }
        }
        const coverage = coverageTracker.result();
        const exhaustiveRefs = coverageTracker.enumeratedRefs();
        const boundedAudit = coverage.status === "complete-bounded-scope" && exhaustiveRefs.size > 0;
        let text: string;
        const absence = coverage.status !== "partial" && (coverage.continuation.length > 0 || coverage.failedReads.length > 0)
          ? suppressIncompleteAbsence(result.text) : { text: result.text, suppressed: false };
        const groundingInput = {
            // A complete typed audit has an explicit host-filtered evidence scope;
            // generic date/audit words must not discard its successfully read entries.
            question: boundedAudit ? "" : question,
            text: absence.text,
            readSpans: [
              ...conversationReadSpans,
              ...[...readSpans].map(([path, text]) => ({ path, text })),
              ...readPassages.filter(passage => !boundedAudit || exhaustiveRefs.has(passage.identity)).map((passage) => ({
                path: passage.source.path, text: passage.body, version: passage.version, start: passage.extent.start,
                ...(passage.identity.includes("#^") ? { verifiedAnchor: passage.identity.split("#^")[1]! } : {}),
              })),
            ],
            pinnedSpans,
            ...(catalogSnapshotValid ? { selectedEvidenceRefs: new Set(catalogEntries.keys()) } : {}),
        };
        if (coverage.status === "partial" || !catalogSnapshotValid) {
          coverage.status = "partial";
          const enumerated = coverage.searches.reduce((n, search) => n + search.enumeratedEntries, 0);
          const matched = coverage.searches.reduce((n, search) => n + search.matchedEntries, 0);
          const unread = coverage.searches.reduce((n, search) => n + search.unreadEvidenceRefs.length, 0);
          const progress = coverage.searches.length > 0
            ? `${enumerated} of ${matched} matching entries enumerated; ${unread} enumerated entries still require complete evidence reads.`
            : "No bounded entry scope was enumerated.";
          text = `Coverage is partial. I cannot give a complete audit from this turn. ${progress} ${coverage.continuation.length > 0 ? "Continue with the queries, exact refs and cursors in coverage.continuation; restart a search if its snapshot changed." : "Use search_entries with the requested date/source/content scope, then read its exact evidence refs before synthesis."}`;
        } else if (result.supportProtocolError) {
          text = ANSWER_PROTOCOL_FAILURE_TEXT;
        } else if (result.supportSelections !== undefined) {
          const selections = result.supportSelections;
          const selectedSnapshotChanged = factSnapshotChanged || (await Promise.all([
            ...supportRegistry.selectedViews(selections).map(async view => {
              const input = { path: view.path, ...(view.key ? { key: view.key } : {}), ...(view.mode === "historical" ? { asOf: view.asOf } : {}) };
              try { return JSON.stringify(JSON.parse(await tools.readFacts!(input))) !== JSON.stringify(view); }
              catch { return true; }
            }),
            ...supportRegistry.selectedPassages(selections).map(async passage => {
              try { return (JSON.parse(await tools.readNote!(passage.readPath, { maxChars: 256 })) as NotePassage).version !== passage.version; }
              catch { return true; }
            }),
          ])).some(Boolean);
          text = selectedSnapshotChanged ? "The selected source snapshot changed during this question. Repeat its source/fact reads before answering." : supportRegistry.render(result.supportSelections, result.analysisText).text;
        } else if (useFactAnswer) {
          text = factSnapshotChanged ? "The fact or evidence snapshot changed during this question. I cannot establish current or historical state from mixed snapshots. Repeat the same note/key/date read against the new snapshot."
            : [finalFactViews.length ? renderFactViews(finalFactViews) : "No structured current fact was selected for this question. Raw quotations describe reports, not established current state.", ...new Set(finalFactWarnings)].filter(Boolean).join("\n\n");
        } else if (sources.length === 0 && conversationReadSpans.length === 0) {
          text = "I couldn't verify an answer from source text read for this question. Search results and listed citations alone are not supporting evidence.";
        } else {
          text = sanitizeGroundedAnswer(groundingInput);
        }
        if (absence.suppressed) {
          coverage.status = "partial";
          text += "\n\nCoverage is partial: some evidence remains unread. Absence is not established; continue with the exact refs/cursors in coverage.continuation.";
        }
        if (coverage.status === "complete-bounded-scope") {
          const scope = coverage.searches.length > 0
            ? coverage.searches.map(search => `${search.enumeratedEntries}/${search.matchedEntries} entries matching ${JSON.stringify(search.query)}`).join("; ") + " in the local memory snapshot only. Unsynced/deleted history is outside this scope."
            : "the explicitly pinned evidence refs only.";
          text += `\n\nCoverage: complete for ${scope}`;
        }
        return { text, sources, coverage };
      },
    };
  }


  // Iteration-6 — the reply gate. On an ACTION turn (this turn invoked a side-effect
  // tool — a send, an issue write, an execution dispatch/approval, or a resolved standing
  // draft approval) the delivered text is EXCLUSIVELY the concatenation of those tools'
  // own receipt text, discarding the model's free text for that turn outright. This is a
  // hard runtime interception, not prose policing: earlier iterations reconciled/corrected
  // the model's claims after the fact (reconcileTaskingReply below) and told the persona to
  // "relay verbatim", but nothing structurally stopped the model from writing something
  // else — a static string scan can't constrain runtime generation. See replyGate.ts.
  //
  // Non-action turns are untouched: the model can finish a turn with no closing text —
  // most often when it exhausts its step budget mid-tool-call (generateText then returns
  // ""). An empty reply is silently dropped by the WhatsApp gateway and looks like Zeno
  // ignoring the user, so always produce *something*: the real tool results if any ran,
  // otherwise an honest retry notice. Then reconcile the drafted reply against the tools
  // that actually ran this turn (reconcileTaskingReply is grounding-aware — it only
  // corrects fabricated mutations, leaving genuine results and read-only summaries
  // untouched). Without this the model could narrate a successful create that 404'd —
  // e.g. "All five tickets placed in zenod/zenod #1..#5" when the repo doesn't resolve.
  function finalizeReply(
    rawText: string,
    actions: TaskingAction[],
    userMessage: string,
    cid: string,
  ): ReplyGateOutcome {
    const gate = applyReplyGate(rawText, actions, (event) => {
      console.warn(
        `[reply-gate] intercepted final reply (${event.tools.join(", ") || "no tools"}) — discarded unsupported model text or preserved MCP evidence. discarded=${JSON.stringify(event.discardedText)}`,
      );
    });
    if (gate.isActionTurn) return gate;

    // P-1 — a bare affirmative ("approved", "yes") that resolved NOTHING this turn (no
    // tool ran at all, so the reply gate above never engaged) must never fall through to
    // the model's own free-form prose ("Understood. What would you like to do next?").
    // Approval is state, not vocabulary (approvalTokens.ts): with no tool invoked and no
    // live standing-draft token for this conversation, the only honest reply is the same
    // deterministic zero-state the token guard itself renders for a resolved bare
    // affirmative.
    if (actions.length === 0 && isAffirmativeApproval(userMessage)) {
      const text = hasAnyLiveApprovalToken(cid)
        ? "Nothing was sent; the pending action was not executed."
        : NOTHING_PENDING_TO_APPROVE_TEXT;
      return {
        isActionTurn: false,
        kind: "failure",
        text,
        intercepted: text.trim() !== rawText.trim(),
      };
    }

    const drafted = gate.text.trim()
      ? gate.text
      : summarizeActionsForReply(actions)
        ? `${summarizeActionsForReply(actions)}\n\n(That's what I did — I ran out of room to write a fuller reply.)`
        : "I couldn't compose a reply to that one — mind rephrasing or sending it again?";
    const text = reconcileTaskingReply(drafted, actions);
    return {
      ...gate,
      text,
      ...(text.trim() !== gate.text.trim()
        ? { kind: "failure" as const, intercepted: true }
        : {}),
    };
  }

  async function chat(
    message: string,
    surface: Surface,
    onDeltaOrOptions?: ((delta: string) => void) | ChatOptions,
    onToolEvent?: (event: ChatToolEvent) => void,
    conversationKey?: string,
  ): Promise<Reply> {
    const chatOptions: ChatOptions =
      typeof onDeltaOrOptions === "function"
        ? {
            onDelta: onDeltaOrOptions,
            ...(onToolEvent ? { onToolEvent } : {}),
            ...(conversationKey ? { conversationKey } : {}),
          }
        : (onDeltaOrOptions ?? {});
    await syncForRead();
    const cid = conversationId(surface, chatOptions.conversationKey);
    const approvalCid = await prepareApprovalTurn(cid, message);
    const window = await state.recentWindow(cid);
    const captureContext = await state.recentCaptureTickets?.(cid);
    await state.appendMessage(cid, "user", message, surface);

    let stored: StoreResult | undefined;

    const actions: TaskingAction[] = [];
    // Task tools when there's a vault (capture/propose) OR external tasking tools
    // (a backlog agent: GitHub issues without a vault). Plain chat otherwise.
    const taskTools =
      repo || options.taskingTools ? buildTaskTools(surface, (action) => {
        actions.push(action);
        if (action.tool === "capture" && !action.result.startsWith("ERROR:")) stored = JSON.parse(action.result) as StoreResult;
      }, { content: message }) : undefined;
    const briefing = await vaultBriefing();
    const question = chatOptions.contextNote
      ? `${chatOptions.contextNote}\n\nOriginal user message:\n${message}`
      : message;
    reportTokenCost("chat", [briefing.text, ...window.map((m) => m.text), question], briefing);

    // D15: no model delta can cross the chat boundary before the same-turn actions
    // have been classified and the final reply gate has selected one outcome. Natural
    // read-only chunks are replayed after that proof; action turns emit one gated block.
    const pendingDeltas: string[] = [];
    const answerInput: AnswerInput = {
      ...(repo ? { answerSupportContract: "v1" as const } : {}),
      question,
      conversationId: approvalCid,
      vaultBriefing: briefing.text,
      conversation: window.map((m) => ({ role: m.role, text: m.text })),
      ...(captureContext?.length ? { captureContext } : {}),
      ...(chatOptions.onDelta ? { onTextDelta: (delta: string) => pendingDeltas.push(delta) } : {}),
      ...(chatOptions.onToolEvent ? { onToolEvent: chatOptions.onToolEvent } : {}),
      onPeerAction: (tool, inp, res, metadata) => actions.push({
        tool,
        input: inp,
        result: res,
        ...(metadata?.peerAction ? { peerAction: true } : {}),
        ...(metadata?.mutationAttempt ? { mutationAttempt: true } : {}),
        ...(metadata?.verifiedMutationReceipt ? { verifiedMutationReceipt: true } : {}),
        ...(metadata?.verifiedReceiptText ? { verifiedReceiptText: metadata.verifiedReceiptText } : {}),
      }),
      onReadAction: (tool, inp, res) => actions.push({ tool, input: inp, result: res }),
    };
    const memorySession = memoryAnswerSession(question);
    const readToolSet = memorySession.tools;
    let result = await llm.answer(
      answerInput,
      readToolSet,
      taskTools,
      options.driveTools,
      options.peerTools,
    );
    if (!hasStandingActionEvidence(actions) && options.peerTools && hasStandingActionClaim(result.text)) {
      result = await llm.answer(
        { ...answerInput, hostInstruction: GROUNDED_STANDING_ACTION_RETRY, onTextDelta: () => {} },
        readToolSet,
        taskTools,
        options.driveTools,
        options.peerTools,
      );
    }
    const memoryAnswer = (memorySession.required(result.readPaths) || result.supportSelections !== undefined || result.supportProtocolError !== undefined)
      ? await memorySession.finalize(result)
      : undefined;
    // Mutation receipts and approval guards retain priority over memory synthesis.
    // Feed grounded text into the existing gate; it still selects tool-owned receipts.
    if (memoryAnswer) result = { ...result, text: memoryAnswer.text };
    const answerContent = { type: "answer_content" as const, text: result.text };
    const readOnlyStatus = {
      type: "read_only_status" as const,
      text: "Read-only answer — no action was performed.",
    };
    const outcome = captureContext?.length && actions.length === 0
      ? {
          isActionTurn: false,
          kind: "answer" as const,
          text: `${answerContent.text}\n\n${readOnlyStatus.text}`,
          intercepted: true,
        }
      : finalizeReply(result.text, actions, message, approvalCid);
    const text = outcome.text;
    if (chatOptions.onDelta) {
      const naturalUnchanged =
        (outcome.kind === "answer" || outcome.kind === "clarification") &&
        !outcome.intercepted &&
        pendingDeltas.join("") === text;
      if (naturalUnchanged) {
        for (const delta of pendingDeltas) chatOptions.onDelta(delta);
      } else if (text) {
        chatOptions.onDelta(text);
      }
    }
    await persistApprovalTurn(cid, approvalCid);
    const conversationText = captureContext?.length && actions.length === 0
      ? answerContent.text
      : typedAnswerContentForConversation(actions, text) ?? text;
    await state.appendMessage(cid, "assistant", conversationText, surface);

    return {
      text,
      sources: memoryAnswer?.sources ?? [],
      ...(memoryAnswer ? { coverage: memoryAnswer.coverage } : {}),
      ...(stored ? { stored } : {}),
    };
  }

  async function handleTasking(input: TaskingInput): Promise<TaskingReply> {
    await syncForRead();
    const cid = conversationId(input.surface, input.conversationKey);
    const approvalCid = await prepareApprovalTurn(cid, input.text);
    const window = await state.recentWindow(cid);
    const captureContext = await state.recentCaptureTickets?.(cid);
    await state.appendMessage(cid, "user", input.text, input.surface);

    const actions: TaskingAction[] = [];
    let contextNote = input.contextNote;
    if (shouldDigestBeforeTasking(input.text, options.peerTools)) {
      const digestInput = {
        source: `${input.surface}:${input.conversationKey}`,
        text: input.text,
      };
      const rawDigest = await options.peerTools![ZENOD_DIGEST_TOOL]!.run(
        formatZenodDigestRequest({
          text: input.text,
          surface: input.surface,
          conversationKey: input.conversationKey,
          conversation: window.map((m) => ({ role: m.role, text: m.text })),
        }),
      );
      actions.push({ tool: ZENOD_DIGEST_TOOL, input: digestInput, result: rawDigest });
      contextNote = [contextNote, formatDigestedContextNote(rawDigest)].filter(Boolean).join("\n\n");
    }

    const briefing = await vaultBriefing();
    const question = contextNote ? `${contextNote}\n\nOriginal user message:\n${input.text}` : input.text;
    reportTokenCost("tasking", [briefing.text, ...window.map((m) => m.text), question], briefing);
    const answerInput: AnswerInput = {
      ...(repo ? { answerSupportContract: "v1" as const } : {}),
      question,
      conversationId: approvalCid,
      vaultBriefing: briefing.text,
      conversation: window.map((m) => ({ role: m.role, text: m.text })),
      ...(captureContext?.length ? { captureContext } : {}),
      onPeerAction: (tool, inp, res, metadata) => actions.push({
        tool,
        input: inp,
        result: res,
        ...(metadata?.peerAction ? { peerAction: true } : {}),
        ...(metadata?.mutationAttempt ? { mutationAttempt: true } : {}),
        ...(metadata?.verifiedMutationReceipt ? { verifiedMutationReceipt: true } : {}),
        ...(metadata?.verifiedReceiptText ? { verifiedReceiptText: metadata.verifiedReceiptText } : {}),
      }),
      onReadAction: (tool, inp, res) => actions.push({ tool, input: inp, result: res }),
    };
    const memorySession = memoryAnswerSession(question);
    const readToolSet = memorySession.tools;
    const answerTaskTools = repo || options.taskingTools
      ? buildTaskTools(input.surface, (action) => actions.push(action), input.rawEvidence ?? { content: input.text })
      : undefined;
    let result = await llm.answer(
      answerInput,
      readToolSet,
      answerTaskTools,
      options.driveTools,
      options.peerTools,
    );
    if (!hasStandingActionEvidence(actions) && options.peerTools && hasStandingActionClaim(result.text)) {
      result = await llm.answer(
        { ...answerInput, hostInstruction: GROUNDED_STANDING_ACTION_RETRY },
        readToolSet,
        answerTaskTools,
        options.driveTools,
        options.peerTools,
      );
    }
    const memoryAnswer = (memorySession.required(result.readPaths) || result.supportSelections !== undefined || result.supportProtocolError !== undefined)
      ? await memorySession.finalize(result)
      : undefined;
    // Mutation receipts and approval guards retain priority over memory synthesis.
    // Feed grounded text into the existing gate; it still selects tool-owned receipts.
    if (memoryAnswer) result = { ...result, text: memoryAnswer.text };
    const answerContent = { type: "answer_content" as const, text: result.text };
    const readOnlyStatus = {
      type: "read_only_status" as const,
      text: "Read-only answer — no action was performed.",
    };
    const text = captureContext?.length && actions.length === 0
      ? `${answerContent.text}\n\n${readOnlyStatus.text}`
      : finalizeReply(result.text, actions, input.text, approvalCid).text;
    await persistApprovalTurn(cid, approvalCid);
    const conversationText = captureContext?.length && actions.length === 0
      ? answerContent.text
      : typedAnswerContentForConversation(actions, text) ?? text;
    await state.appendMessage(cid, "assistant", conversationText, input.surface);
    return { text, actions, ...(memoryAnswer ? { sources: memoryAnswer.sources, coverage: memoryAnswer.coverage } : {}) };
  }

  return {
    store,
    captureEvidence,
    enrichEvidence,
    inspectInterruptedFiling,
    recoverUnpublishedHead,
    setAsideAbandonedChanges,
    evidenceEnrichInput,
    unfiledEvidence,
    ask,
    answerFromMemories,
    talkOverMemories,
    routeSend,
    deskJob,
    undoDeskJob,
    placementReview,
    correctPlacement,
    undoPlacementCorrection,
    chat,
    handleTasking,
    work,
    digestBacklog,
    describeImage: (imageData: Uint8Array, mimeType: string, prompt?: string) =>
      llm.describeImage(imageData, mimeType, prompt),
    search: async (query: string): Promise<Hit[]> => {
      assertVault(repo);
      await syncForRead();
      return rankedSearch(query);
    },
    searchTimed: async (query: string) => {
      assertVault(repo);
      await syncForRead();
      return timedSearch(query);
    },
    warmMemorySearch: async () => {
      if (!repo) return null;
      const started = performance.now();
      const index = openMemoryIndex();
      if (!index) return null;
      await index.refresh();
      await index.warm();
      await loadMemoryTree(vaultPath);
      return { ms: Math.round(performance.now() - started), rows: index.stats().rows };
    },
    memoryGraph: async (request = {}) => {
      assertVault(repo);
      await syncForRead();
      const index = openMemoryIndex();
      if (!index) return null;
      const view = await index.graph(request);
      if (!view) {
        // Named, so callers that may not import core (the Phylax bundle) can tell it apart.
        const missing = new NoteNotFoundError(String(request.center));
        missing.name = "NoteNotFoundError";
        throw missing;
      }
      return view;
    },
    memoryCloud: async (request: MemoryCloudRequest) => {
      assertVault(repo);
      await syncForRead();
      const index = openMemoryIndex();
      if (!index) return null;
      const cloud = await index.cloud(request);
      if (!cloud) {
        const missing = new NoteNotFoundError(String(request.center));
        missing.name = "NoteNotFoundError";
        throw missing;
      }
      return cloud;
    },
    matchPercentsFor: async (query: string, paths: readonly string[]) => {
      assertVault(repo);
      const index = openMemoryIndex();
      return index ? Object.fromEntries(await index.matchFor(query, paths)) : {};
    },
    memoryNoteLinks: async () => {
      assertVault(repo);
      const index = openMemoryIndex();
      return index ? index.noteLinks() : null;
    },
    rebuildMemoryIndex: async () => {
      assertVault(repo);
      const index = openMemoryIndex();
      return index ? index.rebuild() : null;
    },
    memoryScope: vaultPath,
    searchEntries: async (query: MemoryEntryQuery = {}): Promise<MemoryEntry[]> => {
      assertVault(repo);
      await syncForRead();
      return searchEvidenceEntries(vaultPath, query, sourceResolver);
    },
    getEntry: async (evidenceRef: string): Promise<MemoryEntry> => {
      assertVault(repo);
      await syncForRead();
      return getEvidenceEntry(vaultPath, evidenceRef, sourceResolver);
    },
    get: async (path: string): Promise<Note> => {
      assertVault(repo);
      await syncForRead();
      return getNote(vaultPath, path, sourceResolver);
    },
    sweepTree,
    writePersonaNotes,
    importNotes,
    memoryTree: async () => {
      assertVault(repo);
      await syncForRead();
      return loadMemoryTree(vaultPath);
    },
    memoryTreeOutline: async (options?: { listUnplaced?: boolean }) => {
      assertVault(repo);
      await syncForRead();
      return memoryTreeOutline(vaultPath, { urlFor: (path) => repositoryUrl(path) || null, ...(options?.listUnplaced ? { listUnplaced: true } : {}) });
    },
    quickIndexBase: async (phases?: QuickIndexPhases) => {
      assertVault(repo);
      // EPIC-24 M34 round 3: a vault with no Tree.md has no quick index to keep (the tick would pull it from the
      // remote and list every file only to find that out). Look again once an hour, which is how soon a tree that
      // appears on the remote (another device's sweep) is noticed; reads, searches and filings pull on their own.
      if (!(await stat(join(vaultPath, TREE_PATH)).then(() => true, () => false))) {
        const at = now().getTime();
        if (at - lastTreelessCheckMs < TREELESS_RECHECK_MS) {
          if (phases) { phases.skipped = "no-tree"; phases.pullMs = 0; }
          return null;
        }
        lastTreelessCheckMs = at;
      }
      const pullStarted = performance.now();
      const pulled = await syncForRead();
      if (phases) {
        phases.pullMs = Math.round(performance.now() - pullStarted);
        phases.pull = pulled;
      }
      // The per-file memo is kept beside the memory index (never in the vault), so a restart re-reads only changed files.
      return quickIndexBaseCached(vaultPath, now().getTime(), phases, options.memoryIndex ? { memoPath: join(dirname(options.memoryIndex.path), "quick-index-base.json") } : {});
    },
    lint: async (): Promise<LintReport> => {
      assertVault(repo);
      await syncForRead();
      return lintVault(vaultPath);
    },
  };
}
