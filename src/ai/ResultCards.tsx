// Ask ANOK 결과 화면 조각 — 작업 진행 표시, 문서 결과(ANSWER), 보강 질문 카드(ELICIT), 선택 질문(QUESTION), 진행하지 않음(HOLD/STOP).
// (프론트_연결_업무지능서비스_API_2026-11-27.md 2.2·2.4·2.5)
import { useState } from "react";
import { layerLabel } from "../api/assistant";
import type { AnswerDocument, AnswerRequest, JobResult, JobState } from "../api/assistant";
import Markdown from "../ui/Markdown";
import { Badge, Button, Card } from "../ui/kit";
import type { BadgeTone } from "../ui/kit";

// ───────────────────────── 진행 중 ─────────────────────────
export interface LiveProgress {
  jobId: string; state: JobState;
  /** 이 작업에 보낸 글. 진행 중에도 질문이 화면에 남도록 보여 준다(다시 열린 방에서 이어 받은 작업은 비어 있다). */
  question?: string;
  /** 대기열 안내(예: "내 앞에 1건이 기다리고 있습니다"). 차례가 오면 지운다. */
  queueText?: string;
  layer?: string; layerState?: string; check?: string;
  doc?: { index: number; total: number; name?: string; state: string; detail?: string };
  logs: { t: number; kind: string; layer: string | null; text: string }[];
}
const MAX_LOGS = 200;
export const appendLog = (logs: LiveProgress["logs"], l: LiveProgress["logs"][number]) => (logs.length >= MAX_LOGS ? [...logs.slice(1), l] : [...logs, l]);

export function stageText(p: LiveProgress): string {
  if (p.state === "QUEUED") return p.queueText ?? "대기열에서 차례를 기다리는 중입니다";
  if (p.doc && p.doc.total > 1 && p.doc.state === "START") return `${p.doc.total}개 중 ${p.doc.index}번째 문서 작성 중${p.doc.name ? ` — ${p.doc.name}` : ""}`;
  if (p.layer) {
    const base = `${p.layer === "bridge" ? "" : `${p.layer}계층 `}${layerLabel(p.layer)}`;
    return p.layerState === "FAIL" ? `${base} 점검 실패${p.check ? ` (${p.check})` : ""}` : `${base} 중`;
  }
  return "시작하는 중입니다";
}

