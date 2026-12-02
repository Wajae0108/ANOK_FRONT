// 업무지능 서비스(1→10계층) — 게이트웨이 /api/ai/assistant/** (프론트_연결_업무지능서비스_API_2026-11-27.md).
//   · 작업(jobs): 요청 하나 = 작업 하나. 만들고(202) → 진행 이벤트(SSE) → 결과 조회. 요청 하나에 보통 1~20분.
//   · 채팅방(rooms): 대화 기억·압축. 작업을 만들 때 roomId를 주면 그 방 대화에 요청과 답이 남는다.
// 모든 응답은 `{success, data}` 래퍼라 공통 request()가 data만 돌려준다. SSE는 래퍼가 없다.
// mock 모드에는 이 API가 없다(화면이 안내만 한다).
import { parseSseChunk } from "./chatStream";
import { ApiError } from "./errors";
import { openStream, refreshSession, request, tokenStore } from "./http";
import type { Rfc3339, Uuid } from "./types";

const auth = { auth: "bearer" } as const;

// ───────────────────────── 작업 ─────────────────────────
// (anok_프론트_AI결과형식_변경 2026-11-30: 결과는 status·userMessage·nextAction으로 그린다. kind·reason·stoppedAt·verdict는 없어졌다.)
export type JobState = "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "STOPPED" | "CANCELED";
export const isTerminalJobState = (s: string): s is "DONE" | "FAILED" | "STOPPED" | "CANCELED" =>
  s === "DONE" || s === "FAILED" || s === "STOPPED" || s === "CANCELED";

/** Anok 문서에서 고르기: 한 번에 1~3개. */
export const MAX_PICK_DOCUMENTS = 3;
export const DOCUMENT_TITLE_MAX = 200;

export interface CreateJobRequest {
  /** 요청 문장. text + material + 이어 붙인 문서가 1MB(1,048,576바이트)까지. */
  text: string;
  /** 채팅방 밖에서 요청할 때도 열린 프로젝트(없으면 최근 프로젝트)를 보낸다. 없으면 되묻거나 회사 자료를 '확인하지 못함'으로 쓴다. */
  projectId?: Uuid;
  /** 붙인 자료(문서, 로그 등). 요청이 아니라 근거 자료로 읽힌다. */
  material?: string;
  /** 이어서 쓰기: 그 작업의 결과 문서를 자료로 붙인다. */
  fromJob?: string;
  /** fromJob과 함께. 그 작업의 n번째 문서만. */
  fromDoc?: number;
  /** 내 채팅방에서 보내는 요청: 그 방의 대화 기억이 붙고 요청과 답이 방 대화로 남는다. */
  roomId?: string;
  /** 고른 Anok 문서 id(1~3). 권한 확인과 본문 읽기는 AI 서비스가 사용자 권한으로 한다. */
  documentIds?: Uuid[];
  /** documentIds와 같은 순서·같은 수, 화면에 보인 제목(하나 200자 이내). 결과 '참고한 자료'에 그대로 나온다. */
  documentTitles?: string[];
}

export type JobStatus = "DONE" | "REVIEW_NEEDED" | "PARTIAL" | "ELICIT" | "QUESTION" | "HOLD" | "STOP" | "FAILED" | "TIMED_OUT" | "CANCELED";
export type NextActionType =
  | "NONE" | "REVIEW_DOCUMENT" | "ANSWER_CARD" | "ANSWER_QUESTION" | "REPHRASE" | "SELECT_PROJECT" | "ATTACH_MATERIAL"
  | "PICK_DOCUMENT" | "RETRY" | "RESEND" | "SPLIT_REQUEST" | "CONTACT_ADMIN" | "LOGIN" | "CONTINUE_WRITING";
export interface NextAction { type: NextActionType | (string & {}); label?: string; retryable?: boolean }

export interface JobResponse {
  jobId: string; state: JobState; kind: string; title?: string; projectId?: Uuid | null; parentJobId?: string | null; fromDoc?: number | null;
  createdAt: Rfc3339; startedAt?: Rfc3339 | null; finishedAt?: Rfc3339 | null;
  /** 사용자에게 보여도 되는 문장. */
  error?: string | null;
  /** 끝난 작업에만. */
  status?: JobStatus | null; userMessage?: string | null; nextAction?: NextAction | null;
  /** 대기열 순번(1 = 다음 차례). 실행 중이면 없다. */
  position?: number | null;
  /** GET /jobs/{id}에서만: 지금 도는 단계 key와 문서. */
  layer?: string | null; document?: { index: number; total: number; name?: string; state: string } | null;
}

