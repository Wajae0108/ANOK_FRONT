// Ask ANOK 결과 화면(ResultView)이 status마다 무엇을 그리는지 — 서버 렌더링(react-dom/server)으로 마크업만 확인한다.
// (anok_프론트_AI결과형식_변경 1·4·7·11절)
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { JobResult } from "../src/api/assistant";
import { ResultView, buildCardAnswers, questionReady } from "../src/ai/ResultCards";
import type { ElicitQuestion } from "../src/api/assistant";
import { ApiError, aiErrorText } from "../src/api/errors";
import type { ResultHandlers } from "../src/ai/ResultCards";

const h: ResultHandlers = {
  onAction: vi.fn(), onContinue: vi.fn(), onAnswerCard: vi.fn(async () => {}), onAnswerQuestion: vi.fn(),
  onResendWith: vi.fn(), onReplaceDocument: vi.fn(), onOpenMemorySettings: vi.fn(),
};
const render = (result: JobResult, extra: { answered?: boolean; hideMessage?: boolean } = {}) =>
  renderToStaticMarkup(createElement(ResultView, { result, h, ...extra }));
const base = { jobId: "job_1", state: "DONE" as const };

describe("ResultView", () => {
  it("REVIEW_NEEDED: userMessage · 문서 그대로 · 검토 띠와 issues · contextGaps · 검토 버튼, reasonCode는 내지 않음", () => {
    const html = render({
      ...base, status: "REVIEW_NEEDED", reasonCode: "REVIEW_NEEDED_CODE",
      userMessage: "문서를 만들었습니다. 표시된 항목을 확인해 주세요.",
      nextAction: { type: "REVIEW_DOCUMENT", label: "검토할 곳 보기", retryable: false },
      documents: [{ index: 1, total: 1, name: "제안서", text: "# 제안서\n\n본문\n\n## 참고한 자료\n- Anok 문서: 2026 사업계획",
        review: { state: "REVIEW_NEEDED", message: "일부 내용은 자료로 확인하지 못했습니다.", issues: [{ kind: "UNSUPPORTED_CLAIM", text: "자료로 확인하지 못한 문장", count: 3 }] } }],
      contextGaps: [{ source: "Anok 문서", state: "DENIED", message: "'예산' 문서는 지금 볼 권한이 없어 쓰지 않았습니다.", documentId: "d1" }],
      omittedParts: ["회의록"],
    });
    expect(html).toContain("문서를 만들었습니다.");
    expect(html).toContain("검토 필요");
    expect(html).toContain("자료로 확인하지 못한 문장 3곳");
    expect(html).toContain('id="review-job_1-1"');
    expect(html).toContain("Anok 문서: 2026 사업계획");
    expect(html).toContain("볼 권한이 없어 쓰지 않았습니다");
    expect(html).toContain("다른 문서 고르기");
    expect(html).toContain("‘회의록’은(는) 만들지 못했습니다");
    expect(html).toContain("검토할 곳 보기");
    expect(html).not.toContain("REVIEW_NEEDED_CODE");
  });

  it("TIMED_OUT: userMessage와 다시 시도 버튼", () => {
    const html = render({ ...base, state: "FAILED", status: "TIMED_OUT", userMessage: "AI가 잠시 응답하지 않았습니다.", nextAction: { type: "RETRY", label: "다시 시도" } });
    expect(html).toContain("AI가 잠시 응답하지 않았습니다.");
    expect(html).toContain("다시 시도");
  });

  it("PICK_DOCUMENT에는 붙여 넣기도 함께, NONE·CONTACT_ADMIN에는 버튼이 없다", () => {
    expect(render({ ...base, status: "HOLD", userMessage: "근거 자료가 필요합니다.", nextAction: { type: "PICK_DOCUMENT", label: "Anok 문서 고르기" } }))
      .toMatch(/Anok 문서 고르기[\s\S]*자료 붙여 넣기/);
    expect(render({ ...base, status: "DONE", userMessage: "완료", nextAction: { type: "NONE" } })).not.toContain("<button");
    const admin = render({ ...base, status: "STOP", userMessage: "처리할 수 없습니다.", nextAction: { type: "CONTACT_ADMIN", label: "관리자에게 문의" } });
    expect(admin).toContain("관리자에게 문의");
    expect(admin).not.toContain("<button");
  });

  it("ELICIT: 질문 여러 개를 한 카드에, 문서 고르기 선택지, ANSWER_CARD 버튼은 따로 두지 않음", () => {
    const result: JobResult = {
      ...base, status: "ELICIT", userMessage: "몇 가지만 확인할게요.", nextAction: { type: "ANSWER_CARD", label: "질문에 답하기" }, docType: "제안서",
      card: { cardRef: "c1", expiresAt: "2999-01-01T00:00:00Z", questions: [
        { questionRef: "q1", axis: "audience", text: "누가 읽나요?", options: [{ token: "EXEC", label: "경영진", freeText: false }, { token: "WRITE", label: "직접 쓰기", freeText: true }] },
        { questionRef: "q2", axis: "material", text: "근거 자료가 있나요?", options: [
          { token: "PASTE", label: "붙여 넣기", freeText: true }, { token: "PICK_DOCUMENT", label: "Anok 문서에서 고르기", freeText: false, pickDocuments: true },
          { token: "NO_MATERIAL", label: "자료 없이", freeText: false }, { token: "SKIP", label: "건너뛰기", freeText: false }] },
      ] },
    };
    const html = render(result);
    expect(html).toContain("1. 누가 읽나요?");
    expect(html).toContain("2. 근거 자료가 있나요?");
    expect(html).toContain("Anok 문서에서 고르기");
    expect(html).toContain("질문 2개에 모두 답한 뒤 한 번에 보내 주세요");
    expect(html).not.toContain("질문에 답하기");
    expect(render(result, { answered: true })).toContain("답변을 보냈습니다");
  });

  it("QUESTION NEW_REQUEST: 선택지가 없으면 요청 다시 쓰기", () => {
    const html = render({ ...base, status: "QUESTION", userMessage: "요청을 이해하지 못했습니다.", question: { questionRef: "q", text: "무엇을 만들까요?", options: [], answerMode: "NEW_REQUEST" } });
    expect(html).toContain("요청 다시 쓰기");
  });

  it("AI 기억: 되돌리기 · 기억할까요? · 이 답에 쓴 기억 n개, 기억만 한 요청은 문서 없이 말풍선", () => {
    const html = render({
      ...base, status: "DONE", reasonCode: "MEMORY_UPDATED", userMessage: "앞으로 답은 개조식으로 쓰겠습니다.", documents: [],
      memoryNotices: ["기억했습니다: 답은 개조식으로"],
      memorySaved: [{ itemId: "m1", scope: "USER", kind: "PREFERENCE", text: "답은 개조식으로", status: "ACTIVE", result: "CREATED" }],
      memoryProposals: [{ itemId: "m2", scope: "PROJECT", kind: "TERM", text: "PG = 결제대행", status: "PROPOSED" }],
      memoryUsed: [{ itemId: "m3", scope: "COMPANY", kind: "CONVENTION", text: "날짜는 YYYY.MM.DD", status: "ACTIVE" }],
    });
    expect(html).toContain("앞으로 답은 개조식으로 쓰겠습니다.");
    expect(html).toContain("기억했습니다: 답은 개조식으로");
    expect(html).toContain("되돌리기");
    expect(html).toContain("이것도 기억할까요?");
    expect(html).toContain("이 프로젝트 · 용어");
    expect(html).toContain("이 답에 쓴 기억 1개");
    expect(html).not.toContain(".md 받기");
  });

  it("다시 연 채팅방의 카드: 방 대화에 이미 있는 userMessage는 다시 그리지 않는다", () => {
    const html = render({ ...base, status: "QUESTION", userMessage: "어느 프로젝트인가요?", question: { questionRef: "q", text: "하나 고르세요", options: [{ token: "a", label: "A" }] } }, { hideMessage: true });
    expect(html).not.toContain("어느 프로젝트인가요?");
    expect(html).toContain("하나 고르세요");
  });
});