export function JobProgress({ progress, onCancel, cancelling }: { progress: LiveProgress; onCancel: () => void; cancelling: boolean }) {
  const queued = progress.state === "QUEUED";
  return (
    <Card className="p-4 space-y-2 w-full max-w-xl">
      <div className="flex items-center gap-3">
        <span className="w-4 h-4 shrink-0 border-2 border-slate-300 border-t-indigo-400 rounded-full animate-spin" />
        <p className="flex-1 text-[13px] text-slate-700 font-medium" role="status">{stageText(progress)}</p>
        <button onClick={onCancel} disabled={cancelling} className="text-[11px] text-rose-500 font-semibold hover:text-rose-600 disabled:opacity-40">{cancelling ? "중지하는 중..." : queued ? "취소" : "중지"}</button>
      </div>
      <p className="text-[11px] text-slate-400">요청 하나에 보통 1~20분이 걸립니다(문서가 여러 개면 문서 수만큼 늘어납니다). 이 화면을 닫아도 작업은 계속되고, 채팅방을 다시 열면 이어서 볼 수 있습니다.</p>
      {progress.logs.length > 0 && (
        <details className="text-[11px] text-slate-500">
          <summary className="cursor-pointer select-none text-slate-400 hover:text-slate-600">실행 기록 {progress.logs.length}줄</summary>
          <ul className="mt-1.5 max-h-40 overflow-y-auto space-y-0.5 font-mono">
            {progress.logs.map((l, i) => (
              <li key={i} className={l.kind === "fail" ? "text-rose-500" : l.kind === "pass" ? "text-emerald-600" : ""}>
                <span className="text-slate-300">{l.t.toFixed(0)}s</span> {l.layer ? `[${l.layer}] ` : ""}{l.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

// ───────────────────────── 문서 결과 ─────────────────────────
export function verdictBadge(d: Pick<AnswerDocument, "text" | "verdict" | "repairState">): { tone: BadgeTone; label: string } {
  if (d.text === null) return { tone: "rose", label: "만들지 못함" };
  if (d.repairState === "REPAIRED_ELIGIBLE") return { tone: "emerald", label: "검증 통과(고쳐 쓴 글)" };
  if (d.verdict === "ELIGIBLE_CANDIDATE") return { tone: "emerald", label: "검증 통과" };
  return { tone: "amber", label: "검증 통과 못 함" };
}

export function downloadMarkdown(name: string, text: string) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 80) || "document";
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = `${safe}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Result<K extends string> = Extract<JobResult, { kind: K }>;

export function AnswerCard({ result, onContinue, disabled }: { result: Result<"ANSWER">; onContinue: (d: AnswerDocument) => void; disabled?: boolean }) {
  const docs = result.documents ?? [];
  return (
    <div className="space-y-3 w-full">
      {docs.length === 0 && <Card className="p-4 text-[13px] text-slate-500">만들어진 문서가 없습니다.</Card>}
      {docs.map(d => {
        const b = verdictBadge(d);
        return (
          <Card key={d.index} className="p-4 space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-[13px] font-bold text-slate-800">{d.name}</p>
              {d.total > 1 && <span className="text-[11px] text-slate-400">{d.index}/{d.total}</span>}
              <Badge tone={b.tone}>{b.label}</Badge>
            </div>
            {d.text === null
              ? <p className="text-[12px] text-slate-500">이 문서는 만들지 못했습니다.{d.stoppedAt && <span className="block mt-1 text-[11px] text-slate-400 font-mono break-all">멈춘 곳: {d.stoppedAt}</span>}</p>
              : <Markdown source={d.text} className="text-[13px] text-slate-700" />}
            {d.text !== null && (
              <div className="flex items-center gap-3 pt-1">
                <button onClick={() => downloadMarkdown(d.name, d.text as string)} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700">.md 받기</button>
                <button onClick={() => onContinue(d)} disabled={disabled} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700 disabled:opacity-40">이 문서로 이어서</button>
              </div>
            )}
          </Card>
        );
      })}
      {(result.omittedParts?.length ?? 0) > 0 && (
        <p className="text-[12px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">이번 답에서 다루지 못한 부분: {result.omittedParts!.join(", ")}</p>
      )}
      {(result.notices?.length ?? 0) > 0 && result.notices!.map((n, i) => <p key={i} className="text-[12px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2">{n}</p>)}
      {result.fixture && <p className="text-[10px] text-slate-300">※ 개발 단계 결과입니다. 일부 확인 단계가 시험용 대역(fixture)으로 처리되었습니다.</p>}
    </div>
  );
}

// ───────────────────────── 보강 질문 카드(ELICIT) ─────────────────────────
type Picks = Record<string, { token: string; text: string } | undefined>;

export function ElicitCardView({ result, disabled, onSubmit }: { result: Result<"ELICIT">; disabled?: boolean; onSubmit: (b: AnswerRequest, summary: string) => void }) {
  const { card } = result;
  const [picks, setPicks] = useState<Picks>({});
  const expired = Date.parse(card.expiresAt) < Date.now();
  const complete = card.questions.every(q => {
    const p = picks[q.questionRef];
    if (!p) return false;
    const opt = q.options.find(o => o.token === p.token);
    return !!opt && (!opt.freeText || p.text.trim().length > 0);
  });

  function submit() {
    const answers = card.questions.map(q => {
      const p = picks[q.questionRef]!;
      const opt = q.options.find(o => o.token === p.token)!;
      // text는 freeText 선택지에만 쓴다.
      return { questionRef: q.questionRef, token: p.token, ...(opt.freeText ? { text: p.text.trim() } : {}) };
    });
    const summary = card.questions.map(q => {
      const p = picks[q.questionRef]!;
      const opt = q.options.find(o => o.token === p.token)!;
      return opt.freeText ? p.text.trim() : opt.label;
    }).join(" · ");
    onSubmit({ answers }, summary);
  }

  return (
    <Card className="p-4 space-y-4 w-full max-w-xl">
      <div>
        <p className="text-[13px] font-bold text-slate-800">{result.docType ? `‘${result.docType}’을(를) 만들려면 몇 가지 확인이 필요합니다` : "몇 가지 확인이 필요합니다"}</p>
        <p className="text-[11px] text-slate-400 mt-0.5">모든 질문에 하나씩 답해 주세요. 건너뛰기 선택지도 답입니다.</p>
      </div>
      {card.questions.map((q, qi) => {
        const p = picks[q.questionRef];
        return (
          <fieldset key={q.questionRef} className="space-y-1.5" disabled={disabled || expired}>
            <legend className="text-[13px] font-semibold text-slate-700">{qi + 1}. {q.text}</legend>
            {q.reasonText && <p className="text-[11px] text-slate-400">{q.reasonText}</p>}
            {q.options.map(o => {
              const checked = p?.token === o.token;
              return (
                <div key={o.token}>
                  <label className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-[13px] cursor-pointer transition-colors ${checked ? "border-indigo-300 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600 hover:border-indigo-200"}`}>
                    <input type="radio" name={q.questionRef} checked={checked} onChange={() => setPicks(s => ({ ...s, [q.questionRef]: { token: o.token, text: s[q.questionRef]?.text ?? "" } }))} />
                    {o.label}
                  </label>
                  {checked && o.freeText && (
                    <textarea value={p?.text ?? ""} onChange={e => setPicks(s => ({ ...s, [q.questionRef]: { token: o.token, text: e.target.value } }))}
                      rows={2} placeholder="직접 적어 주세요" aria-label={`${q.text} — 직접 입력`}
                      className="mt-1.5 w-full border border-slate-200 rounded-xl px-3 py-2 text-[13px] outline-none focus:border-indigo-300 resize-none" />
                  )}
                </div>
              );
            })}
          </fieldset>
        );
      })}
      {expired && <p className="text-[12px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">이 질문은 만료되었습니다(24시간). 새로 요청해 주세요.</p>}
      <Button onClick={submit} disabled={disabled || expired || !complete}>답변 보내기</Button>
    </Card>
  );
}

