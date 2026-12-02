// Ask ANOK 결과 화면 조각 — 작업 진행 표시, 결과(status·userMessage·nextAction), 문서와 검토 띠, 보강 카드(ELICIT), 선택 질문(QUESTION), AI 기억 안내.
// (anok_프론트_AI결과형식_변경 2026-11-30 1·3·4·7·11절)
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import * as asst from "../api/assistant";
import type { AnswerDocument, AnswerRequest, ChoiceOption, ContextGap, ElicitAnswer, ElicitOption, ElicitQuestion, JobEnd, JobResult, JobState, MemoryItem, NextAction, StageEvent } from "../api/assistant";
import { aiErrorText } from "../api/errors";
import Markdown from "../ui/Markdown";
import { Badge, Button, Card } from "../ui/kit";
import type { BadgeTone } from "../ui/kit";
import DocumentPicker, { pickedFields } from "./DocumentPicker";
import type { PickedDocument } from "./DocumentPicker";

// ───────────────────────── 진행 중 ─────────────────────────
export interface LiveProgress {
  jobId: string; state: JobState;
  /** 이 작업에 보낸 글. 진행 중에도 질문이 화면에 남도록 보여 준다(다시 열린 방에서 이어 받은 작업은 비어 있다). */
  question?: string;
  /** 대기열 안내(예: "내 앞에 1건이 기다리고 있습니다"). 차례가 오면 지운다. */
  queueText?: string;
  stage?: StageEvent;
  /** 지금 단계가 시작된 시각(ms). "문서 쓰기"의 경과 시간 표시에 쓴다. */
  stageStartedAt?: number;
  doc?: { index: number; total: number; name?: string; state: string };
}

export function stageText(p: LiveProgress): string {
  if (p.state === "QUEUED") return p.queueText ?? "대기열에서 차례를 기다리는 중입니다";
  if (p.stage) return p.stage.state === "SKIPPED" ? `${p.stage.label} 건너뜀` : p.stage.label;
  return "시작하는 중입니다";
}

/** 진행 표시 아래 줄: 단계 설명(message)과 문서 n/m. */
export function stageDetail(p: LiveProgress): string | null {
  if (p.state === "QUEUED") return null;
  const parts: string[] = [];
  const d = p.stage?.document ?? (p.doc && p.doc.total > 1 ? p.doc : undefined);
  if (d && d.total > 1) parts.push(`${d.total}개 중 ${d.index}번째 문서${p.doc?.name && p.doc.index === d.index ? ` — ${p.doc.name}` : ""}`);
  if (p.stage?.message) parts.push(p.stage.message);
  return parts.length ? parts.join(" · ") : null;
}