export interface ReviewIssue { kind: string; text: string; count?: number }
export interface DocumentReview {
  /** VERIFIED(확인 끝) · REVIEW_NEEDED(확인 필요, issues) · NOT_WRITTEN(이 문서는 못 만듦, message에 이유) */
  state: "VERIFIED" | "REVIEW_NEEDED" | "NOT_WRITTEN" | (string & {});
  message?: string | null;
  issues?: ReviewIssue[];
}
export interface AnswerDocument {
  index: number; total: number; name: string;
  /** 사람이 읽는 마크다운. 화면에서 손대지 말고 그대로 렌더링한다(.md 받기도 이 글 그대로). 만들지 못한 문서는 null. */
  text: string | null;
  review?: DocumentReview | null;
}
export interface ContextGap {
  /** 할 일 · 사내 문서 · 회의록 · Anok 문서 · 공개 자료 … */
  source: string;
  state: "DENIED" | "NOT_FOUND" | "UNCONFIRMED" | (string & {});
  message: string;
  /** source가 'Anok 문서'일 때 그 문서. */
  documentId?: Uuid;
}

export type MemoryScope = "USER" | "PROJECT" | "COMPANY";
export type MemoryKind = "PREFERENCE" | "TERM" | "CONVENTION" | "POINTER";
export const MEMORY_SCOPE_LABEL: Record<MemoryScope, string> = { USER: "나", PROJECT: "이 프로젝트", COMPANY: "회사" };
export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = { PREFERENCE: "선호", TERM: "용어", CONVENTION: "양식", POINTER: "기준 자료" };
export interface MemoryItem {
  itemId: string; scope: MemoryScope; kind: MemoryKind; text: string;
  /** ACTIVE · PROPOSED(승인 대기) 등 */
  status: string;
  result?: string; enforced?: boolean;
  /** 설정 화면 목록에서: 내가 고치고 지울 수 있다 / 내가 올린 것이다. */
  canManage?: boolean; mine?: boolean;
  projectId?: Uuid | null; createdAt?: Rfc3339; updatedAt?: Rfc3339;
}

export interface ElicitOption { token: string; label: string; freeText: boolean; /** 문서 선택 화면으로 고른다(PICK_DOCUMENT). */ pickDocuments?: boolean }
export interface ElicitQuestion {
  questionRef: string; axis?: string; text: string; reasonText?: string; options: ElicitOption[];
  /** 선택 질문(예: '내 생각·방향', axis VIEW). 비워 두면 화면이 SKIP으로 채워 보낸다. 다른 질문에는 이 칸이 없다. */
  optional?: boolean;
  templateId?: string; slots?: string[]; attempt?: number;
}
/** 선택 질문 직접 쓰기 글자 수 한도(넘으면 400). */
export const OPTIONAL_ANSWER_MAX_CHARS = 500;
export interface ElicitCard { cardRef: string; expiresAt: Rfc3339; questions: ElicitQuestion[] }
export interface ChoiceOption { token: string; label: string; freeText?: boolean; pickDocuments?: boolean }
export interface ChoiceQuestion {
  questionRef: string; templateId?: string; text: string; options: ChoiceOption[]; expiresAt?: Rfc3339; hasMore?: boolean; moreText?: string;
  /** NEW_REQUEST: /answers가 아니라 같은 요청 글로 새 요청을 보낸다(NEEDS_SOURCE·NEEDS_REPHRASE). */
  answerMode?: "ANSWER" | "NEW_REQUEST" | (string & {});
}

/** GET /jobs/{id}/result — 모든 끝(완성·검토 필요·질문·멈춤·실패·시간 초과·취소)이 같은 모양. */
export interface JobResult {
  jobId: string; state: JobState;
  status: JobStatus | (string & {});
  userMessage: string;
  nextAction?: NextAction | null;
  /** 문의·로그용. 화면에는 내지 않는다. */
  reasonCode?: string | null;
  documents?: AnswerDocument[];
  contextGaps?: ContextGap[];
  omittedParts?: string[];
  notices?: string[];
  /** ELICIT */
  card?: ElicitCard; judgement?: string; docType?: string;
  /** QUESTION */
  question?: ChoiceQuestion;
  /** AI 기억 — 있을 때만. */
  memoryNotices?: string[];
  memorySaved?: MemoryItem[];
  memoryProposals?: MemoryItem[];
  memoryUsed?: MemoryItem[];
}