describe("짧은 답·채팅 품질(13·14절)", () => {
  it("인사·잡담(SMALL_TALK): 문서 영역 없이 userMessage 말풍선만, 버튼 없음", () => {
    const html = render({ ...base, status: "DONE", reasonCode: "SMALL_TALK", userMessage: "안녕하세요. 저는 Anok AI예요.", nextAction: { type: "NONE", label: "", retryable: false }, documents: [], contextGaps: [], omittedParts: [], notices: [] });
    expect(html).toContain("안녕하세요. 저는 Anok AI예요.");
    expect(html).not.toContain("SMALL_TALK");
    expect(html).not.toContain(".md 받기");
    expect(html).not.toContain("<button");
  });
  it("설정 빠짐(CONTACT_ADMIN, retryable false): 다시 시도 버튼 없이 안내만", () => {
    const html = render({ ...base, status: "HOLD", userMessage: "AI 문서 작성 기능이 아직 설정되지 않아 처리하지 못했습니다. 관리자에게 알려 주세요.", nextAction: { type: "CONTACT_ADMIN", label: "관리자에게 문의", retryable: false } });
    expect(html).not.toContain("다시 시도");
    expect(html).not.toContain("<button");
  });
  it("거듭된 다시 시도로 끊긴 결과(NONE)는 버튼이 없고, RETRY_LIMIT 409는 서버 문구를 그대로", () => {
    expect(render({ ...base, status: "HOLD", userMessage: "같은 이유로 여러 번 멈췄습니다.", nextAction: { type: "NONE" } })).not.toContain("<button");
    expect(aiErrorText(new ApiError(409, "RETRY_LIMIT", "같은 이유로 여러 번 멈췄습니다. 잠시 기다렸다가 같은 요청을 새로 보내 주세요."))).toContain("같은 이유로 여러 번 멈췄습니다");
    expect(aiErrorText(new ApiError(503, "COMPACTION_NOT_CONFIGURED", "요청을 처리할 수 없습니다."))).toBe("대화 요약 기능이 아직 설정되지 않았습니다. 관리자에게 알려 주세요.");
  });
});

