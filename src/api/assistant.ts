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
export type JobState = "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "STOPPED" | "CANCELED";
export const isTerminalJobState = (s: string): s is "DONE" | "FAILED" | "STOPPED" | "CANCELED" =>
  s === "DONE" || s === "FAILED" || s === "STOPPED" || s === "CANCELED";

export interface CreateJobRequest {
  /** 요청 문장. text + material + 이어 붙인 문서가 1MB(1,048,576바이트)까지. */
  text: string;
  /** 없으면 프로젝트 자료(할 일 등)는 '확인하지 못함'으로 처리된다. */
  projectId?: Uuid;
  /** 붙인 자료(문서, 로그 등). 요청이 아니라 근거 자료로 읽힌다. */
  material?: string;
  /** 이어서 쓰기: 그 작업의 결과 문서를 자료로 붙인다. */
  fromJob?: string;
  /** fromJob과 함께. 그 작업의 n번째 문서만. */
  fromDoc?: number;
  /** 내 채팅방에서 보내는 요청: 그 방의 대화 기억이 붙고 요청과 답이 방 대화로 남는다. */
  roomId?: string;
}
export interface JobResponse {
  jobId: string; state: JobState; kind: string; title?: string; projectId?: Uuid | null; parentJobId?: string | null; fromDoc?: number | null;
  createdAt: Rfc3339; startedAt?: Rfc3339 | null; finishedAt?: Rfc3339 | null; error?: string | null;
  /** 대기열 순번(1 = 다음 차례). 실행 중이면 없다. */
  position?: number | null;
  /** GET /jobs/{id}에서만: 지금 도는 계층과 문서. */
  layer?: string | null; document?: { index: number; total: number; name?: string; state: string } | null;
}

export interface AnswerDocument {
  index: number; total: number; name: string;
  /** 마크다운. 만들지 못한 문서는 null(stoppedAt에 멈춘 곳). */
  text: string | null;
  /** 10계층 판정. ELIGIBLE_CANDIDATE = 검증 통과, 그 밖의 값 = 통과 못 함(답은 있음). */
  verdict: string | null;
  /** REPAIRED_ELIGIBLE = 10계층이 고쳐 쓴 글로 통과(이때 text가 고친 글). */
  repairState: string | null;
  stoppedAt: string | null;
}
export interface ElicitOption { token: string; label: string; freeText: boolean }
export interface ElicitQuestion { questionRef: string; axis?: string; text: string; reasonText?: string; options: ElicitOption[] }
export interface ChoiceOption { token: string; label: string }

interface ResultBase { jobId: string; state: JobState; /** 6~10계층 일부가 시험용 대역(FIXTURE)으로 돈 결과. */ fixture?: boolean }
export type JobResult = ResultBase & (
  | { kind: "ANSWER"; requestStatus?: string; notices?: string[]; omittedParts?: string[]; documents: AnswerDocument[] }
  | { kind: "ELICIT"; judgement?: string; docType?: string; card: { cardRef: string; expiresAt: Rfc3339; questions: ElicitQuestion[] } }
  | { kind: "QUESTION"; question: { questionRef: string; templateId?: string; text: string; options: ChoiceOption[]; expiresAt?: Rfc3339; hasMore?: boolean; moreText?: string } }
  | { kind: "HOLD" | "STOP"; reason?: string; stoppedAt?: string }
  | { kind: string; [k: string]: unknown }  // 아직 모르는 종류 — 화면은 안내 문구로 처리한다
);

export type AnswerRequest =
  | { answers: { questionRef: string; token: string; text?: string }[] }   // 보강 질문 카드(ELICIT)
  | { question: { questionRef: string; optionToken: string } };            // 선택 질문(QUESTION)

export const createJob = (b: CreateJobRequest, idempotencyKey?: string) =>
  request<JobResponse>({ method: "POST", path: "/api/ai/assistant/jobs", body: b, ...auth, idempotent: true, idempotencyKey });
export const getJob = (jobId: string) => request<JobResponse>({ method: "GET", path: `/api/ai/assistant/jobs/${jobId}`, ...auth });
export const getJobResult = (jobId: string) => request<JobResult>({ method: "GET", path: `/api/ai/assistant/jobs/${jobId}/result`, ...auth });
export const answerJob = (jobId: string, b: AnswerRequest, idempotencyKey?: string) =>
  request<JobResponse>({ method: "POST", path: `/api/ai/assistant/jobs/${jobId}/answers`, body: b, ...auth, idempotent: true, idempotencyKey });
// 본문 없이(Content-Type 없이) 보낸다. 대기 중이면 CANCELED, 실행 중이면 STOPPED.
export const cancelJob = (jobId: string) =>
  request<{ jobId: string; state: JobState }>({ method: "POST", path: `/api/ai/assistant/jobs/${jobId}/cancel`, ...auth });
export const listJobs = (limit = 20) => request<JobResponse[]>({ method: "GET", path: "/api/ai/assistant/jobs", query: { limit }, ...auth });

// ───────────────────────── 채팅방 ─────────────────────────
export interface RoomSummary { roomId: string; projectId: Uuid; title: string; createdAt: Rfc3339; updatedAt: Rfc3339; messages: number; /** 그 방에서 기다리거나 도는 작업이 있다. */ busy: boolean }
export type RoomMessageRole = "USER" | "ASSISTANT" | "NOTICE";
export interface RoomMessage {
  seq: number; role: RoomMessageRole; text: string; jobId?: string | null;
  /** kind: ANSWER · ELICIT(보강 질문·선택 질문) · NO_ANSWER. 여러 문서면 documents. */
  meta?: { kind?: string; verdict?: string; documents?: unknown; [k: string]: unknown } | null;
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

export interface PurgeResponse { projectId: Uuid; rooms: number; messages: number; summaries: number; jobs: number; resultFiles: number }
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
/** 계층 이름(화면 표시용). 01~05는 한 단계 안에서 돌아 01 다음에 바로 bridge가 올 수 있다. */
export const LAYER_LABELS: Record<string, string> = {
  "01": "요청 이해", "02": "스킬 선택", "03": "실행 계획", "04": "필요한 정보 결정", "05": "내부 자료 조회", bridge: "연결",
  "06": "공개 웹 조사", "07": "근거 통합·판정", "08": "생성 입력 묶음", "09": "답 생성", "10": "답 검증",
};
export const layerLabel = (layer: string) => LAYER_LABELS[layer] ?? layer;

export interface JobEnd { state: "DONE" | "FAILED" | "STOPPED" | "CANCELED"; error: string | null }
export interface JobEventHandlers {
  onQueue?: (e: { position: number; text: string }) => void;
  onStage?: (e: { layer: string; state: "START" | "PASS" | "FAIL" | (string & {}); check?: string }) => void;
  onDocument?: (e: { index: number; total: number; name?: string; state: "START" | "DONE" | (string & {}); detail?: string }) => void;
  onLog?: (e: { t: number; kind: "pass" | "fail" | "info" | (string & {}); layer: string | null; text: string }) => void;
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
            else if (ev.event === "stage") h.onStage?.(data);
            else if (ev.event === "document") h.onDocument?.(data);
            else if (ev.event === "log") h.onLog?.(data);
            else if (ev.event === "end") { ended = true; h.onEnd({ state: data.state, error: data.error ?? null }); }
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