export interface ElicitAnswer { questionRef: string; token: string; text?: string; documentIds?: Uuid[]; documentTitles?: string[] }
export type AnswerRequest =
  | { answers: ElicitAnswer[] }                                      // 보강 질문 카드(ELICIT) — 모든 질문을 한 번에
  | { question: { questionRef: string; optionToken: string } };    // 선택 질문(QUESTION, answerMode ≠ NEW_REQUEST)

export const createJob = (b: CreateJobRequest, idempotencyKey?: string) =>
  request<JobResponse>({ method: "POST", path: "/api/ai/assistant/jobs", body: b, ...auth, idempotent: true, idempotencyKey });
export const getJob = (jobId: string) => request<JobResponse>({ method: "GET", path: `/api/ai/assistant/jobs/${jobId}`, ...auth });
export const getJobResult = async (jobId: string) =>
  normalizeJobResult(await request<JobResult | LegacyJobResult>({ method: "GET", path: `/api/ai/assistant/jobs/${jobId}/result`, ...auth }));

// ── 옛 결과 모양(배포 전환기) ──
// 프론트를 먼저 배포하고 백엔드(ai-integration)를 뒤에 배포하므로, 그 사이에는 옛 모양(kind·reason·stoppedAt·documents[].verdict)이 온다.
// status가 없으면 새 모양으로 바꿔 화면이 한 가지 모양만 다루게 한다. 백엔드 전환이 끝나면 지워도 된다.
interface LegacyDocument { index: number; total: number; name: string; text: string | null; verdict?: string | null; repairState?: string | null; stoppedAt?: string | null }
export interface LegacyJobResult {
  jobId: string; state: JobState; kind?: string; status?: undefined; reason?: string; stoppedAt?: string; requestStatus?: string;
  documents?: LegacyDocument[]; notices?: string[]; omittedParts?: string[];
  card?: ElicitCard; judgement?: string; docType?: string; question?: ChoiceQuestion;
}
const LEGACY_PASSED = new Set(["ELIGIBLE_CANDIDATE"]);
const hasHangul = (s?: string | null) => !!s && /[가-힣]/.test(s);

export function normalizeJobResult(r: JobResult | LegacyJobResult): JobResult {
  if (r.status) return r as JobResult;
  const old = r as LegacyJobResult;
  const kind = old.kind ?? "";
  const common = { jobId: old.jobId, state: old.state, notices: old.notices ?? [], omittedParts: old.omittedParts ?? [] };
  if (kind === "ANSWER") {
    const documents: AnswerDocument[] = (old.documents ?? []).map(d => ({
      index: d.index, total: d.total, name: d.name, text: d.text,
      review: d.text === null ? { state: "NOT_WRITTEN", message: "이 문서는 만들지 못했습니다." }
        : LEGACY_PASSED.has(d.verdict ?? "") || d.repairState === "REPAIRED_ELIGIBLE" ? { state: "VERIFIED" }
        : { state: "REVIEW_NEEDED", message: "자료와 맞는지 확인을 마치지 못했습니다. 내용을 확인한 뒤 사용해 주세요.", issues: [] },
    }));
    const written = documents.filter(d => d.text !== null).length;
    const review = documents.some(d => d.review?.state === "REVIEW_NEEDED");
    const status: JobStatus = written === 0 ? "STOP" : written < documents.length ? "PARTIAL" : review ? "REVIEW_NEEDED" : "DONE";
    const userMessage = status === "STOP" ? "문서를 만들지 못했습니다." : status === "PARTIAL" ? "요청한 문서 중 일부만 만들었습니다."
      : review ? "문서를 만들었습니다. 다만 확인을 마치지 못한 곳이 있으니 확인한 뒤 사용해 주세요." : "문서를 만들었습니다.";
    const nextAction: NextAction = status === "STOP" || status === "PARTIAL" ? { type: "RESEND", label: "다시 보내기" }
      : review ? { type: "REVIEW_DOCUMENT", label: "검토할 곳 보기" } : { type: "NONE" };
    return { ...common, status, userMessage, nextAction, documents };
  }
  if (kind === "ELICIT") return { ...common, status: "ELICIT", userMessage: "몇 가지만 확인할게요.", nextAction: { type: "ANSWER_CARD" }, card: old.card, judgement: old.judgement, docType: old.docType };
  if (kind === "QUESTION") {
    const question = old.question && { ...old.question, answerMode: old.question.answerMode ?? ((old.question.options?.length ?? 0) === 0 ? "NEW_REQUEST" : "ANSWER") };
    return { ...common, status: "QUESTION", userMessage: "어느 것인지 골라 주세요.", nextAction: { type: "ANSWER_QUESTION" }, question };
  }
  if (kind === "HOLD" || kind === "STOP") {
    // 옛 reason은 내부 코드일 수 있다 — 사람이 읽는 문장(한글)일 때만 보여 준다.
    const userMessage = hasHangul(old.reason) ? old.reason! : "요청을 더 진행하지 않았습니다. 요청을 조금 더 구체적으로 적어 다시 보내 주세요.";
    return { ...common, status: kind, userMessage, nextAction: { type: "REPHRASE", label: "요청 다시 쓰기" } };
  }
  return { ...common, status: "HOLD", userMessage: "결과를 보여 줄 수 없습니다. 다시 보내 주세요.", nextAction: { type: "RESEND", label: "다시 보내기" } };
}
/** 카드 답은 받을 때 바로 검사한다. 거절이면 새 작업 없이 400 + message(ANSWER_TEXT_REQUIRED 등). */
export const answerJob = (jobId: string, b: AnswerRequest, idempotencyKey?: string) =>
  request<JobResponse>({ method: "POST", path: `/api/ai/assistant/jobs/${jobId}/answers`, body: b, ...auth, idempotent: true, idempotencyKey });
