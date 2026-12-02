// Ask ANOK — 업무지능 서비스 채팅. 프로젝트 하나에 채팅방이 여럿이고, 채팅방마다 대화 기억이 따로 쌓인다.
// 흐름: 프로젝트 선택(열린 프로젝트, 없으면 최근 프로젝트가 기본) → 채팅방 선택/새로 만들기 → 질문 보내기(작업 생성) → 진행 상황(SSE stage label·message)
//       → 결과(status·userMessage·nextAction: 문서 · 보강 카드 · 선택 질문 · 멈춤 · 실패 …).
// 그 밖에: 근거 자료 붙이기(material), Anok 문서 고르기(documentIds), 다시 시도(/retry), AI 기억, 채팅방 기억 상태·직접 압축, 담당자의 프로젝트 끝내기(purge).
// mock 모드에는 이 서비스가 없어 안내만 보여 준다. (anok_프론트_AI결과형식_변경 2026-11-30 / 2026-12-01)
import { useEffect, useRef, useState } from "react";
import * as asst from "../api/assistant";
import type { AnswerRequest, ContextGap, ElicitAnswer, JobEnd, JobResult, JobState, NextAction, RoomMemory, RoomMessage, RoomSummary } from "../api/assistant";
import { USE_MOCK } from "../api/config";
import { ApiError, aiErrorText } from "../api/errors";
import * as prj from "../api/project";
import { useAuth } from "../auth/AuthProvider";
import Markdown from "../ui/Markdown";
import { Badge, Button, Input, Modal, Spinner, useLoad } from "../ui/kit";
import DocumentPicker, { pickedFields } from "./DocumentPicker";
import type { PickedDocument } from "./DocumentPicker";
import MemorySettings from "./MemorySettings";
import { JobProgress, ResultView, StoppedNotice, resultFromEnd, reviewAnchorId } from "./ResultCards";
import type { LiveProgress } from "./ResultCards";

/** 이 작업을 만든 요청. "다시 보내기", "자료 붙이기", "Anok 문서 고르기"가 같은 요청 글로 새 요청을 보낼 때 쓴다. */
interface SentRequest { text: string; material?: string; docs?: PickedDocument[]; fromJob?: string; fromDoc?: number }
interface Turn {
  key: string; jobId: string;
  /** 다시 연 채팅방에서 이어 띄운 카드·질문(답 문구는 방 대화에 이미 있다). */
  restored?: boolean;
  /** 화면에 보일 사용자 말풍선(보강 질문에 답한 경우는 고른 답). 다시 열린 채팅방에서 이어 받은 작업은 비어 있다. */
  question: string;
  /** 원래 요청. 다시 열린 채팅방에서는 방 대화의 마지막 사용자 글로 채운다(모르면 없음). */
  req?: SentRequest;
  state: JobState;
  result?: JobResult; resultError?: string;
  /** 보강·선택 질문에 이미 답해 새 작업이 시작됐다. */
  answered?: boolean;
}
interface ContinueFrom { jobId: string; index?: number; name: string }

const EXAMPLE_QUESTIONS = ["이 프로젝트 진행 상황을 요약해줘", "최근 결정된 내용이 뭐야?", "업무 현황을 정리한 보고서를 만들어줘"];

const AiIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>;
const ClipIcon = () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>;
const DocIcon = () => <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>;
const SendIcon = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>;