export const fmtElapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}분 ${s % 60}초` : `${s}초`;
};

export function JobProgress({ progress, onCancel, cancelling }: { progress: LiveProgress; onCancel: () => void; cancelling: boolean }) {
  const queued = progress.state === "QUEUED";
  const writing = !queued && asst.isWritingStage(progress.stage) && progress.stage?.state === "START";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [writing]);
  const detail = stageDetail(progress);
  const step = progress.stage?.index && progress.stage.total ? `${progress.stage.index}/${progress.stage.total}` : null;
  return (
    <Card className="p-4 space-y-2 w-full max-w-xl">
      <div className="flex items-center gap-3">
        <span className="w-4 h-4 shrink-0 border-2 border-slate-300 border-t-indigo-400 rounded-full animate-spin" />
        <p className="flex-1 text-[13px] text-slate-700 font-medium" role="status">
          {stageText(progress)}{step && <span className="ml-1.5 text-[11px] text-slate-400 font-normal">{step}</span>}
        </p>
        <button onClick={onCancel} disabled={cancelling} className="text-[11px] text-rose-500 font-semibold hover:text-rose-600 disabled:opacity-40">{cancelling ? "중지하는 중..." : queued ? "취소" : "중지"}</button>
      </div>
      {detail && <p className="text-[12px] text-slate-500">{detail}</p>}
      {writing && (
        <p className="text-[11px] text-indigo-600 bg-indigo-50 rounded-lg px-2.5 py-1.5">
          문서를 쓰는 데 보통 3~15분 걸립니다.{progress.stageStartedAt ? ` 지금 ${fmtElapsed(now - progress.stageStartedAt)} 지났습니다.` : ""}
        </p>
      )}
      <p className="text-[11px] text-slate-400">이 화면을 닫아도 작업은 계속되고, 채팅방을 다시 열면 이어서 볼 수 있습니다.</p>
    </Card>
  );
}

// ───────────────────────── 문서 ─────────────────────────
export function reviewBadge(d: Pick<AnswerDocument, "text" | "review">): { tone: BadgeTone; label: string } | null {
  const st = d.review?.state;
  if (d.text === null || st === "NOT_WRITTEN") return { tone: "rose", label: "만들지 못함" };
  if (st === "REVIEW_NEEDED") return { tone: "amber", label: "검토 필요" };
  if (st === "VERIFIED") return { tone: "emerald", label: "확인 완료" };
  return null;
}

export function downloadMarkdown(name: string, text: string) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 80) || "document";
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = `${safe}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "검토할 곳 보기"가 스크롤할 자리. */
export const reviewAnchorId = (jobId: string, index: number) => `review-${jobId}-${index}`;

function DocumentCard({ jobId, d, onContinue, disabled }: { jobId: string; d: AnswerDocument; onContinue: (d: AnswerDocument) => void; disabled?: boolean }) {
  const b = reviewBadge(d);
  const needsReview = d.review?.state === "REVIEW_NEEDED";
  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <p className="text-[13px] font-bold text-slate-800">{d.name}</p>
        {d.total > 1 && <span className="text-[11px] text-slate-400">{d.index}/{d.total}</span>}
        {b && <Badge tone={b.tone}>{b.label}</Badge>}
      </div>
      {needsReview && (
        <div id={reviewAnchorId(jobId, d.index)} className="rounded-xl bg-amber-50 border border-amber-100 px-3 py-2 text-[12px] text-amber-800 scroll-mt-4" tabIndex={-1}>
          <p className="font-semibold">{d.review?.message || "확인하지 못한 곳이 있습니다. 아래 항목을 확인한 뒤 사용해 주세요."}</p>
          {(d.review?.issues?.length ?? 0) > 0 && (
            <ul className="mt-1 space-y-0.5 list-disc pl-4">
              {d.review!.issues!.map((i, k) => <li key={k}>{i.text}{i.count && i.count > 1 ? ` ${i.count}곳` : ""}</li>)}
            </ul>
          )}
        </div>
      )}
      {d.text === null
        ? <p className="text-[12px] text-slate-500">{d.review?.message || "이 문서는 만들지 못했습니다."}</p>
        : <Markdown source={d.text} className="text-[13px] text-slate-700" />}
      {d.text !== null && (
        <div className="flex items-center gap-3 pt-1">
          <button onClick={() => downloadMarkdown(d.name, d.text as string)} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700">.md 받기</button>
          <button onClick={() => onContinue(d)} disabled={disabled} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700 disabled:opacity-40">이 문서로 이어서</button>
        </div>
      )}
    </Card>
  );
}

// ───────────────────────── 결과 한 건 ─────────────────────────
const ROSE_STATUSES = new Set(["FAILED", "TIMED_OUT"]);
const MUTED_STATUSES = new Set(["HOLD", "STOP", "CANCELED"]);