/** 다시 시도: 실패·시간 초과·중지된 작업(또는 nextAction RETRY)을 끝난 단계 뒤부터 이어서 돈다. 본문 없음.
 *  202 새 작업(kind RETRY, parentJobId = 원래 작업). 다시 시도할 수 없으면 409 NOTHING_TO_RETRY. */
export const retryJob = (jobId: string, idempotencyKey?: string) =>
  request<JobResponse>({ method: "POST", path: `/api/ai/assistant/jobs/${jobId}/retry`, ...auth, idempotent: true, idempotencyKey });
// 본문 없이(Content-Type 없이) 보낸다. 대기 중이면 CANCELED, 실행 중이면 STOPPED.
export const cancelJob = (jobId: string) =>
  request<{ jobId: string; state: JobState }>({ method: "POST", path: `/api/ai/assistant/jobs/${jobId}/cancel`, ...auth });
export const listJobs = (limit = 20) => request<JobResponse[]>({ method: "GET", path: "/api/ai/assistant/jobs", query: { limit }, ...auth });

// ───────────────────────── AI 기억 ─────────────────────────
// 사용자·프로젝트·회사마다 선호·용어·양식을 기억한다(사실·수치는 기억하지 않는다). anok_AI_메모리_설계.md
export interface MemorySettings { enabled: boolean; inferEnabled: boolean; companyEnabled: boolean }
export interface MemoryOverview {
  settings: MemorySettings;
  items: { user: MemoryItem[]; project: MemoryItem[]; company: MemoryItem[] };
  /** 내가 정할 승인 대기(프로젝트 관리자·회사 관리자에게만). */
  pending: MemoryItem[];
  canManage: { project: boolean; company: boolean };
  kinds?: unknown; scopes?: unknown;
  limits?: { itemMaxChars?: number; [k: string]: unknown };
}
export const MEMORY_ITEM_MAX_CHARS = 300;
export const getMemory = (q: { projectId?: Uuid } = {}) =>
  request<MemoryOverview>({ method: "GET", path: "/api/ai/assistant/memory", query: q, ...auth });
/** 프로젝트·회사 기억은 권한이 없으면 status PROPOSED + message로 온다. */
export const addMemory = (b: { scope: MemoryScope; kind: MemoryKind; text: string; projectId?: Uuid; enforced?: boolean }) =>
  request<MemoryItem & { message?: string }>({ method: "POST", path: "/api/ai/assistant/memory", body: b, ...auth });
export const updateMemory = (itemId: string, b: { text?: string; kind?: MemoryKind; enforced?: boolean }) =>
  request<MemoryItem>({ method: "PUT", path: `/api/ai/assistant/memory/${itemId}`, body: b, ...auth });