const roomTitleFrom = (text: string) => (text.split("\n").find(l => l.trim())?.trim() ?? "새 채팅방").slice(0, 80);
const fmtDate = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1}.${d.getDate()}`; };
const queueTextOf = (position?: number | null) => (position && position > 1 ? `내 앞에 ${position - 1}건이 기다리고 있습니다` : undefined);

function MockNotice() {
  return (
    <div className="h-full flex items-center justify-center text-center px-6">
      <div className="max-w-sm">
        <div className="w-14 h-14 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-4 text-slate-400"><AiIcon /></div>
        <p className="text-[14px] font-bold text-slate-700">mock 모드에서는 Ask ANOK을 쓸 수 없습니다</p>
        <p className="text-[12px] text-slate-400 mt-1.5 leading-relaxed">업무지능 서비스는 서버에 연결해야 동작합니다. <span className="font-mono">VITE_API_BASE_URL</span>을 설정해 게이트웨이에 연결한 뒤 이용해 주세요.</p>
      </div>
    </div>
  );
}

export default function AIScreen({ initialQuestion, initialProjectId }: { initialQuestion?: string; initialProjectId?: string }) {
  return USE_MOCK ? <MockNotice /> : <AssistantScreen initialQuestion={initialQuestion} initialProjectId={initialProjectId} />;
}

function AssistantScreen({ initialQuestion, initialProjectId }: { initialQuestion?: string; initialProjectId?: string }) {
  const { logout } = useAuth();
  const { data: projectPage, loading: loadingProjects } = useLoad(() => prj.listProjects({ status: "ACTIVE", limit: 100 }), []);
  const [projectId, setProjectId] = useState("");
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [roomId, setRoomId] = useState("");              // "" = 아직 만들지 않은 새 채팅방(첫 질문을 보낼 때 만든다)
  const [history, setHistory] = useState<RoomMessage[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [live, setLive] = useState<LiveProgress | null>(null);
  const [input, setInput] = useState(initialQuestion ?? "");
  const [continueFrom, setContinueFrom] = useState<ContinueFrom | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [loading, setLoading] = useState(false);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [memory, setMemory] = useState<RoomMemory | null>(null);
  const [compacting, setCompacting] = useState(false);
  /** 요약 기능 설정이 빠짐(503 COMPACTION_NOT_CONFIGURED) — 다시 누르게 하지 않는다. */
  const [compactUnavailable, setCompactUnavailable] = useState(false);
  const [memoryNote, setMemoryNote] = useState<string | null>(null);
  const [materialOpen, setMaterialOpen] = useState(false);
  const [material, setMaterial] = useState("");
  const [docs, setDocs] = useState<PickedDocument[]>([]);
  /** 열린 문서 선택 화면: 입력창용(composer) 또는 결과의 같은 요청을 문서와 함께 다시 보내기(resend). */
  const [picker, setPicker] = useState<null | { mode: "composer" } | { mode: "resend"; req: SentRequest; exclude?: string[] }>(null);
  const [projectPrompt, setProjectPrompt] = useState<SentRequest | null>(null);
  const [aiMemoryOpen, setAiMemoryOpen] = useState(false);
  const [pendingMemories, setPendingMemories] = useState(0);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeNote, setPurgeNote] = useState<string | null>(null);
  const roomIdRef = useRef("");
  roomIdRef.current = roomId;
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const materialRef = useRef<HTMLTextAreaElement>(null);
  const watcherRef = useRef<{ stop: () => void } | null>(null);
  const autoSelectedRef = useRef(false);
  // 프로젝트·채팅방을 바꾸면 올려 둔다. 이전 선택에서 시작한 비동기 콜백이 지금 화면을 건드리지 못하게 한다.
  const genRef = useRef(0);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [history, turns, live]);
  useEffect(() => () => { genRef.current++; watcherRef.current?.stop(); }, []); // 언마운트 — 작업은 서버에서 계속 돌고, 채팅방을 다시 열면 이어서 본다

  const projects = projectPage?.items ?? [];

  // 기본 프로젝트: 화면에 열려 있던 프로젝트, 없으면 최근 프로젝트. 요청에 projectId가 없으면 서버가 되묻거나 회사 자료를 '확인하지 못함'으로 쓴다.
  useEffect(() => {
    if (autoSelectedRef.current || projectId || projects.length === 0) return;
    autoSelectedRef.current = true;
    const opened = initialProjectId && projects.find(p => p.projectId === initialProjectId);
    const recent = [...projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    const pick = opened || recent;
    if (pick) void selectProject(pick.projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects.length, initialProjectId]);

  // 'AI 기억' 승인 대기 수(배지). 보조 정보라 실패해도 조용히 넘어간다.
  useEffect(() => {
    let alive = true;
    asst.getMemory(projectId ? { projectId } : {}).then(d => { if (alive) setPendingMemories(d.pending?.length ?? 0); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  function stopWatching() { watcherRef.current?.stop(); watcherRef.current = null; }

  function resetConversation() {
    genRef.current++;
    stopWatching();
    setRoomId(""); setHistory([]); setTurns([]); setLive(null); setContinueFrom(null);
    setBusy(false); setCancelling(false); setScopeError(null); setSendError(null);
    setMemory(null); setCompacting(false); setMemoryNote(null);
  }

  /** 작업이 끝나거나 압축한 뒤 채팅방 기억 상태를 다시 읽는다(실패해도 화면은 그대로). */
  async function refreshMemory(id: string, gen: number) {
    if (!id) return;
    try {
      const detail = await asst.getRoom(id);
      if (gen === genRef.current && roomIdRef.current === id) setMemory(detail.memory ?? null);
    } catch { /* 기억 표시는 보조 정보 */ }
  }

  async function compact() {
    if (!roomId || compacting || busy) return;
    const gen = genRef.current;
    const id = roomId;
    setCompacting(true); setMemoryNote(null);
    try {
      const r = await asst.compactRoom(id);
      if (gen !== genRef.current) return;
      setMemory(r.memory);
      setMemoryNote(`메시지 ${r.folded}개를 요약에 접었습니다 (요약 ${r.version}판).`);
    } catch (e) {
      if (gen !== genRef.current) return;
      setMemoryNote(aiErrorText(e));
      if (e instanceof ApiError && e.errorCode === "COMPACTION_NOT_CONFIGURED") setCompactUnavailable(true);
    }
    finally { if (gen === genRef.current) setCompacting(false); }
  }

  async function selectProject(pid: string) {
    resetConversation();
    setPurgeNote(null);
    setProjectId(pid); setRooms([]);
    if (!pid) return;
    const gen = genRef.current;
    setLoading(true);
    try {
      const list = await asst.listRooms({ projectId: pid });
      if (gen !== genRef.current) return;
      setRooms(list);
      if (list.length > 0) await openRoom(list[0].roomId, true); // 가장 최근 채팅방을 이어서 연다
    } catch (e) { if (gen === genRef.current) setScopeError(aiErrorText(e)); }
    finally { if (gen === genRef.current) setLoading(false); }
  }

  async function openRoom(id: string, alreadyLoading = false) {
    if (!alreadyLoading) resetConversation();
    if (!id) return;
    const gen = genRef.current;
    if (!alreadyLoading) setLoading(true);
    try {
      const detail = await asst.getRoom(id);
      if (gen !== genRef.current) return;
      setRoomId(id); setHistory(detail.messages); setMemory(detail.memory ?? null);
      const lastUser = [...detail.messages].reverse().find(m => m.role === "USER");
      const req: SentRequest | undefined = lastUser ? { text: lastUser.text } : undefined;
      if (detail.runningJob?.jobId) {
        setBusy(true);
        attach(detail.runningJob.jobId, "", req, gen); // 이 방에서 아직 도는 작업 — 이벤트에 다시 붙는다
      } else {
        // 마지막 답이 보강·선택 질문이면 아직 답할 수 있으니 카드를 다시 띄운다(만료됐으면 조용히 넘어간다).
        const last = detail.messages[detail.messages.length - 1];
        const st = last?.meta?.status ?? last?.meta?.kind;
        if (last?.role === "ASSISTANT" && (st === "ELICIT" || st === "QUESTION") && last.jobId) {
          try {
            const r = await asst.getJobResult(last.jobId);
            if (gen === genRef.current && (r.status === "ELICIT" || r.status === "QUESTION")) setTurns([{ key: last.jobId, jobId: last.jobId, question: "", req, state: "DONE", result: r, restored: true }]);
          } catch { /* 결과를 못 불러와도 대화는 그대로 보인다 */ }
        }
      }
    } catch (e) { if (gen === genRef.current) { setScopeError(aiErrorText(e)); setRoomId(""); } }
    finally { if (gen === genRef.current && !alreadyLoading) setLoading(false); }
  }

  /** 작업의 진행 이벤트에 붙는다. 이벤트를 못 쓰면 주기 조회로 바꾼다. */
  function attach(jobId: string, question: string, req: SentRequest | undefined, gen: number, initial: Partial<LiveProgress> = {}) {
    stopWatching();
    setLive({ jobId, state: "QUEUED", question, ...initial });
    const alive = () => gen === genRef.current;
    const update = (fn: (p: LiveProgress) => LiveProgress) => { if (alive()) setLive(p => (p && p.jobId === jobId ? fn(p) : p)); };
    const done = (end: JobEnd) => { if (alive()) void finish(jobId, question, req, end, gen); };
    watcherRef.current = asst.watchJob(jobId, {
      onQueue: e => update(p => ({ ...p, state: e.position > 0 ? "QUEUED" : "RUNNING", queueText: e.position > 0 ? e.text : undefined })),
      onStage: e => update(p => {
        const same = p.stage && p.stage.key === e.key && (p.stage.document?.index ?? 0) === (e.document?.index ?? 0);
        return { ...p, state: "RUNNING", queueText: undefined, stage: e, stageStartedAt: same && p.stageStartedAt ? p.stageStartedAt : Date.now() };
      }),
      onDocument: e => update(p => ({ ...p, state: "RUNNING", queueText: undefined, doc: e })),
      onEnd: done,
      onFatal: () => {
        if (!alive()) return;
        watcherRef.current = asst.pollJob(jobId, {
          onTick: j => update(p => ({
            ...p, state: j.state, doc: j.document ?? p.doc, queueText: j.position ? `내 앞에 ${Math.max(j.position - 1, 0)}건이 기다리고 있습니다` : undefined,
            // 주기 조회는 단계 key(layer)만 준다 — 이벤트로 받은 label이 있으면 그대로 둔다.
            stage: j.layer && j.layer !== p.stage?.key ? { key: j.layer, label: "처리 중입니다", state: "START" } : p.stage,
          })),
          onEnd: j => done({ state: j.state as JobEnd["state"], status: j.status ?? null, userMessage: j.userMessage ?? null, nextAction: j.nextAction ?? null, error: j.error ?? null }),
          onFatal: e => { if (alive()) { setSendError(aiErrorText(e)); setLive(null); setBusy(false); } },
        });
      },
    });
  }

  async function finish(jobId: string, question: string, req: SentRequest | undefined, end: JobEnd, gen: number) {
    // 모든 끝(완성·질문·멈춤·실패·시간 초과·취소)이 같은 결과 모양으로 온다.
    let result: JobResult | undefined;
    let resultError: string | undefined;
    try { result = await asst.getJobResult(jobId); }
    catch (e) { result = resultFromEnd(jobId, end) ?? undefined; if (!result) resultError = aiErrorText(e); }
    if (gen !== genRef.current) return;
    watcherRef.current = null;
    setTurns(p => (p.some(t => t.key === jobId) ? p : [...p, { key: jobId, jobId, question, req, state: end.state, result, resultError }]));
    setLive(null); setBusy(false); setCancelling(false);
    void refreshMemory(roomIdRef.current, gen); // 요청과 답이 방 대화에 더해져 기억 크기가 바뀌었다
  }

  /** 새 작업을 만들고(필요하면 채팅방도 먼저 만든다) 진행 이벤트에 붙는다. 실패하면 busy를 풀고 오류를 던진다. */
  async function startJob(create: (roomId: string) => Promise<asst.JobResponse>, question: string, req: SentRequest | undefined) {
    const gen = genRef.current;
    setSendError(null); setBusy(true);
    try {
      await asst.refreshTokenBeforeJob(); // 작업은 만들 때 보낸 토큰으로 끝까지 돈다 — 만료가 가까우면 먼저 갱신
      let rid = roomId;
      if (!rid) {
        const room = await asst.createRoom({ projectId, title: roomTitleFrom(question || req?.text || "") });
        if (gen !== genRef.current) return;
        rid = room.roomId; setRoomId(rid); setRooms(p => [room, ...p]);
      }
      const job = await create(rid);
      if (gen !== genRef.current) return;
      attach(job.jobId, question, req, gen, { state: job.state, queueText: queueTextOf(job.position) });
    } catch (e) {
      if (gen === genRef.current) setBusy(false);
      throw e;
    }
  }

  const requestBytes = asst.utf8Bytes(input.trim()) + asst.utf8Bytes(material.trim());
  const tooLarge = requestBytes > asst.JOB_REQUEST_MAX_BYTES;

  /** 요청 하나를 보낸다(입력창에서, 또는 결과의 같은 요청을 다시). */
  function sendRequest(req: SentRequest, onFail?: () => void) {
    if (!projectId || busy) return;
    const key = crypto.randomUUID(); // 같은 요청을 다시 보내도 작업이 둘 생기지 않게 한다
    startJob(
      rid => asst.createJob({
        text: req.text, projectId, roomId: rid,
        ...(req.material ? { material: req.material } : {}),
        ...pickedFields(req.docs ?? []),
        ...(req.fromJob ? { fromJob: req.fromJob, ...(req.fromDoc ? { fromDoc: req.fromDoc } : {}) } : {}),
      }, key),
      req.text, req,
    ).catch(e => { setSendError(aiErrorText(e)); onFail?.(); });
  }

  function send() {
    const text = input.trim();
    if (!text || !projectId || busy || tooLarge) return;
    const from = continueFrom;
    const req: SentRequest = { text, material: material.trim() || undefined, docs: docs.length ? docs : undefined, fromJob: from?.jobId, fromDoc: from?.index };
    setInput(""); setContinueFrom(null); setMaterial(""); setMaterialOpen(false); setDocs([]);
    sendRequest(req, () => { refill(req); setContinueFrom(from); }); // 실패하면 쓴 글을 되돌려 준다
  }

  /** 입력창에 요청을 다시 채운다(고치게). */
  function refill(req: SentRequest | undefined, focus: "input" | "material" = "input") {
    if (req) {
      setInput(req.text);
      if (req.material) { setMaterial(req.material); setMaterialOpen(true); }
      if (req.docs?.length) setDocs(req.docs);
    }
    if (focus === "material") { setMaterialOpen(true); setTimeout(() => materialRef.current?.focus(), 0); }
    else setTimeout(() => inputRef.current?.focus(), 0);
  }

  async function purge(confirmName: string) {
    if (!projectId) return;
    const r = await asst.purgeProject(projectId, confirmName); // 오류는 모달이 보여 준다
    resetConversation();
    setRooms([]); setPurgeOpen(false);
    setPurgeNote(`프로젝트 대화를 모두 지웠습니다: 채팅방 ${r.rooms}개, 메시지 ${r.messages}개, 작업 ${r.jobs}개${r.memories ? `, 프로젝트 기억 ${r.memories}개` : ""}.`);
  }

  const markAnswered = (turn: Turn, answered: boolean) => setTurns(p => p.map(t => (t.key === turn.key ? { ...t, answered } : t)));

  /** 보강 카드: 모든 질문을 한 번에. 거절(400)이면 카드가 message를 보여 주도록 다시 던진다. */
  async function answerCard(turn: Turn, answers: ElicitAnswer[], summary: string) {
    if (busy) return;
    const key = crypto.randomUUID();
    await startJob(() => asst.answerJob(turn.jobId, { answers }, key), summary, turn.req);
    markAnswered(turn, true);
  }

  function answerQuestion(turn: Turn, body: AnswerRequest, summary: string) {
    if (busy) return;
    markAnswered(turn, true);
    const key = crypto.randomUUID();
    startJob(() => asst.answerJob(turn.jobId, body, key), summary, turn.req)
      .catch(e => { setSendError(aiErrorText(e)); markAnswered(turn, false); });
  }

  function retry(turn: Turn) {
    if (busy) return;
    const key = crypto.randomUUID();
    startJob(() => asst.retryJob(turn.jobId, key), "", turn.req).catch(e => setSendError(aiErrorText(e)));
  }

  /** nextAction.type → 버튼이 할 일. */
  function runAction(turn: Turn, a: NextAction) {
    const req = turn.req;
    switch (a.type) {
      case "REVIEW_DOCUMENT": {
        const d = turn.result?.documents?.find(x => x.review?.state === "REVIEW_NEEDED");
        const el = d && document.getElementById(reviewAnchorId(turn.jobId, d.index));
        el?.scrollIntoView({ behavior: "smooth", block: "center" }); el?.focus({ preventScroll: true });
        return;
      }
      case "REPHRASE": case "SPLIT_REQUEST": refill(req); return;
      case "ATTACH_MATERIAL": refill(req, "material"); return;
      case "SELECT_PROJECT": setProjectPrompt(req ?? { text: "" }); return;
      case "PICK_DOCUMENT": if (req) setPicker({ mode: "resend", req }); else setPicker({ mode: "composer" }); return;
      case "RETRY": retry(turn); return;
      case "RESEND": if (req) sendRequest(req); else refill(req); return;
      case "LOGIN": void logout(); return;
      case "CONTINUE_WRITING": {
        const d = turn.result?.documents?.find(x => x.text !== null);
        setContinueFrom({ jobId: turn.jobId, index: d?.index, name: d?.name ?? "이전 결과" });
        setTimeout(() => inputRef.current?.focus(), 0);
        return;
      }
      default: return; // NONE · CONTACT_ADMIN · ANSWER_* — 버튼 없음
    }
  }

  /** 쓰지 못한 Anok 문서를 빼고 다른 문서를 골라 같은 요청을 다시 보낸다. */
  function replaceDocument(turn: Turn, gap: ContextGap) {
    const req = turn.req ?? { text: "" };
    const keep = (req.docs ?? []).filter(d => d.documentId !== gap.documentId);
    if (!req.text) { setDocs(keep); setPicker({ mode: "composer" }); return; }
    setPicker({ mode: "resend", req: { ...req, docs: keep }, exclude: gap.documentId ? [gap.documentId] : [] });
  }

  async function cancel() {
    if (!live) return;
    setCancelling(true);
    try { await asst.cancelJob(live.jobId); } // 끝나면 이벤트로 CANCELED/STOPPED가 온다
    catch (e) { setSendError(aiErrorText(e)); setCancelling(false); }
  }

  const project = projects.find(p => p.projectId === projectId);
  const isManager = project?.myRole === "MANAGER";
  const chatEmpty = history.length === 0 && turns.length === 0 && !live;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="shrink-0 px-6 py-3 bg-white border-b border-slate-100 flex items-center gap-3 flex-wrap">
        <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">질문 맥락</span>
        {loadingProjects ? <span className="text-[12px] text-slate-400">프로젝트 불러오는 중...</span> : (
          <select value={projectId} onChange={e => void selectProject(e.target.value)} aria-label="프로젝트"
            className="text-[12px] border border-slate-200 rounded-xl px-3 py-1.5 text-slate-600 outline-none focus:border-indigo-300 transition-colors bg-white">
            <option value="">프로젝트를 선택하세요</option>
            {projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
          </select>
        )}
        {projectId && !scopeError && (
          <select value={roomId} onChange={e => void openRoom(e.target.value)} aria-label="채팅방"
            className="text-[12px] border border-slate-200 rounded-xl px-3 py-1.5 text-slate-600 outline-none focus:border-indigo-300 transition-colors bg-white max-w-[260px]">
            <option value="">새 채팅방</option>
            {rooms.map(r => <option key={r.roomId} value={r.roomId}>{r.title || "(제목 없음)"} · {fmtDate(r.updatedAt)}{r.busy ? " · 진행 중" : ""}</option>)}
          </select>
        )}
        <div className="ml-auto flex items-center gap-3">
          <button onClick={() => setAiMemoryOpen(true)} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700 inline-flex items-center gap-1">
            AI 기억{pendingMemories > 0 && <Badge tone="amber">{pendingMemories}</Badge>}
          </button>
          {projectId && roomId && <button onClick={resetConversation} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700">새 채팅방 시작</button>}
          {projectId && isManager && !scopeError && (
            <button onClick={() => setPurgeOpen(true)} disabled={busy} className="text-[11px] text-rose-500 font-semibold hover:text-rose-700 disabled:opacity-40">프로젝트 대화 끝내기</button>
          )}
        </div>
      </div>

      {projectId && roomId && memory && !scopeError && (
        <MemoryBar memory={memory} note={memoryNote} compacting={compacting} disabled={busy || compactUnavailable} onCompact={() => void compact()} />
      )}
      {purgeNote && <p className="shrink-0 px-6 py-2 text-[12px] text-emerald-700 bg-emerald-50 border-b border-emerald-100" role="status">{purgeNote}</p>}
      {purgeOpen && project && <PurgeDialog projectName={project.name} onClose={() => setPurgeOpen(false)} onConfirm={purge} />}
      {aiMemoryOpen && <MemorySettings projectId={projectId || undefined} projectName={project?.name} onClose={() => setAiMemoryOpen(false)} onPendingCount={setPendingMemories} />}
      {picker && (
        <DocumentPicker
          initial={picker.mode === "composer" ? docs : picker.req.docs ?? []}
          exclude={picker.mode === "resend" ? picker.exclude : []}
          confirmLabel={picker.mode === "resend" ? "이 문서로 다시 보내기" : "고르기"}
          onClose={() => setPicker(null)}
          onPick={picked => {
            const p = picker;
            setPicker(null);
            if (p.mode === "composer") { setDocs(picked); inputRef.current?.focus(); }
            else sendRequest({ ...p.req, docs: picked }, () => refill({ ...p.req, docs: picked }));
          }} />
      )}
      {projectPrompt && (
        <ProjectPrompt projects={projects} current={projectId} onClose={() => setProjectPrompt(null)}
          onPick={async pid => {
            const req = projectPrompt;
            setProjectPrompt(null);
            if (pid !== projectId) await selectProject(pid);
            refill(req.text ? req : undefined); // 고른 프로젝트로 같은 요청을 채워 둔다 — 보내기를 누르면 그 projectId로 간다
          }} />
      )}

      {!projectId && (
        <div className="flex-1 flex items-center justify-center text-center px-6">
          <div>
            <div className="w-14 h-14 rounded-2xl bg-indigo-50 flex items-center justify-center mx-auto mb-4 text-indigo-400"><AiIcon /></div>
            <p className="text-[14px] font-bold text-slate-700">질문할 프로젝트를 선택하세요</p>
            <p className="text-[12px] text-slate-400 mt-1">프로젝트의 채팅방에서 나눈 대화를 기억해, 매번 처음부터 설명하지 않아도 이어서 답합니다.</p>
          </div>
        </div>
      )}

      {projectId && loading && <Spinner text="채팅방을 준비하는 중..." />}
      {projectId && !loading && scopeError && (
        <div className="flex-1 flex items-center justify-center text-center px-6">
          <div>
            <p className="text-[14px] font-bold text-rose-500">Ask ANOK을 사용할 수 없습니다</p>
            <p className="text-[12px] text-slate-400 mt-1">{scopeError}</p>
          </div>
        </div>
      )}

      {projectId && !loading && !scopeError && (
        <>
          <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-50/40">
            {chatEmpty && (
              <div className="flex flex-col gap-2">
                <p className="text-[11px] text-slate-400 font-semibold uppercase tracking-wide mb-2">예시 질문</p>
                {EXAMPLE_QUESTIONS.map(q => (
                  <button key={q} onClick={() => { setInput(q); inputRef.current?.focus(); }} className="text-left text-[13px] text-slate-600 px-4 py-3 bg-white border border-slate-100 rounded-xl hover:border-indigo-200 hover:text-indigo-600 transition-colors">{q}</button>
                ))}
              </div>
            )}

            {history.map(m => <HistoryMessage key={m.seq} m={m} />)}

            {turns.map(t => (
              <div key={t.key} className="space-y-3">
                {t.question && <UserBubble text={t.question} />}
                {t.resultError || !t.result
                  ? <StoppedNotice tone="rose" title="결과를 불러오지 못했습니다." detail={t.resultError} />
                  : <ResultView result={t.result} answered={t.answered} disabled={busy} hideMessage={t.restored} h={{
                      onAction: a => runAction(t, a),
                      onContinue: d => { setContinueFrom({ jobId: t.jobId, index: d.index, name: d.name }); inputRef.current?.focus(); },
                      onAnswerCard: (answers, summary) => answerCard(t, answers, summary),
                      onAnswerQuestion: (body, summary) => answerQuestion(t, body, summary),
                      onResendWith: extra => {
                        const req = { ...(t.req ?? { text: "" }), ...(extra.material ? { material: extra.material } : {}), ...(extra.docs ? { docs: extra.docs } : {}) };
                        if (req.text) sendRequest(req); else { refill(req, extra.material ? "material" : "input"); }
                      },
                      onReplaceDocument: gap => replaceDocument(t, gap),
                      onOpenMemorySettings: () => setAiMemoryOpen(true),
                    }} />}
              </div>
            ))}

            {live && (
              <div className="space-y-3">
                {live.question && <UserBubble text={live.question} />}
                <JobProgress progress={live} onCancel={() => void cancel()} cancelling={cancelling} />
              </div>
            )}
            <div ref={endRef} />
          </div>

          <div className="shrink-0 p-4 bg-white border-t border-slate-100 space-y-2">
            {sendError && <p className="text-[12px] text-rose-500 font-medium px-1" role="alert">{sendError}</p>}
            {continueFrom && (
              <div className="flex items-center gap-2 text-[11px] text-indigo-600 bg-indigo-50 rounded-xl px-3 py-1.5">
                <span className="flex-1 truncate">‘{continueFrom.name}’ 문서를 자료로 이어서 씁니다</span>
                <button onClick={() => setContinueFrom(null)} aria-label="이어서 쓰기 취소" className="text-indigo-400 hover:text-indigo-700">✕</button>
              </div>
            )}
            {docs.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap text-[11px] px-1">
                <span className="font-bold text-slate-500">Anok 문서</span>
                {docs.map(d => (
                  <span key={d.documentId} className="inline-flex items-center gap-1 text-indigo-700 bg-indigo-50 rounded-full pl-2.5 pr-1.5 py-0.5">
                    <span className="max-w-[180px] truncate">{d.title}</span>
                    <button onClick={() => setDocs(p => p.filter(x => x.documentId !== d.documentId))} disabled={busy} aria-label={`${d.title} 빼기`} className="text-indigo-400 hover:text-indigo-700">✕</button>
                  </span>
                ))}
                <button onClick={() => setPicker({ mode: "composer" })} disabled={busy} className="text-indigo-500 font-semibold hover:text-indigo-700 disabled:opacity-40">바꾸기</button>
              </div>
            )}
            {materialOpen && (
              <div className="border border-slate-200 rounded-2xl bg-white px-3 py-2 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold text-slate-500">붙인 자료</span>
                  <span className="text-[10px] text-slate-400">요청이 아니라 근거 자료로 읽습니다 (문서, 로그 등)</span>
                  <button onClick={() => { setMaterial(""); setMaterialOpen(false); }} aria-label="자료 빼기" className="ml-auto text-slate-400 hover:text-slate-700 text-[12px]">✕</button>
                </div>
                <textarea ref={materialRef} value={material} onChange={e => setMaterial(e.target.value)} rows={5} disabled={busy} aria-label="붙인 자료"
                  placeholder="여기에 자료를 붙여 넣으세요"
                  className="w-full bg-slate-50 border border-slate-100 rounded-xl px-3 py-2 text-[12px] text-slate-700 font-mono outline-none focus:border-indigo-300 resize-y disabled:opacity-60" />
              </div>
            )}
            {tooLarge && <p className="text-[12px] text-rose-500 font-medium px-1" role="alert">요청과 자료를 합쳐 1MB를 넘을 수 없습니다 (지금 {asst.fmtBytes(requestBytes)}).</p>}
            <div className="flex items-end gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 focus-within:border-indigo-300 transition-colors">
              <button onClick={() => setMaterialOpen(o => !o)} disabled={busy} aria-label="자료 붙이기" aria-pressed={materialOpen} title="자료 붙이기"
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors disabled:opacity-40 ${materialOpen || material.trim() ? "bg-indigo-100 text-indigo-600" : "text-slate-400 hover:bg-slate-200 hover:text-slate-600"}`}>
                <ClipIcon />
              </button>
              <button onClick={() => setPicker({ mode: "composer" })} disabled={busy} aria-label="Anok 문서에서 고르기" title={`Anok 문서에서 고르기 (최대 ${asst.MAX_PICK_DOCUMENTS}개)`}
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors disabled:opacity-40 ${docs.length ? "bg-indigo-100 text-indigo-600" : "text-slate-400 hover:bg-slate-200 hover:text-slate-600"}`}>
                <DocIcon />
              </button>
              <textarea ref={inputRef} value={input} onChange={e => setInput(e.target.value)} placeholder={busy ? "처리 중입니다. 끝난 뒤 이어서 질문할 수 있습니다." : "질문을 입력하세요..."} rows={1} disabled={busy}
                onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
                className="flex-1 bg-transparent text-[13px] text-slate-700 placeholder-slate-400 outline-none resize-none disabled:opacity-60 ml-1" />
              <button onClick={send} disabled={!input.trim() || busy || tooLarge} aria-label="보내기" className={`w-9 h-9 rounded-xl flex items-center justify-center transition-all shrink-0 ${input.trim() && !busy && !tooLarge ?"bg-indigo-500 hover:bg-indigo-600 shadow-sm shadow-indigo-200" : "bg-slate-200"}`}><SendIcon /></button>
            </div>
            <p className="text-[10px] text-slate-300 text-center">요청 하나에 보통 몇 분이 걸리며(문서 쓰기 3~15분), 접근 권한이 있는 프로젝트 자료만 사용합니다.</p>
          </div>
        </>
      )}
    </div>
  );
}

/** SELECT_PROJECT: 프로젝트를 고르면 그 프로젝트로 옮겨 같은 요청을 입력창에 채운다. */
function ProjectPrompt({ projects, current, onClose, onPick }: { projects: prj.ProjectResponse[]; current: string; onClose: () => void; onPick: (pid: string) => void }) {
  const [pid, setPid] = useState(current);
  return (
    <Modal title="프로젝트 고르기" description="어느 프로젝트의 일인지 골라 주세요" onClose={onClose} compact
      footer={<>
        <Button variant="secondary" onClick={onClose}>취소</Button>
        <Button onClick={() => onPick(pid)} disabled={!pid}>이 프로젝트로</Button>
      </>}>
      <select value={pid} onChange={e => setPid(e.target.value)} aria-label="프로젝트" autoFocus
        className="w-full text-[13px] border border-slate-200 rounded-xl px-3 py-2 text-slate-700 outline-none focus:border-indigo-300 bg-white">
        <option value="">프로젝트를 선택하세요</option>
        {projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
      </select>
    </Modal>
  );
}

/** 채팅방 기억 상태(다음 요청에 붙을 기억 크기 / 한도, 요약 수)와 직접 압축. */
function MemoryBar({ memory, note, compacting, disabled, onCompact }: {
  memory: RoomMemory; note: string | null; compacting: boolean; disabled: boolean; onCompact: () => void;
}) {
  const [showSummary, setShowSummary] = useState(false);
  const pct = memory.limit > 0 ? Math.min(100, Math.round((memory.bytes / memory.limit) * 100)) : 0;
  const over = (memory.dropped ?? 0) > 0;
  const foldable = memory.foldable ?? 0;
  return (
    <div className="shrink-0 px-6 py-2 bg-white border-b border-slate-100 text-[11px] text-slate-500 space-y-1.5">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="font-bold text-slate-400 uppercase tracking-wide">대화 기억</span>
        <div className="w-24 h-1.5 rounded-full bg-slate-100 overflow-hidden" aria-hidden="true">
          <div className={`h-full ${over ? "bg-amber-400" : "bg-indigo-400"}`} style={{ width: `${pct}%` }} />
        </div>
        <span>{asst.fmtBytes(memory.bytes)} / {asst.fmtBytes(memory.limit)} · 요약 {memory.summaries}개</span>
        {over && <span className="text-amber-600">한도를 넘어 다음 요청 전에 자동으로 압축됩니다</span>}
        {memory.summaryText && (
          <button onClick={() => setShowSummary(s => !s)} className="text-indigo-500 font-semibold hover:text-indigo-700">{showSummary ? "요약 닫기" : "요약 보기"}</button>
        )}
        <button onClick={onCompact} disabled={disabled || compacting || foldable === 0}
          title={foldable === 0 ? `최근 ${memory.keepRecent ?? 4}개 메시지는 원문으로 남겨 두어 아직 압축할 대화가 없습니다` : `지난 메시지 ${foldable}개를 요약에 접습니다`}
          className="ml-auto text-indigo-500 font-semibold hover:text-indigo-700 disabled:text-slate-300 disabled:cursor-not-allowed">
          {compacting ? "대화를 정리하고 있습니다... (몇십 초 걸릴 수 있습니다)" : foldable > 0 ? `지금 압축 (${foldable}개)` : "지금 압축"}
        </button>
      </div>
      {note && <p className="text-slate-500" role="status">{note}</p>}
      {showSummary && memory.summaryText && (
        <div className="max-h-40 overflow-y-auto rounded-lg bg-slate-50 border border-slate-100 px-3 py-2 text-[12px] text-slate-600 whitespace-pre-wrap">{memory.summaryText}</div>
      )}
    </div>
  );
}

/** 담당자의 프로젝트 끝내기 — 프로젝트 이름을 그대로 입력해야 지운다. 되돌릴 수 없다. */
function PurgeDialog({ projectName, onClose, onConfirm }: { projectName: string; onClose: () => void; onConfirm: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = name.trim().split(/\s+/).join(" ") === projectName.trim().split(/\s+/).join(" ");
  async function submit() {
    if (!matches || working) return;
    setWorking(true); setError(null);
    try { await onConfirm(name.trim()); }
    catch (e) { setError(aiErrorText(e)); setWorking(false); }
  }
  return (
    <Modal title="프로젝트 대화 끝내기" description="되돌릴 수 없습니다" onClose={working ? () => {} : onClose} compact
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={working}>취소</Button>
        <Button variant="danger" onClick={() => void submit()} disabled={!matches || working}>{working ? "지우는 중..." : "모두 지우기"}</Button>
      </>}>
      <p className="text-[13px] text-slate-600 leading-relaxed">
        이 프로젝트의 Ask ANOK 채팅방 <b>전부</b>(모든 구성원의 것)와 대화, 요약, 요청 기록, 결과 문서를 지웁니다.
        조사 보고서 보관소와 자동으로 만든 스킬은 지워지지 않습니다.
      </p>
      <div>
        <label htmlFor="purge-confirm" className="text-[12px] text-slate-500 block mb-1">확인을 위해 프로젝트 이름 <b className="text-slate-800">{projectName}</b>을(를) 그대로 입력하세요</label>
        <Input id="purge-confirm" value={name} onChange={e => setName(e.target.value)} autoFocus disabled={working}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit(); }} />
      </div>
      {error && <p className="text-[12px] text-rose-500 font-medium" role="alert">{error}</p>}
    </Modal>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex flex-row-reverse">
      <div className="max-w-[70%] px-4 py-3 rounded-2xl rounded-tr-sm bg-indigo-500 text-white text-[13px] leading-relaxed whitespace-pre-wrap break-words">{text}</div>
    </div>
  );
}

function HistoryMessage({ m }: { m: RoomMessage }) {
  if (m.role === "USER") return <UserBubble text={m.text} />;
  const needsReview = m.meta?.status === "REVIEW_NEEDED" || m.meta?.review?.state === "REVIEW_NEEDED";
  // AI가 다음 요청 때 맥락으로 읽지 않는 알림(실패·시스템 알림)은 흐리게 보여 준다.
  const skipped = m.role === "NOTICE" && m.meta?.context === "SKIP";
  return (
    <div className={`flex gap-3 ${skipped ? "opacity-60" : ""}`} title={skipped ? "AI가 다음 요청 때 참고하지 않는 알림입니다" : undefined}>
      <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0 text-indigo-400 mt-0.5"><AiIcon /></div>
      {/* NOTICE = 문서 없이 끝난 결과의 userMessage(멈춤·실패·기억 저장 등). 답 말풍선으로 보여 준다. */}
      <div className={`max-w-[85%] px-4 py-3 rounded-2xl rounded-tl-sm border text-[13px] break-words ${m.role === "NOTICE" ? "bg-slate-50 border-slate-100 text-slate-600" : "bg-white border-slate-100 text-slate-700"}`}>
        {needsReview && <div className="mb-2"><Badge tone="amber">검토 필요</Badge></div>}
        <Markdown source={m.text} />
      </div>
    </div>
  );
}