export interface ResultHandlers {
  /** nextAction 버튼. */
  onAction: (a: NextAction) => void;
  onContinue: (d: AnswerDocument) => void;
  /** 보강 카드 답(모든 질문을 한 번에). 거절(400)이면 reject — 카드에 message를 보여 준다. */
  onAnswerCard: (answers: ElicitAnswer[], summary: string) => Promise<void>;
  /** 선택 질문(answerMode ≠ NEW_REQUEST)에 답. */
  onAnswerQuestion: (b: AnswerRequest, summary: string) => void;
  /** 같은 요청 글로 새 요청(문서·자료를 더해서). NEEDS_SOURCE 질문, PICK_DOCUMENT 등. */
  onResendWith: (extra: { material?: string; docs?: PickedDocument[] }) => void;
  /** 쓰지 못한 Anok 문서 대신 다른 문서를 골라 같은 요청을 다시 보낸다. */
  onReplaceDocument: (gap: ContextGap) => void;
  onOpenMemorySettings: () => void;
}

export function ResultView({ result, answered, disabled, hideMessage, h }: {
  result: JobResult;
  /** 다시 연 채팅방에서 이어 띄운 카드: userMessage는 방 대화에 이미 있다. */
  hideMessage?: boolean;
  /** 보강·선택 질문에 이미 답해 새 작업이 시작됐다. */
  answered?: boolean;
  disabled?: boolean;
  h: ResultHandlers;
}) {
  const status = result.status;
  const docs = result.documents ?? [];
  const tone = ROSE_STATUSES.has(status) ? "rose" : MUTED_STATUSES.has(status) ? "slate" : "plain";
  const cardOrQuestion = status === "ELICIT" || status === "QUESTION";
  // 카드·질문이 화면에 바로 보이므로 "질문에 답하기 / 하나 고르기" 버튼은 따로 두지 않는다.
  const action = result.nextAction && !(cardOrQuestion && (result.nextAction.type === "ANSWER_CARD" || result.nextAction.type === "ANSWER_QUESTION")) ? result.nextAction : null;

  return (
    <div className="space-y-3 w-full">
      {result.userMessage && !hideMessage && <AssistantMessage tone={tone}>{result.userMessage}</AssistantMessage>}

      {docs.length > 0 && <div className="space-y-3">{docs.map(d => <DocumentCard key={d.index} jobId={result.jobId} d={d} onContinue={h.onContinue} disabled={disabled} />)}</div>}

      {status === "ELICIT" && result.card && (answered
        ? <AnsweredNote />
        : <ElicitCardView result={result} disabled={disabled} onSubmit={h.onAnswerCard} />)}
      {status === "QUESTION" && result.question && (answered
        ? <AnsweredNote />
        : <QuestionView result={result} disabled={disabled} onAnswer={h.onAnswerQuestion} onResendWith={h.onResendWith} onRephrase={() => h.onAction({ type: "REPHRASE" })} />)}

      {(result.omittedParts?.length ?? 0) > 0 && (
        <p className="text-[12px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">요청 중 ‘{result.omittedParts!.join("’, ‘")}’은(는) 만들지 못했습니다.</p>
      )}
      <ContextGaps gaps={result.contextGaps ?? []} disabled={disabled} onReplace={h.onReplaceDocument} />
      {(result.notices ?? []).map((n, i) => <p key={i} className="text-[12px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2">{n}</p>)}
      <MemoryNotes result={result} onOpenSettings={h.onOpenMemorySettings} />

      {action && <NextActionButton action={action} disabled={disabled} onAction={h.onAction} />}
    </div>
  );
}

const AnsweredNote = () => <p className="text-[12px] text-slate-400 px-1">답변을 보냈습니다. 아래에서 이어서 진행됩니다.</p>;

function AssistantMessage({ tone, children }: { tone: "plain" | "rose" | "slate"; children: ReactNode }) {
  const cls = tone === "rose" ? "bg-rose-50 border-rose-100 text-rose-700" : tone === "slate" ? "bg-slate-50 border-slate-100 text-slate-600" : "bg-white border-slate-100 text-slate-700";
  return <div className={`max-w-xl px-4 py-3 rounded-2xl rounded-tl-sm border text-[13px] leading-relaxed whitespace-pre-wrap break-words ${cls}`}>{children}</div>;
}