export const deleteMemory = (itemId: string) =>
  request<void>({ method: "DELETE", path: `/api/ai/assistant/memory/${itemId}`, ...auth });
export const acceptMemory = (itemId: string) =>
  request<MemoryItem>({ method: "POST", path: `/api/ai/assistant/memory/${itemId}/accept`, ...auth });
export const rejectMemory = (itemId: string) =>
  request<MemoryItem>({ method: "POST", path: `/api/ai/assistant/memory/${itemId}/reject`, ...auth });
/** companyEnabled는 회사 관리자만. */
export const updateMemorySettings = (b: Partial<MemorySettings>) =>
  request<MemorySettings>({ method: "POST", path: "/api/ai/assistant/memory/settings", body: b, ...auth });

// ───────────────────────── 채팅방 ─────────────────────────
export interface RoomSummary { roomId: string; projectId: Uuid; title: string; createdAt: Rfc3339; updatedAt: Rfc3339; messages: number; /** 그 방에서 기다리거나 도는 작업이 있다. */ busy: boolean }
export type RoomMessageRole = "USER" | "ASSISTANT" | "NOTICE";
export interface RoomMessage {
  seq: number; role: RoomMessageRole; text: string; jobId?: string | null;
  /** ASSISTANT 메시지: status(JobResult.status)와 review. 여러 문서면 documents. (verdict·repair_state는 없어졌다) */
  meta?: { status?: string; kind?: string; review?: DocumentReview | null; documents?: unknown; [k: string]: unknown } | null;
  at: Rfc3339;
}
export interface RoomMemory { bytes: number; limit: number; summaries: number; summarizedUpTo?: number; verbatimFrom?: number; dropped?: number; summaryText?: string | null; foldable?: number; keepRecent?: number }
// 목록·생성 응답의 messages는 개수(number)이고, 상세에서는 메시지 배열이다.
export interface RoomDetail extends Omit<RoomSummary, "messages"> { messages: RoomMessage[]; memory?: RoomMemory; runningJob?: { jobId: string } | null }

export const createRoom = (b: { projectId: Uuid; title: string }) => request<RoomSummary>({ method: "POST", path: "/api/ai/assistant/rooms", body: b, ...auth });
export const listRooms = (q: { projectId?: Uuid } = {}) => request<RoomSummary[]>({ method: "GET", path: "/api/ai/assistant/rooms", query: q, ...auth });
export const getRoom = (roomId: string) => request<RoomDetail>({ method: "GET", path: `/api/ai/assistant/rooms/${roomId}`, ...auth });

export interface CompactResponse { version: number; upto: number; folded: number; bytes: number; memory: RoomMemory }
/** 지난 대화를 지금 요약에 접는다(최근 keepRecent개는 원문으로 남김, 몇십 초~몇 분). 본문 없이 보낸다.
 *  진행 중 작업이 있으면 409 ROOM_BUSY, 접을 것이 없으면 409 NOTHING_TO_COMPACT. */
export const compactRoom = (roomId: string) =>
  request<CompactResponse>({ method: "POST", path: `/api/ai/assistant/rooms/${roomId}/compact`, ...auth });

export interface PurgeResponse { projectId: Uuid; rooms: number; messages: number; summaries: number; jobs: number; resultFiles: number; /** 지운 프로젝트 기억 수 */ memories?: number }
/** 프로젝트 끝내기: 그 프로젝트 채팅방 전부(모든 구성원의 것)·대화·요약·작업·결과 파일을 지운다. 되돌릴 수 없다.
 *  MANAGER만(아니면 403 NOT_PROJECT_MANAGER), confirm은 프로젝트 이름 그대로(다르면 400 CONFIRM_NAME_MISMATCH). */
export const purgeProject = (projectId: Uuid, confirm: string) =>
  request<PurgeResponse>({ method: "POST", path: `/api/ai/assistant/projects/${projectId}/purge`, body: { confirm }, ...auth });

/** text + material + 이어 붙인 문서의 한도(1MB). */
export const JOB_REQUEST_MAX_BYTES = 1_048_576;
export const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
/** 기억 크기 표시: 1024 미만은 B, 그 이상은 KB(소수 한 자리). */
export const fmtBytes = (n: number) => (n < 1024 ? `${n}B` : `${(n / 1024).toFixed(1)}KB`);

