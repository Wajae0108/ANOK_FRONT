// 원본 녹음 합본(MP3) 받기 — FRONTEND_03. 종료된 회의에서 사람별 녹음을 회의 시간에 맞춰 하나로 합친 MP3를 내려받는다.
//  · 화면에 들어올 때 availability만 조회한다(가볍다). 파일 받기(download)는 사용자가 버튼을 눌렀을 때만 부른다 — 자동 호출·미리 받기 없음.
//  · 다운로드 자체는 이 화면이 아니라 전역 관리자(recordingDownloads)가 쥔다. 버튼은 "시작"만 요청하고, 이 화면을 떠나도 다운로드는 끊기지 않는다.
//    진행 상황은 오른쪽 아래 전역 토스트(RecordingDownloadToasts)와 이 카드가 같은 상태를 보고 그린다. 취소는 사용자가 "취소"를 눌렀을 때만.
//  · 받는 중에 버튼을 다시 눌러도 새 요청을 보내지 않는다(서버가 429로 거절한다) — 진행 표시만 다시 강조한다.
//  · 서버에서 기능이 꺼져 있거나(404 ROUTE_NOT_FOUND) 받을 수 있는 사람이 아니면(403) 카드를 아예 그리지 않는다.
import { useEffect, useRef, useState } from "react";
import * as api from "../api/meeting";
import { ApiError } from "../api/errors";
import { Card, ghostBtn, primaryBtn, Section } from "../ui/kit";
import { cancelRecordingDownload, isRecordingJobActive, startRecordingDownload, useRecordingJob } from "./recordingDownloads";
import { recordingJobText } from "./RecordingDownloadToasts";
import { recordingUiFromAvailability, recordingUiFromError } from "./recordingView";
import type { RecordingUi } from "./recordingView";

// READY였는데 그 사이 상태가 바뀐 경우(삭제 시작 등)의 오류 — 상태를 다시 읽어 버튼을 맞춘다.
const RECHECK_CODES = ["RECORDING_UNAVAILABLE", "RECORDING_NOT_READY", "RECORDING_DOWNLOAD_TOO_LARGE"];

export default function RecordingDownload({ meetingId, title, durationSec }: { meetingId: string; title: string; durationSec?: number | null }) {
  const [ui, setUi] = useState<RecordingUi | null>(null); // null = 확인 중(CHECKING)
  const job = useRecordingJob(meetingId);
  const aliveRef = useRef(true);

  async function check() {
    setUi(null);
    try { if (aliveRef.current) setUi(recordingUiFromAvailability(await api.getRecordingAvailability(meetingId))); }
    catch (e) { if (aliveRef.current) setUi(recordingUiFromError(e instanceof ApiError ? e : { status: 0, errorCode: "NETWORK_ERROR" })); }
  }
  useEffect(() => {
    aliveRef.current = true;
    void check();
    return () => { aliveRef.current = false; }; // 다운로드는 여기서 끊지 않는다 — 화면을 떠나도 계속 받는다
  }, [meetingId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 같은 요청을 자동으로 반복하지는 않고, 버튼 상태만 서버에 맞춘다.
  const failedCode = job?.phase === "failed" ? job.error?.code : undefined;
  useEffect(() => {
    if (failedCode && RECHECK_CODES.includes(failedCode)) void check();
  }, [failedCode]); // eslint-disable-line react-hooks/exhaustive-deps

  if (ui?.kind === "hidden") return null;
  const active = !!job && isRecordingJobActive(job);

  return (
    <Card className="p-5 space-y-2">
      <Section>원본 녹음 받기</Section>
      <p className="text-[12px] text-slate-400 leading-relaxed">사람별로 따로 저장된 녹음을 회의 시간에 맞춰 하나로 합친 MP3 파일입니다. 누를 때마다 새로 만들며 서버에 저장되지 않습니다. 음성 글자(회의록·STT)가 아닙니다.</p>
      {ui === null && !active && <p className="text-[12px] text-slate-400">녹음 상태를 확인하는 중...</p>}
      {ui?.kind === "notice" && !active && (
        <div className="flex flex-wrap items-center gap-3">
          <p className={`text-[12px] ${ui.tone === "wait" ? "text-amber-600" : "text-slate-500"}`}>{ui.text}</p>
          {ui.recheck && <button onClick={() => void check()} className="text-[11px] font-semibold text-indigo-500 hover:text-indigo-700">다시 확인</button>}
        </div>
      )}
      {(ui?.kind === "ready" || active) && (
        <div className="flex flex-wrap items-center gap-2">
          {/* 받는 중에도 누를 수 있게 둔다: 새 요청은 나가지 않고 오른쪽 아래 진행 표시가 다시 강조된다 */}
          <button onClick={() => startRecordingDownload({ meetingId, title, durationSec })} className={primaryBtn} aria-busy={active}>
            {active && job ? recordingJobText(job) : job?.phase === "failed" ? "다시 받기" : "녹음 받기 (MP3)"}
          </button>
          {active && <button onClick={() => cancelRecordingDownload(meetingId)} className={ghostBtn}>취소</button>}
        </div>
      )}
      {active && <p className="text-[11px] text-slate-400">긴 회의는 1분 넘게 걸릴 수 있습니다. 다른 화면으로 옮겨도 계속 받으며, 진행 상황은 화면 오른쪽 아래에 표시됩니다. 새로고침하거나 탭을 닫으면 끊깁니다.</p>}
      {job && !active && <p className={`text-[12px] font-medium ${job.phase === "done" ? "text-emerald-600" : "text-rose-500"}`}>{recordingJobText(job)}</p>}
    </Card>
  );
}