// ───────────────────────── 선택 질문(QUESTION) ─────────────────────────
export function QuestionView({ result, disabled, onPick }: { result: Result<"QUESTION">; disabled?: boolean; onPick: (b: AnswerRequest, summary: string) => void }) {
  const q = result.question;
  const options = q.options ?? [];
  const expired = q.expiresAt ? Date.parse(q.expiresAt) < Date.now() : false;
  return (
    <Card className="p-4 space-y-3 w-full max-w-xl">
      <p className="text-[13px] font-bold text-slate-800">{q.text}</p>
      {options.length === 0 ? (
        // 선택지가 빈 질문(NEEDS_REPHRASE·NEEDS_SOURCE)은 답이 아니라 새 요청으로 다시 받는다.
        <p className="text-[12px] text-slate-500">고를 수 있는 선택지가 없습니다. 요청을 조금 더 구체적으로 적거나 필요한 자료를 붙여 새로 보내 주세요.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {options.map(o => (
            <button key={o.token} disabled={disabled || expired} onClick={() => onPick({ question: { questionRef: q.questionRef, optionToken: o.token } }, o.label)}
              className="text-left text-[13px] text-slate-600 px-3 py-2 border border-slate-200 rounded-xl hover:border-indigo-300 hover:text-indigo-600 transition-colors disabled:opacity-40">{o.label}</button>
          ))}
        </div>
      )}
      {q.hasMore && q.moreText && <p className="text-[11px] text-slate-400">{q.moreText}</p>}
      {expired && <p className="text-[12px] text-amber-700 bg-amber-50 rounded-xl px-3 py-2">이 질문은 만료되었습니다. 새로 요청해 주세요.</p>}
    </Card>
  );
}

// ───────────────────────── 진행하지 않음 / 실패 ─────────────────────────
export function StoppedNotice({ title, detail, tone = "slate" }: { title: string; detail?: string | null; tone?: "slate" | "rose" }) {
  return (
    <div className={`max-w-xl rounded-2xl px-4 py-3 text-[13px] ${tone === "rose" ? "bg-rose-50 border border-rose-100 text-rose-600" : "bg-slate-50 border border-slate-100 text-slate-600"}`}>
      <p className="font-semibold">{title}</p>
      {detail && <p className="text-[11px] opacity-70 mt-1 break-all">{detail}</p>}
    </div>
  );
}