// ───────────────────────── 토큰 ─────────────────────────
// 작업은 만들 때 보낸 액세스 토큰으로 끝까지 돌며 회사 자료를 읽는다(유효 8시간). 만료가 가까운 토큰으로 만들면 중간에 자료 읽기가 실패할 수 있어
// 작업을 만들기 직전에 토큰이 얼마나 남았는지 보고, 모자라면 갱신한다.
export const JOB_TOKEN_MIN_SECONDS = 2 * 60 * 60;

/** JWT의 exp까지 남은 초. 토큰이 없거나 읽을 수 없으면 null. */
export function accessTokenSecondsLeft(token: string | null = tokenStore.get(), nowMs: number = Date.now()): number | null {
  const part = token?.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const exp = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="))).exp;
    return typeof exp === "number" ? Math.floor(exp - nowMs / 1000) : null;
  } catch { return null; }
}

/** 남은 시간이 minSeconds보다 적으면 토큰을 갱신한다. 갱신이 일시적으로 실패해도 지금 토큰으로 계속 진행한다(만료면 요청이 401로 처리된다). */
export async function refreshTokenBeforeJob(minSeconds: number = JOB_TOKEN_MIN_SECONDS): Promise<void> {
  const left = accessTokenSecondsLeft();
  if (left === null || left >= minSeconds) return;
  try { await refreshSession(); } catch { /* 네트워크 오류 — 지금 토큰으로 진행 */ }
}

// ───────────────────────── 진행 이벤트(SSE) ─────────────────────────
/** 진행 단계. 화면에는 label·message만 쓴다(요청 이해 → 작성 방법 고르기 → 계획 → 필요한 정보 → 회사 자료 찾기 → 웹 조사 → 자료 고르기 → 문서 쓰기 → 검토).
 *  문서가 여러 개면 문서마다 "회사 자료 찾기"부터 다시 돈다. 내부 기록(log 이벤트)은 더 이상 오지 않는다. */
export interface StageEvent {
  key: string; label: string; index?: number; total?: number;
  state: "START" | "DONE" | "SKIPPED" | (string & {});
  message?: string;
  /** 문서가 여러 개일 때만. */
  document?: { index: number; total: number };
}
export interface DocumentEvent { index: number; total: number; name?: string; state: "START" | "DONE" | "FAILED" | (string & {}) }
/** 옛 stage 이벤트({layer, state: START|PASS|FAIL})를 새 모양으로. 배포 전환기용. */
const LEGACY_LAYER_LABELS: Record<string, string> = {
  "01": "요청 이해", "02": "작성 방법 고르기", "03": "계획", "04": "필요한 정보", "05": "회사 자료 찾기", bridge: "회사 자료 찾기",
  "06": "웹 조사", "07": "자료 고르기", "08": "자료 고르기", "09": "문서 쓰기", "10": "검토",
};
export function normalizeStage(e: StageEvent | { layer?: string; state?: string; [k: string]: unknown }): StageEvent {
  if ("label" in e && typeof e.label === "string") return e as StageEvent;
  const layer = String((e as { layer?: string }).layer ?? "");
  const state = (e as { state?: string }).state === "START" ? "START" : "DONE";
  return { key: layer === "09" ? "write" : layer, label: LEGACY_LAYER_LABELS[layer] ?? "처리 중입니다", state };
}

/** "문서 쓰기" 단계(보통 3~15분)인지. key를 모르니 label로 본다. */
export const isWritingStage = (s: Pick<StageEvent, "key" | "label"> | undefined) => !!s && (s.label === "문서 쓰기" || s.key === "write" || s.key === "writing");

export interface JobEnd {
  state: "DONE" | "FAILED" | "STOPPED" | "CANCELED";
  status?: JobStatus | (string & {}) | null; userMessage?: string | null; nextAction?: NextAction | null;
  /** 주기 조회(GET /jobs/{id})로 끝을 안 경우의 사용자용 문장. */
  error?: string | null;
}
export interface JobEventHandlers {
  onQueue?: (e: { position: number; text: string }) => void;
  onStage?: (e: StageEvent) => void;
  onDocument?: (e: DocumentEvent) => void;
  /** 끝났다. 이 뒤 연결이 닫히고 다시 접속하지 않는다. */
  onEnd: (e: JobEnd) => void;
  /** 다시 접속해도 소용없는 오류(404 등)이거나 계속 끊긴다. 호출 측이 주기 조회(pollJob)로 바꿀 수 있다. */
  onFatal?: (e: ApiError) => void;
}