/** 화면에 버튼을 두지 않는 nextAction. CONTACT_ADMIN은 안내 문구만. */
const NO_BUTTON = new Set(["NONE", "ANSWER_CARD", "ANSWER_QUESTION"]);
const DEFAULT_ACTION_LABEL: Record<string, string> = {
  REVIEW_DOCUMENT: "검토할 곳 보기", REPHRASE: "요청 다시 쓰기", SELECT_PROJECT: "프로젝트 고르기", ATTACH_MATERIAL: "자료 붙이기",
  PICK_DOCUMENT: "Anok 문서 고르기", RETRY: "다시 시도", RESEND: "다시 보내기", SPLIT_REQUEST: "나눠서 요청하기",
  CONTACT_ADMIN: "관리자에게 문의", LOGIN: "다시 로그인", CONTINUE_WRITING: "이어서 쓰기",
};
export const actionLabel = (a: NextAction) => a.label || DEFAULT_ACTION_LABEL[a.type] || "";

function NextActionButton({ action, disabled, onAction }: { action: NextAction; disabled?: boolean; onAction: (a: NextAction) => void }) {
  if (NO_BUTTON.has(action.type) || !actionLabel(action)) return null;
  if (action.type === "CONTACT_ADMIN") return <p className="text-[12px] text-slate-500 px-1">{actionLabel(action)}: 회사 관리자에게 문의해 주세요.</p>;
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <Button size="sm" variant={action.type === "REVIEW_DOCUMENT" ? "secondary" : "primary"} disabled={disabled && action.type !== "REVIEW_DOCUMENT" && action.type !== "LOGIN"} onClick={() => onAction(action)}>{actionLabel(action)}</Button>
      {/* Anok 문서 고르기에는 붙여 넣기도 함께 보여 준다. */}
      {action.type === "PICK_DOCUMENT" && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onAction({ type: "ATTACH_MATERIAL", label: "자료 붙여 넣기" })}>자료 붙여 넣기</Button>}
    </div>
  );
}

