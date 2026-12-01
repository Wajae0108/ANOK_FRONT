// 업무지능 서비스(Ask ANOK) 클라이언트: 요청 형태, 작업 이벤트(SSE) 읽기, 토큰 갱신 판단.
// http 계층은 통째로 대체한다 — 여기서 확인하는 것은 assistant.ts가 무엇을 부르고 이벤트를 어떻게 해석하는지다.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/api/http", () => ({
  request: vi.fn(),
  openStream: vi.fn(),
  refreshSession: vi.fn(),
  tokenStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import * as asst from "../src/api/assistant";
import { ApiError } from "../src/api/errors";
import { openStream, refreshSession, request, tokenStore } from "../src/api/http";
import { actionLabel, resultFromEnd, reviewBadge, stageDetail, stageText } from "../src/ai/ResultCards";
import type { LiveProgress } from "../src/ai/ResultCards";

const sse = (...events: { id?: number; event: string; data: unknown }[]) =>
  events.map(e => `${e.id !== undefined ? `id: ${e.id}\n` : ""}event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
const streamResponse = (text: string) => new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });
const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;

beforeEach(() => { vi.mocked(request).mockReset(); vi.mocked(openStream).mockReset(); vi.mocked(refreshSession).mockReset(); vi.mocked(tokenStore.get).mockReturnValue(null); });
afterEach(() => { vi.useRealTimers(); });

describe("요청 형태", () => {
  it("작업 만들기: POST /jobs, 본문 그대로, 멱등 키 사용", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "job_1", state: "QUEUED" });
    await asst.createJob({ text: "기획서 써줘", projectId: "p1", roomId: "room_1", fromJob: "job_0", fromDoc: 2 }, "key-1");
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST", path: "/api/ai/assistant/jobs", auth: "bearer", idempotent: true, idempotencyKey: "key-1",
      body: { text: "기획서 써줘", projectId: "p1", roomId: "room_1", fromJob: "job_0", fromDoc: 2 },
    }));
  });

  it("자료(material)를 본문에 그대로 담는다", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "job_2", state: "QUEUED" });
    await asst.createJob({ text: "요약해줘", projectId: "p1", material: "로그 내용" });
    expect(vi.mocked(request).mock.calls[0][0]).toMatchObject({ body: { text: "요약해줘", projectId: "p1", material: "로그 내용" } });
  });

  it("고른 Anok 문서: documentIds·documentTitles를 같은 순서로", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "job_3", state: "QUEUED" });
    await asst.createJob({ text: "제안서 써줘", projectId: "p1", documentIds: ["d1", "d2"], documentTitles: ["2026 사업계획", "회의록"] });
    expect(vi.mocked(request).mock.calls[0][0]).toMatchObject({ body: { documentIds: ["d1", "d2"], documentTitles: ["2026 사업계획", "회의록"] } });
  });

  it("다시 시도: POST /jobs/{id}/retry, 본문 없이, 멱등 키 사용", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "job_9", state: "QUEUED", kind: "RETRY", parentJobId: "job_1" });
    const r = await asst.retryJob("job_1", "key-r");
    const opts = vi.mocked(request).mock.calls[0][0];
    expect(opts).toMatchObject({ method: "POST", path: "/api/ai/assistant/jobs/job_1/retry", auth: "bearer", idempotencyKey: "key-r" });
    expect(opts.body).toBeUndefined();
    expect(r.parentJobId).toBe("job_1");
  });

  it("AI 기억: 목록·추가·고치기·지우기·승인·거절·설정", async () => {
    vi.mocked(request).mockResolvedValue({});
    await asst.getMemory({ projectId: "p1" });
    await asst.addMemory({ scope: "USER", kind: "PREFERENCE", text: "답은 개조식으로" });
    await asst.updateMemory("m1", { text: "표로" });
    await asst.deleteMemory("m1");
    await asst.acceptMemory("m2");
    await asst.rejectMemory("m3");
    await asst.updateMemorySettings({ inferEnabled: false });
    const calls = vi.mocked(request).mock.calls.map(c => c[0]);
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual([
      "GET /api/ai/assistant/memory", "POST /api/ai/assistant/memory", "PUT /api/ai/assistant/memory/m1", "DELETE /api/ai/assistant/memory/m1",
      "POST /api/ai/assistant/memory/m2/accept", "POST /api/ai/assistant/memory/m3/reject", "POST /api/ai/assistant/memory/settings",
    ]);
    expect(calls[0].query).toEqual({ projectId: "p1" });
    expect(calls[1].body).toEqual({ scope: "USER", kind: "PREFERENCE", text: "답은 개조식으로" });
    expect(calls[6].body).toEqual({ inferEnabled: false });
  });

  it("직접 압축: POST /rooms/{id}/compact, 본문 없이", async () => {
    vi.mocked(request).mockResolvedValue({ version: 2, upto: 12, folded: 8, bytes: 1840, memory: { bytes: 1840, limit: 16384, summaries: 2 } });
    const r = await asst.compactRoom("room_1");
    const opts = vi.mocked(request).mock.calls[0][0];
    expect(opts).toMatchObject({ method: "POST", path: "/api/ai/assistant/rooms/room_1/compact", auth: "bearer" });
    expect(opts.body).toBeUndefined();
    expect(r.folded).toBe(8);
  });

  it("프로젝트 끝내기: POST /projects/{id}/purge, 확인 이름을 confirm으로", async () => {
    vi.mocked(request).mockResolvedValue({ projectId: "p1", rooms: 3, messages: 41, summaries: 2, jobs: 9, resultFiles: 9 });
    await asst.purgeProject("p1", "로컬 테스트 프로젝트");
    expect(vi.mocked(request).mock.calls[0][0]).toMatchObject({
      method: "POST", path: "/api/ai/assistant/projects/p1/purge", auth: "bearer", body: { confirm: "로컬 테스트 프로젝트" },
    });
  });

  it("요청 크기는 UTF-8 바이트로 센다(한글 1자 = 3바이트)", () => {
    expect(asst.utf8Bytes("abc")).toBe(3);
    expect(asst.utf8Bytes("가나")).toBe(6);
    expect(asst.fmtBytes(512)).toBe("512B");
    expect(asst.fmtBytes(3277)).toBe("3.2KB");
  });

  it("중지는 본문 없이 보낸다(게이트웨이가 Content-Type 없는 요청을 기대한다)", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "job_1", state: "STOPPED" });
    await asst.cancelJob("job_1");
    const opts = vi.mocked(request).mock.calls[0][0];
    expect(opts).toMatchObject({ method: "POST", path: "/api/ai/assistant/jobs/job_1/cancel" });
    expect(opts.body).toBeUndefined();
  });

  it("질문 카드 답: POST /jobs/{id}/answers", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "job_2", state: "QUEUED" });
    const body = { answers: [{ questionRef: "q1", token: "t9", text: "경영진 보고용" }, { questionRef: "q2", token: "PICK_DOCUMENT", documentIds: ["d1"], documentTitles: ["사업계획"] }] };
    await asst.answerJob("job_1", body, "key-2");
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: "POST", path: "/api/ai/assistant/jobs/job_1/answers", body, idempotencyKey: "key-2" }));
  });

  it("채팅방: 만들기·프로젝트별 목록·상세", async () => {
    vi.mocked(request).mockResolvedValue([]);
    await asst.createRoom({ projectId: "p1", title: "회의 정리" });
    await asst.listRooms({ projectId: "p1" });
    await asst.getRoom("room_1");
    const calls = vi.mocked(request).mock.calls.map(c => c[0]);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/ai/assistant/rooms", body: { projectId: "p1", title: "회의 정리" } });
    expect(calls[1]).toMatchObject({ method: "GET", path: "/api/ai/assistant/rooms", query: { projectId: "p1" } });
    expect(calls[2]).toMatchObject({ method: "GET", path: "/api/ai/assistant/rooms/room_1" });
  });
});

describe("액세스 토큰 남은 시간", () => {
  const now = 1_800_000_000_000;
  it("JWT exp까지 남은 초를 돌려준다", () => {
    expect(asst.accessTokenSecondsLeft(jwt(now / 1000 + 3600), now)).toBe(3600);
    expect(asst.accessTokenSecondsLeft(jwt(now / 1000 - 10), now)).toBe(-10);
  });
  it("토큰이 없거나 읽을 수 없으면 null(mock 토큰 포함)", () => {
    expect(asst.accessTokenSecondsLeft(null, now)).toBeNull();
    expect(asst.accessTokenSecondsLeft("mock-access-token", now)).toBeNull();
    expect(asst.accessTokenSecondsLeft("a.!!!.c", now)).toBeNull();
    expect(asst.accessTokenSecondsLeft(`a.${Buffer.from("{}").toString("base64url")}.c`, now)).toBeNull();
  });
});

describe("작업을 만들기 전 토큰 갱신", () => {
  const nowSec = () => Math.floor(Date.now() / 1000);
  it("남은 시간이 기준(2시간)보다 적으면 갱신한다", async () => {
    vi.mocked(tokenStore.get).mockReturnValue(jwt(nowSec() + 30 * 60));
    vi.mocked(refreshSession).mockResolvedValue(true);
    await asst.refreshTokenBeforeJob();
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });
  it("충분히 남았거나 시간을 알 수 없으면 갱신하지 않는다", async () => {
    vi.mocked(tokenStore.get).mockReturnValue(jwt(nowSec() + 7 * 3600));
    await asst.refreshTokenBeforeJob();
    vi.mocked(tokenStore.get).mockReturnValue("mock-access-token");
    await asst.refreshTokenBeforeJob();
    expect(refreshSession).not.toHaveBeenCalled();
  });
  it("갱신이 일시적으로 실패해도 예외를 내지 않는다(지금 토큰으로 계속 진행)", async () => {
    vi.mocked(tokenStore.get).mockReturnValue(jwt(nowSec() + 60));
    vi.mocked(refreshSession).mockRejectedValue(new ApiError(0, "NETWORK_ERROR", "네트워크 오류"));
    await expect(asst.refreshTokenBeforeJob()).resolves.toBeUndefined();
  });
});

describe("작업 이벤트(SSE) 읽기", () => {
  it("이벤트를 종류별로 전달하고 end에서 끝낸다(주석 ping·옛 log 이벤트는 무시)", async () => {
    const end = { state: "DONE", status: "REVIEW_NEEDED", userMessage: "문서를 만들었습니다.", nextAction: { type: "REVIEW_DOCUMENT", label: "검토할 곳 보기", retryable: false } };
    vi.mocked(openStream).mockResolvedValue(streamResponse(
      ": ping\n\n" + sse(
        { id: 1, event: "queue", data: { position: 2, text: "내 앞에 1건이 기다리고 있습니다" } },
        { id: 2, event: "queue", data: { position: 0, text: "차례가 와서 시작합니다" } },
        { id: 3, event: "stage", data: { key: "web", label: "웹 조사", index: 6, total: 9, state: "START", message: "웹에서 공개 자료를 찾고 있습니다" } },
        { id: 4, event: "document", data: { index: 1, total: 3, name: "기획서", state: "START" } },
        { id: 5, event: "log", data: { t: 12.3, kind: "pass", layer: "09", text: "실행 줄" } },
        { id: 6, event: "end", data: end },
      )));
    const seen: string[] = [];
    const ended = new Promise<asst.JobEnd>(resolve => asst.watchJob("job_1", {
      onQueue: e => seen.push(`queue:${e.position}`),
      onStage: e => seen.push(`stage:${e.key}:${e.label}:${e.state}`),
      onDocument: e => seen.push(`doc:${e.index}/${e.total}`),
      onEnd: resolve,
    }));
    await expect(ended).resolves.toEqual({ ...end, error: null });
    expect(seen).toEqual(["queue:2", "queue:0", "stage:web:웹 조사:START", "doc:1/3"]);
    expect(openStream).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openStream).mock.calls[0][0]).toBe("/api/ai/assistant/jobs/job_1/events");
  });

  it("연결이 end 없이 끊기면 마지막 id 뒤부터(?after=) 다시 붙고, 이미 받은 이벤트는 건너뛴다", async () => {
    vi.useFakeTimers();
    vi.mocked(openStream)
      .mockResolvedValueOnce(streamResponse(sse({ id: 1, event: "stage", data: { key: "01", label: "요청 이해", state: "START" } }, { id: 2, event: "stage", data: { key: "02", label: "작성 방법 고르기", state: "START" } })))
      .mockResolvedValueOnce(streamResponse(sse(
        { id: 2, event: "stage", data: { key: "02", label: "작성 방법 고르기", state: "START" } },     // 재접속 직후 다시 오는 번호
        { id: 3, event: "stage", data: { key: "03", label: "계획", state: "START" } },
        { id: 4, event: "end", data: { state: "DONE", status: "DONE", userMessage: "완료", nextAction: { type: "NONE" } } },
      )));
    const layers: string[] = [];
    const onEnd = vi.fn();
    asst.watchJob("job_1", { onStage: e => layers.push(e.key), onEnd });
    await vi.advanceTimersByTimeAsync(0);
    expect(layers).toEqual(["01", "02"]);
    expect(onEnd).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(layers).toEqual(["01", "02", "03"]);
    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ state: "DONE", status: "DONE", userMessage: "완료" }));
    expect(vi.mocked(openStream).mock.calls.map(c => c[0])).toEqual([
      "/api/ai/assistant/jobs/job_1/events",
      "/api/ai/assistant/jobs/job_1/events?after=2",
    ]);
  });

  it("실패·중지로 끝나면 이유를 함께 전달한다", async () => {
    vi.mocked(openStream).mockResolvedValue(streamResponse(sse({ id: 1, event: "end", data: { state: "FAILED", status: "TIMED_OUT", userMessage: "시간이 너무 오래 걸려 멈췄습니다.", nextAction: { type: "RETRY", label: "다시 시도" } } })));
    const ended = new Promise<asst.JobEnd>(resolve => asst.watchJob("job_1", { onEnd: resolve }));
    await expect(ended).resolves.toMatchObject({ state: "FAILED", status: "TIMED_OUT", nextAction: { type: "RETRY" } });
  });

  it("없는 작업(404)은 다시 접속하지 않고 치명 오류로 알린다", async () => {
    vi.mocked(openStream).mockResolvedValue(new Response(JSON.stringify({ success: false, errorCode: "JOB_NOT_FOUND" }), { status: 404 }));
    const fatal = new Promise<ApiError>(resolve => asst.watchJob("job_x", { onEnd: () => {}, onFatal: resolve }));
    const err = await fatal;
    expect(err.status).toBe(404);
    expect(err.errorCode).toBe("JOB_NOT_FOUND");
    expect(openStream).toHaveBeenCalledTimes(1);
  });

  it("stop()하면 더 이상 읽지 않는다", async () => {
    vi.useFakeTimers();
    vi.mocked(openStream).mockResolvedValue(streamResponse(sse({ id: 1, event: "stage", data: { key: "01", label: "요청 이해", state: "START" } })));
    const onStage = vi.fn();
    const w = asst.watchJob("job_1", { onStage, onEnd: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    w.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onStage).toHaveBeenCalledTimes(1);
    expect(openStream).toHaveBeenCalledTimes(1);
  });
});

describe("주기 조회(이벤트를 못 쓸 때)", () => {
  it("끝날 때까지 상태를 부르고 끝나면 알린다", async () => {
    vi.useFakeTimers();
    vi.mocked(request)
      .mockResolvedValueOnce({ jobId: "job_1", state: "QUEUED" })
      .mockResolvedValueOnce({ jobId: "job_1", state: "RUNNING" })
      .mockResolvedValueOnce({ jobId: "job_1", state: "DONE", error: null });
    const onEnd = vi.fn();
    asst.pollJob("job_1", { onEnd }, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(onEnd).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ state: "DONE" }));
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("확정 오류(404)면 멈추고 알린다", async () => {
    vi.mocked(request).mockRejectedValue(new ApiError(404, "JOB_NOT_FOUND", "없음"));
    const onFatal = vi.fn();
    asst.pollJob("job_x", { onEnd: () => {}, onFatal }, 1000);
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("결과 화면 보조", () => {
  it("문서 검토 배지(review.state)", () => {
    expect(reviewBadge({ text: "# 문서", review: { state: "VERIFIED" } })).toEqual({ tone: "emerald", label: "확인 완료" });
    expect(reviewBadge({ text: "# 문서", review: { state: "REVIEW_NEEDED", issues: [{ kind: "UNSUPPORTED_CLAIM", text: "자료로 확인하지 못한 문장", count: 3 }] } })).toEqual({ tone: "amber", label: "검토 필요" });
    expect(reviewBadge({ text: null, review: { state: "NOT_WRITTEN", message: "만들 수 없는 종류" } })).toEqual({ tone: "rose", label: "만들지 못함" });
    expect(reviewBadge({ text: "# 문서", review: null })).toBeNull();
  });

  it("진행 문구: 대기 순번 · 단계 label · message와 문서 n/m", () => {
    const base: LiveProgress = { jobId: "j", state: "RUNNING" };
    expect(stageText({ ...base, state: "QUEUED", queueText: "내 앞에 1건이 기다리고 있습니다" })).toBe("내 앞에 1건이 기다리고 있습니다");
    expect(stageText({ ...base, stage: { key: "web", label: "웹 조사", state: "START" } })).toBe("웹 조사");
    expect(stageText({ ...base, stage: { key: "web", label: "웹 조사", state: "SKIPPED", message: "이 요청에는 웹 조사가 필요하지 않습니다" } })).toBe("웹 조사 건너뜀");
    expect(stageDetail({ ...base, stage: { key: "web", label: "웹 조사", state: "START", message: "원문을 확인하고 있습니다", document: { index: 2, total: 3 } }, doc: { index: 2, total: 3, name: "실행 계획서", state: "START" } }))
      .toBe("3개 중 2번째 문서 — 실행 계획서 · 원문을 확인하고 있습니다");
    expect(stageDetail({ ...base, stage: { key: "plan", label: "계획", state: "START" } })).toBeNull();
  });

  it("다음 할 일 버튼 라벨: 서버 label 우선, 없으면 기본 문구", () => {
    expect(actionLabel({ type: "RETRY", label: "다시 시도해 보기" })).toBe("다시 시도해 보기");
    expect(actionLabel({ type: "PICK_DOCUMENT" })).toBe("Anok 문서 고르기");
    expect(actionLabel({ type: "NONE" })).toBe("");
  });

  it("결과를 못 불러오면 끝 이벤트로 결과를 만든다", () => {
    expect(resultFromEnd("j", { state: "FAILED", status: "TIMED_OUT", userMessage: "응답이 없어 멈췄습니다.", nextAction: { type: "RETRY", label: "다시 시도" } }))
      .toMatchObject({ status: "TIMED_OUT", userMessage: "응답이 없어 멈췄습니다.", nextAction: { type: "RETRY" } });
    expect(resultFromEnd("j", { state: "CANCELED" })).toMatchObject({ status: "CANCELED", userMessage: "요청을 취소했습니다.", nextAction: { type: "RESEND" } });
    expect(resultFromEnd("j", { state: "DONE" })).toBeNull();
  });
});

describe("옛 결과 모양(배포 전환기: 프론트 먼저, 백엔드 나중)", () => {
  it("getJobResult가 옛 ANSWER를 새 모양으로 바꾼다", async () => {
    vi.mocked(request).mockResolvedValue({ jobId: "j", state: "DONE", kind: "ANSWER", fixture: true, documents: [
      { index: 1, total: 2, name: "A", text: "# A", verdict: "ELIGIBLE_CANDIDATE", repairState: null, stoppedAt: null },
      { index: 2, total: 2, name: "B", text: "# B", verdict: "REJECTED", repairState: null, stoppedAt: null },
    ] });
    const r = await asst.getJobResult("j");
    expect(r.status).toBe("REVIEW_NEEDED");
    expect(r.nextAction?.type).toBe("REVIEW_DOCUMENT");
    expect(r.documents!.map(d => d.review?.state)).toEqual(["VERIFIED", "REVIEW_NEEDED"]);
    expect(r.userMessage).toContain("문서를 만들었습니다");
  });
  it("모두 통과 = DONE, 일부 못 만듦 = PARTIAL, 고쳐 쓴 글 통과 = VERIFIED", () => {
    const doc = (o: object) => ({ index: 1, total: 1, name: "A", text: "# A", verdict: null, repairState: null, stoppedAt: null, ...o });
    expect(asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "ANSWER", documents: [doc({ verdict: "ELIGIBLE_CANDIDATE" })] }).status).toBe("DONE");
    expect(asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "ANSWER", documents: [doc({ repairState: "REPAIRED_ELIGIBLE" })] }).documents![0].review?.state).toBe("VERIFIED");
    expect(asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "ANSWER", documents: [doc({ verdict: "ELIGIBLE_CANDIDATE" }), doc({ index: 2, text: null })] }).status).toBe("PARTIAL");
  });
  it("ELICIT·QUESTION은 카드·질문을 그대로 넘기고, 선택지 없는 질문은 NEW_REQUEST", () => {
    const card = { cardRef: "c", expiresAt: "2999-01-01T00:00:00Z", questions: [] };
    expect(asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "ELICIT", card })).toMatchObject({ status: "ELICIT", card });
    expect(asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "QUESTION", question: { questionRef: "q", text: "?", options: [] } }).question?.answerMode).toBe("NEW_REQUEST");
  });
  it("HOLD/STOP: 내부 코드인 reason은 보이지 않고, 한글 문장이면 그대로", () => {
    const code = asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "HOLD", reason: "NO_SKILL_MATCH", stoppedAt: "02" });
    expect(code).toMatchObject({ status: "HOLD", nextAction: { type: "REPHRASE" } });
    expect(code.userMessage).not.toContain("NO_SKILL_MATCH");
    expect(asst.normalizeJobResult({ jobId: "j", state: "DONE", kind: "STOP", reason: "처리할 수 없는 요청입니다." }).userMessage).toBe("처리할 수 없는 요청입니다.");
  });
  it("새 모양은 그대로 둔다", () => {
    const r = { jobId: "j", state: "DONE" as const, status: "DONE", userMessage: "완료" };
    expect(asst.normalizeJobResult(r)).toBe(r);
  });
  it("옛 stage 이벤트({layer})를 단계 이름으로", async () => {
    vi.mocked(openStream).mockResolvedValue(streamResponse(sse(
      { id: 1, event: "stage", data: { layer: "09", state: "START" } },
      { id: 2, event: "stage", data: { layer: "10", state: "PASS" } },
      { id: 3, event: "end", data: { state: "DONE", error: null } },
    )));
    const seen: asst.StageEvent[] = [];
    await new Promise<asst.JobEnd>(resolve => asst.watchJob("j", { onStage: e => seen.push(e), onEnd: resolve }));
    expect(seen).toEqual([{ key: "write", label: "문서 쓰기", state: "START" }, { key: "10", label: "검토", state: "DONE" }]);
    expect(asst.isWritingStage(seen[0])).toBe(true);
  });
});