const RETRY_MIN_MS = 3000;
const RETRY_MAX_MS = 30000;
// SSE는 분당 20회·동시 2개로 제한된다. 연속으로 이만큼 실패하면 포기하고 주기 조회로 넘긴다.
const MAX_CONSECUTIVE_FAILURES = 6;

/**
 * GET /api/ai/assistant/jobs/{jobId}/events — fetch + ReadableStream(EventSource는 Authorization 헤더를 못 붙인다).
 * 끊기면 마지막으로 받은 id 뒤부터(`?after=`) 다시 접속한다. 15초마다 오는 `: ping`은 파서가 무시한다.
 */
export function watchJob(jobId: string, h: JobEventHandlers, opts: { after?: number } = {}): { stop: () => void } {
  const controller = new AbortController();
  const { signal } = controller;
  const sleep = (ms: number) => new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

  (async () => {
    let lastId = opts.after ?? 0;
    let failures = 0;
    let ended = false;
    while (!signal.aborted && !ended) {
      try {
        const res = await openStream(`/api/ai/assistant/jobs/${jobId}/events${lastId > 0 ? `?after=${lastId}` : ""}`, signal);
        if (!res.ok) {
          let body: { errorCode?: string; message?: string; requestId?: string } | null = null;
          try { body = await res.json(); } catch { /* 게이트웨이·프록시 응답 */ }
          const err = new ApiError(res.status, body?.errorCode ?? "UNKNOWN_ERROR", body?.message ?? "진행 상황을 받을 수 없습니다.", body?.requestId);
          if (res.status === 429 || res.status >= 500) throw err; // 잠시 뒤 다시
          h.onFatal?.(err);
          return;
        }
        if (!res.body) throw new Error("empty stream body");
        failures = 0;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (!ended) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
          let idx: number;
          while (!ended && (idx = buf.indexOf("\n\n")) !== -1) {
            const ev = parseSseChunk(buf.slice(0, idx));
            buf = buf.slice(idx + 2);
            if (!ev) continue;
            const evId = ev.id !== undefined ? Number(ev.id) : NaN;
            if (Number.isFinite(evId)) {
              if (evId <= lastId && ev.event !== "end") continue; // 재접속 직후 이미 받은 번호
              lastId = Math.max(lastId, evId);
            }
            let data: any;
            try { data = JSON.parse(ev.data); } catch { continue; }
            if (ev.event === "queue") h.onQueue?.(data);
            else if (ev.event === "stage") h.onStage?.(normalizeStage(data));
            else if (ev.event === "document") h.onDocument?.(data);
            else if (ev.event === "end") {
              ended = true;
              h.onEnd({ state: data.state, status: data.status ?? null, userMessage: data.userMessage ?? null, nextAction: data.nextAction ?? null, error: data.error ?? null });
            }
          }
        }
        if (!ended) await reader.cancel().catch(() => {});
      } catch (e) {
        if (signal.aborted) return;
        if (++failures >= MAX_CONSECUTIVE_FAILURES) { h.onFatal?.(e instanceof ApiError ? e : new ApiError(0, "NETWORK_ERROR", "네트워크 오류")); return; }
        await sleep(Math.min(RETRY_MIN_MS * 2 ** (failures - 1), RETRY_MAX_MS));
        continue;
      }
      if (!signal.aborted && !ended) await sleep(RETRY_MIN_MS); // end 없이 연결이 끊김 — 마지막 id 뒤부터 다시 접속
    }
  })();

  return { stop: () => controller.abort() };
}

/** 이벤트를 못 쓸 때의 대안: GET /jobs/{id}를 주기로 불러 끝날 때까지 상태를 알린다. */
export function pollJob(jobId: string, h: { onTick?: (j: JobResponse) => void; onEnd: (j: JobResponse) => void; onFatal?: (e: ApiError) => void }, intervalMs = 3000): { stop: () => void } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
      const j = await getJob(jobId);
      if (stopped) return;
      h.onTick?.(j);
      if (isTerminalJobState(j.state)) { stopped = true; h.onEnd(j); return; }
    } catch (e) {
      if (stopped) return;
      // 404·403 같은 확정 오류는 다시 해도 같다. 네트워크·5xx는 계속 시도한다.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429) { stopped = true; h.onFatal?.(e); return; }
    }
    timer = setTimeout(tick, intervalMs);
  };
  void tick();
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}