function ContextGaps({ gaps, disabled, onReplace }: { gaps: ContextGap[]; disabled?: boolean; onReplace: (g: ContextGap) => void }) {
  if (gaps.length === 0) return null;
  return (
    <ul className="space-y-1">
      {gaps.map((g, i) => (
        <li key={`${g.source}-${g.documentId ?? i}`} className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-50 border border-slate-100 rounded-xl px-3 py-1.5">
          <span className="shrink-0 font-semibold text-slate-400">{g.source}</span>
          <span className="flex-1">{g.message}</span>
          {g.documentId && <button onClick={() => onReplace(g)} disabled={disabled} className="shrink-0 text-indigo-500 font-semibold hover:text-indigo-700 disabled:opacity-40">다른 문서 고르기</button>}
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── AI 기억 안내 ─────────────────────────
function MemoryNotes({ result, onOpenSettings }: { result: JobResult; onOpenSettings: () => void }) {
  const notices = result.memoryNotices ?? [];
  const saved = result.memorySaved ?? [];
  const proposals = result.memoryProposals ?? [];
  const used = result.memoryUsed ?? [];
  const [undone, setUndone] = useState<Record<string, true>>({});
  const [decided, setDecided] = useState<Record<string, "accepted" | "rejected">>({});
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (notices.length + saved.length + proposals.length + used.length === 0) return null;

  async function run(itemId: string, fn: () => Promise<unknown>, done: () => void) {
    setWorking(itemId); setError(null);
    try { await fn(); done(); }
    catch (e) { setError(aiErrorText(e)); }
    finally { setWorking(null); }
  }
  // memorySaved가 있으면 그 줄마다 되돌리기를 붙이고, 남는 안내(memoryNotices)는 그대로 보여 준다.
  const extraNotices = saved.length > 0 ? notices.slice(saved.length) : notices;
  const savedLines = saved.map((m, i) => ({ m, text: notices[i] ?? `기억했습니다: ${m.text}` }));

  return (
    <div className="space-y-1.5 text-[11px]">
      {savedLines.map(({ m, text }) => (
        <div key={m.itemId} className="flex items-center gap-2 text-emerald-700 bg-emerald-50 rounded-xl px-3 py-1.5">
          <span className="flex-1">{undone[m.itemId] ? `되돌렸습니다: ${m.text}` : text}</span>
          {!undone[m.itemId] && (
            <button onClick={() => void run(m.itemId, () => asst.deleteMemory(m.itemId), () => setUndone(s => ({ ...s, [m.itemId]: true })))}
              disabled={working === m.itemId} className="shrink-0 font-semibold text-emerald-700 hover:text-emerald-900 underline disabled:opacity-40">되돌리기</button>
          )}
        </div>
      ))}
      {extraNotices.map((n, i) => <p key={i} className="text-slate-500 bg-slate-50 rounded-xl px-3 py-1.5">{n}</p>)}
      {proposals.map(m => (
        <div key={m.itemId} className="flex items-center gap-2 text-indigo-700 bg-indigo-50 rounded-xl px-3 py-1.5">
          <span className="flex-1">
            {decided[m.itemId] === "accepted" ? `기억했습니다: ${m.text}` : decided[m.itemId] === "rejected" ? `기억하지 않습니다: ${m.text}` : <>이것도 기억할까요? <b>{m.text}</b> <span className="text-indigo-400">({asst.MEMORY_SCOPE_LABEL[m.scope] ?? m.scope} · {asst.MEMORY_KIND_LABEL[m.kind] ?? m.kind})</span></>}
          </span>
          {!decided[m.itemId] && <>
            <button onClick={() => void run(m.itemId, () => asst.acceptMemory(m.itemId), () => setDecided(s => ({ ...s, [m.itemId]: "accepted" })))} disabled={working === m.itemId} className="shrink-0 font-semibold hover:text-indigo-900 disabled:opacity-40">기억하기</button>
            <button onClick={() => void run(m.itemId, () => asst.rejectMemory(m.itemId), () => setDecided(s => ({ ...s, [m.itemId]: "rejected" })))} disabled={working === m.itemId} className="shrink-0 text-slate-500 hover:text-slate-700 disabled:opacity-40">아니요</button>
          </>}
        </div>
      ))}
      {used.length > 0 && (
        <details className="text-slate-500">
          <summary className="cursor-pointer select-none text-slate-400 hover:text-slate-600 px-1">이 답에 쓴 기억 {used.length}개</summary>
          <ul className="mt-1 space-y-0.5">
            {used.map(m => <MemoryUsedRow key={m.itemId} m={m} onOpenSettings={onOpenSettings} />)}
          </ul>
        </details>
      )}
      {error && <p className="text-rose-500 px-1" role="alert">{error}</p>}
    </div>
  );
}

function MemoryUsedRow({ m, onOpenSettings }: { m: MemoryItem; onOpenSettings: () => void }) {
  return (
    <li className="flex items-center gap-2 bg-slate-50 rounded-lg px-3 py-1">
      <span className="text-slate-400 shrink-0">{asst.MEMORY_SCOPE_LABEL[m.scope] ?? m.scope} · {asst.MEMORY_KIND_LABEL[m.kind] ?? m.kind}</span>
      <span className="flex-1 text-slate-600">{m.text}</span>
      <button onClick={onOpenSettings} className="shrink-0 text-indigo-500 font-semibold hover:text-indigo-700">설정</button>
    </li>
  );
}

// ───────────────────────── 보강 카드(ELICIT) ─────────────────────────
export type CardPick = { token: string; text: string; docs: PickedDocument[] };
export type Picks = Record<string, CardPick | undefined>;

const optionReady = (o: ElicitOption | ChoiceOption | undefined, p: CardPick | undefined) =>
  !!o && !!p && (o.pickDocuments ? p.docs.length > 0 : !o.freeText || p.text.trim().length > 0);

/** 이 질문의 답이 갖춰졌는지. 선택 질문(optional)은 비워 둬도 된다(SKIP으로 보낸다). */
export const questionReady = (q: ElicitQuestion, p: CardPick | undefined) =>
  !!q.optional || optionReady(q.options.find(o => o.token === p?.token), p);

/** 카드의 모든 질문에 대한 답(한 번에 보낸다)과 사용자 말풍선 요약.
 *  선택 질문을 고르지 않았거나 입력칸이 비어 있으면 {questionRef, token: "SKIP"}으로 채운다. */
export function buildCardAnswers(questions: ElicitQuestion[], picks: Picks): { answers: ElicitAnswer[]; summary: string } {
  const answers: ElicitAnswer[] = [];
  const parts: string[] = [];
  for (const q of questions) {
    const p = picks[q.questionRef];
    const opt = q.options.find(o => o.token === p?.token);
    if (!opt || !p || !optionReady(opt, p)) {
      if (q.optional) { answers.push({ questionRef: q.questionRef, token: "SKIP" }); continue; }
      throw new Error(`unanswered question ${q.questionRef}`);
    }
    // 문서는 PICK_DOCUMENT 선택지에만(text는 비운다), text는 freeText 선택지에만 보낸다.
    if (opt.pickDocuments) answers.push({ questionRef: q.questionRef, token: p.token, ...pickedFields(p.docs) });
    else answers.push({ questionRef: q.questionRef, token: p.token, ...(opt.freeText ? { text: p.text.trim() } : {}) });
    if (q.optional && opt.token === "SKIP") continue;
    parts.push(opt.pickDocuments ? `Anok 문서: ${p.docs.map(d => d.title).join(", ")}` : opt.freeText ? p.text.trim() : opt.label);
  }
  return { answers, summary: parts.join(" · ") };
}

export function ElicitCardView({ result, disabled, onSubmit }: { result: JobResult; disabled?: boolean; onSubmit: (answers: ElicitAnswer[], summary: string) => Promise<void> }) {
  const card = result.card!;
  const [picks, setPicks] = useState<Picks>({});
  const [pickerFor, setPickerFor] = useState<{ questionRef: string; token: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expired = Date.parse(card.expiresAt) < Date.now();
  const complete = card.questions.every(q => questionReady(q, picks[q.questionRef]));
  const required = card.questions.filter(q => !q.optional).length;
  const setPick = (ref: string, p: Partial<CardPick>) => setPicks(s => ({ ...s, [ref]: { token: "", text: "", docs: [], ...s[ref], ...p } }));

  async function submit() {
    const { answers, summary } = buildCardAnswers(card.questions, picks);
    setSending(true); setError(null);
    try { await onSubmit(answers, summary); }
    catch (e) { setError(aiErrorText(e)); } // 받을 때 바로 검사한다 — 카드에서 바로 고치게 한다
    finally { setSending(false); }
  }

  const locked = disabled || expired || sending;
  return (
    <Card className="p-4 space-y-4 w-full max-w-xl">
      <div>
        <p className="text-[13px] font-bold text-slate-800">{result.docType ? `‘${result.docType}’을(를) 만들려면 몇 가지 확인이 필요합니다` : "몇 가지 확인이 필요합니다"}</p>
        <p className="text-[11px] text-slate-400 mt-0.5">{required > 1 ? `질문 ${required}개에 모두 답한 뒤 한 번에 보내 주세요. ` : ""}건너뛰기 선택지도 답입니다.{required < card.questions.length ? " ‘선택’ 질문은 비워 둬도 됩니다." : ""}</p>
      </div>
      {card.questions.map((q, qi) => {
        const p = picks[q.questionRef];
        return (
          <fieldset key={q.questionRef} className="space-y-1.5" disabled={locked}>
            <legend className="text-[13px] font-semibold text-slate-700">
              {card.questions.length > 1 ? `${qi + 1}. ` : ""}{q.text}
              {q.optional && <Badge tone="neutral" className="ml-1.5 align-middle">선택</Badge>}
            </legend>
            {q.reasonText && <p className="text-[11px] text-slate-400">{q.reasonText}</p>}
            {q.options.map(o => {
              const checked = p?.token === o.token;
              return (
                <div key={o.token}>
                  <label className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-[13px] cursor-pointer transition-colors ${checked ? "border-indigo-300 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600 hover:border-indigo-200"}`}>
                    <input type="radio" name={`${card.cardRef}-${q.questionRef}`} checked={checked}
                      onChange={() => { setPick(q.questionRef, { token: o.token }); if (o.pickDocuments && !(p?.docs.length)) setPickerFor({ questionRef: q.questionRef, token: o.token }); }} />
                    {o.label}
                  </label>
                  {checked && o.freeText && !o.pickDocuments && (<>
                    <textarea value={p?.text ?? ""} onChange={e => setPick(q.questionRef, { text: e.target.value })}
                      rows={o.token === "PASTE" ? 5 : 2} maxLength={q.optional ? asst.OPTIONAL_ANSWER_MAX_CHARS : undefined}
                      placeholder={o.token === "PASTE" ? "자료를 붙여 넣어 주세요" : q.optional ? "생각이 있으면 적어 주세요 (비워 두면 건너뜁니다)" : "직접 적어 주세요"} aria-label={`${q.text} — 직접 입력`}
                      className="mt-1.5 w-full border border-slate-200 rounded-xl px-3 py-2 text-[13px] outline-none focus:border-indigo-300 resize-y" />
                    {q.optional && <p className="text-[10px] text-slate-400 text-right">{(p?.text ?? "").length}/{asst.OPTIONAL_ANSWER_MAX_CHARS}</p>}
                  </>)}
                  {checked && o.pickDocuments && (
                    <PickedDocsLine docs={p?.docs ?? []} onEdit={() => setPickerFor({ questionRef: q.questionRef, token: o.token })} />
                  )}
                </div>
              );
            })}
          </fieldset>
        );
      })}
      {expired && <p className="text-[12px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">이 질문은 만료되었습니다. 새로 요청해 주세요.</p>}
      {error && <p className="text-[12px] text-rose-600 bg-rose-50 rounded-xl px-3 py-2" role="alert">{error}</p>}
      <Button onClick={() => void submit()} disabled={locked || !complete}>{sending ? "보내는 중..." : "답변 보내기"}</Button>
      {pickerFor && (
        <DocumentPicker initial={picks[pickerFor.questionRef]?.docs ?? []} onClose={() => setPickerFor(null)}
          onPick={docs => { setPick(pickerFor.questionRef, { token: pickerFor.token, docs }); setPickerFor(null); }} />
      )}
    </Card>
  );
}

function PickedDocsLine({ docs, onEdit }: { docs: PickedDocument[]; onEdit: () => void }) {
  return (
    <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[12px]">
      {docs.length === 0 ? <span className="text-slate-400">고른 문서가 없습니다.</span>
        : docs.map(d => <span key={d.documentId} className="max-w-[200px] truncate bg-slate-100 text-slate-600 rounded-full px-2.5 py-0.5">{d.title}</span>)}
      <button type="button" onClick={onEdit} className="text-indigo-500 font-semibold hover:text-indigo-700">{docs.length ? "다시 고르기" : "문서 고르기"}</button>
    </div>
  );
}

// ───────────────────────── 선택 질문(QUESTION) ─────────────────────────
export function QuestionView({ result, disabled, onAnswer, onResendWith, onRephrase }: {
  result: JobResult; disabled?: boolean;
  onAnswer: (b: AnswerRequest, summary: string) => void;
  onResendWith: (extra: { material?: string; docs?: PickedDocument[] }) => void;
  onRephrase: () => void;
}) {
  const q = result.question!;
  const options = q.options ?? [];
  const newRequest = q.answerMode === "NEW_REQUEST";
  const expired = !newRequest && q.expiresAt ? Date.parse(q.expiresAt) < Date.now() : false;
  const [paste, setPaste] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);

  function choose(o: ChoiceOption) {
    if (!newRequest) { onAnswer({ question: { questionRef: q.questionRef, optionToken: o.token } }, o.label); return; }
    // NEW_REQUEST(NEEDS_SOURCE): /answers가 아니라 같은 요청 글로 새 요청을 보낸다.
    if (o.pickDocuments || o.token === "PICK_DOCUMENT") setPicker(true);
    else if (o.freeText || o.token === "PASTE") setPaste(p => p ?? "");
  }

  return (
    <Card className="p-4 space-y-3 w-full max-w-xl">
      <p className="text-[13px] font-bold text-slate-800">{q.text}</p>
      {options.length === 0 ? (
        <div className="space-y-2">
          <p className="text-[12px] text-slate-500">고를 수 있는 선택지가 없습니다. 요청을 조금 더 구체적으로 적어 새로 보내 주세요.</p>
          <Button size="sm" variant="secondary" disabled={disabled} onClick={onRephrase}>요청 다시 쓰기</Button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {options.map(o => (
            <button key={o.token} disabled={disabled || expired} onClick={() => choose(o)}
              className="text-left text-[13px] text-slate-600 px-3 py-2 border border-slate-200 rounded-xl hover:border-indigo-300 hover:text-indigo-600 transition-colors disabled:opacity-40">{o.label}</button>
          ))}
        </div>
      )}
      {paste !== null && (
        <div className="space-y-1.5">
          <textarea value={paste} onChange={e => setPaste(e.target.value)} rows={5} autoFocus aria-label="붙여 넣을 자료" placeholder="자료를 붙여 넣어 주세요"
            className="w-full border border-slate-200 rounded-xl px-3 py-2 text-[12px] font-mono outline-none focus:border-indigo-300 resize-y" />
          <div className="flex gap-2">
            <Button size="sm" disabled={disabled || !paste.trim()} onClick={() => onResendWith({ material: paste.trim() })}>이 자료로 다시 보내기</Button>
            <Button size="sm" variant="secondary" onClick={() => setPaste(null)}>취소</Button>
          </div>
        </div>
      )}
      {q.hasMore && q.moreText && <p className="text-[11px] text-slate-400">{q.moreText}</p>}
      {expired && <p className="text-[12px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">이 질문은 만료되었습니다. 새로 요청해 주세요.</p>}
      {picker && <DocumentPicker confirmLabel="이 문서로 다시 보내기" onClose={() => setPicker(false)} onPick={docs => { setPicker(false); onResendWith({ docs }); }} />}
    </Card>
  );
}

// ───────────────────────── 결과를 못 받음 ─────────────────────────
/** 결과를 불러오지 못했을 때 끝 이벤트(end)만으로 결과 모양을 만든다. */
const END_STATUS: Record<string, string> = { FAILED: "FAILED", STOPPED: "CANCELED", CANCELED: "CANCELED" };
const END_TEXT: Record<string, string> = { FAILED: "요청을 처리하지 못했습니다.", STOPPED: "요청이 중지되었습니다.", CANCELED: "요청을 취소했습니다." };
export function resultFromEnd(jobId: string, end: JobEnd): JobResult | null {
  const userMessage = end.userMessage || end.error || END_TEXT[end.state];
  if (!userMessage) return null;
  return {
    jobId, state: end.state, status: end.status || END_STATUS[end.state] || end.state, userMessage,
    nextAction: end.nextAction ?? (end.state === "FAILED" ? { type: "RETRY", label: "다시 시도" } : end.state !== "DONE" ? { type: "RESEND", label: "다시 보내기" } : null),
  };
}

export function StoppedNotice({ title, detail, tone = "slate" }: { title: string; detail?: string | null; tone?: "slate" | "rose" }) {
  return (
    <div className={`max-w-xl rounded-2xl px-4 py-3 text-[13px] ${tone === "rose" ? "bg-rose-50 border border-rose-100 text-rose-600" : "bg-slate-50 border border-slate-100 text-slate-600"}`}>
      <p className="font-semibold">{title}</p>
      {detail && <p className="text-[11px] opacity-70 mt-1 break-all">{detail}</p>}
    </div>
  );
}