describe("선택 질문 '내 생각·방향'(15절)", () => {
  const audience: ElicitQuestion = { questionRef: "q1", axis: "AUDIENCE", text: "누가 읽나요?", options: [{ token: "EXEC", label: "경영진", freeText: false }] };
  const view: ElicitQuestion = { questionRef: "q9", axis: "VIEW", slots: ["Q09"], templateId: "Q_VIEW_V1", optional: true, text: "담고 싶은 생각이 있나요?",
    options: [{ token: "WRITE", label: "생각 적기", freeText: true }, { token: "SKIP", label: "건너뛰기", freeText: false }] };
  const pick = (token: string, text = "") => ({ token, text, docs: [] });

  it("선택 질문을 고르지 않으면 SKIP으로 채워 보낸다", () => {
    const r = buildCardAnswers([audience, view], { q1: pick("EXEC") });
    expect(r.answers).toEqual([{ questionRef: "q1", token: "EXEC" }, { questionRef: "q9", token: "SKIP" }]);
    expect(r.summary).toBe("경영진");
  });
  it("'생각 적기'를 골랐지만 입력칸이 비면 SKIP, 적으면 WRITE + text", () => {
    expect(buildCardAnswers([audience, view], { q1: pick("EXEC"), q9: pick("WRITE", "   ") }).answers[1]).toEqual({ questionRef: "q9", token: "SKIP" });
    const r = buildCardAnswers([audience, view], { q1: pick("EXEC"), q9: pick("WRITE", " B안을 밀고 싶음 ") });
    expect(r.answers[1]).toEqual({ questionRef: "q9", token: "WRITE", text: "B안을 밀고 싶음" });
    expect(r.summary).toBe("경영진 · B안을 밀고 싶음");
  });
  it("필수 질문만 다 답하면 보낼 수 있다(선택 질문은 비워도 됨)", () => {
    expect(questionReady(view, undefined)).toBe(true);
    expect(questionReady(audience, undefined)).toBe(false);
    expect(() => buildCardAnswers([audience, view], {})).toThrow();
  });
  it("카드에 '선택' 표시, 안내 문구는 필수 질문 수만 센다", () => {
    const html = render({ ...base, status: "ELICIT", userMessage: "정확히 답하기 위해 한 가지만 알려 주세요.",
      card: { cardRef: "c", expiresAt: "2999-01-01T00:00:00Z", questions: [audience, view] } });
    expect(html).toContain(">선택</span>");
    expect(html).toContain("‘선택’ 질문은 비워 둬도 됩니다");
    expect(html).not.toContain("질문 2개에 모두 답한");
  });
});
