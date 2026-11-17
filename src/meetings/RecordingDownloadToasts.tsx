// 원본 녹음 다운로드 진행 표시 — 화면 오른쪽 아래(App의 전역 토스트 자리)에 떠서 화면을 옮겨도 계속 보인다.
// 상태는 recordingDownloads(전역 관리자)가 쥐고, 여기서는 그리기와 취소·닫기만 한다.
import { cancelRecordingDownload, dismissRecordingDownload, formatMegabytes, recordingProgressPercent, useRecordingJobs } from "./recordingDownloads";
import type { RecordingJob } from "./recordingDownloads";

/** 진행 한 줄 문구. 버튼 옆(RecordingDownload)과 토스트가 같은 문구를 쓴다. */
export function recordingJobText(j: RecordingJob): string {
  if (j.phase === "preparing") return "녹음 파일 준비 중";
  if (j.phase === "receiving") {
    const pct = recordingProgressPercent(j);
    return `${formatMegabytes(j.receivedBytes)} 받는 중${pct === null ? "" : ` · 약 ${pct}%`}`;
  }
  if (j.phase === "done") return `'${j.filename ?? "녹음 파일"}' 파일을 내려받았습니다.`;
  return j.error?.text ?? "녹음을 내려받지 못했습니다.";
}

export default function RecordingDownloadToasts() {
  const jobs = useRecordingJobs();
  if (jobs.length === 0) return null;
  return (
    <div className="flex flex-col gap-3" role="status" aria-live="polite">
      {/* key에 nudge를 넣어, 받는 중에 버튼을 다시 누르면 카드가 새로 그려지며 강조 애니메이션이 다시 돈다 */}
      {jobs.map(j => <Toast key={`${j.meetingId}:${j.nudge}`} job={j} />)}
    </div>
  );
}

function Toast({ job }: { job: RecordingJob }) {
  const failed = job.phase === "failed";
  const done = job.phase === "done";
  const active = !failed && !done;
  const pct = recordingProgressPercent(job);
  const accent = failed ? "border-rose-200" : done ? "border-emerald-200" : "border-indigo-100";
  return (
    <div className={`bg-white rounded-2xl border ${accent} shadow-xl shadow-slate-900/10 p-4 ${job.nudge > 0 && active ? "animate-[pulse_0.6s_ease-in-out_2]" : ""}`}>
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${failed ? "bg-rose-50 text-rose-500" : done ? "bg-emerald-50 text-emerald-500" : "bg-indigo-50 text-indigo-500"}`}>
          {active ? <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" /> : failed ? "!" : "✓"}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-bold text-slate-800 truncate">{job.title}</p>
          <p className={`text-[12px] mt-0.5 break-words ${failed ? "text-rose-600" : done ? "text-emerald-600" : "text-slate-500"}`}>{active ? `원본 녹음 · ${recordingJobText(job)}` : recordingJobText(job)}</p>
        </div>
        {active
          ? <button onClick={() => cancelRecordingDownload(job.meetingId)} className="text-[11px] font-semibold text-slate-400 hover:text-rose-500 shrink-0">취소</button>
          : <button onClick={() => dismissRecordingDownload(job.meetingId)} aria-label="닫기" className="text-slate-300 hover:text-slate-500 text-lg leading-none -mt-1">×</button>}
      </div>
      {active && (
        <>
          <div className="mt-3 h-1.5 rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
            {job.phase === "preparing" || pct === null
              ? <div className="h-full w-full bg-indigo-300 animate-pulse" />
              : <div className="h-full bg-indigo-500 transition-[width] duration-200" style={{ width: `${pct}%` }} />}
          </div>
          <p className="mt-2 text-[11px] text-slate-400">다른 화면으로 옮겨도 계속 받습니다. 새로고침하거나 탭을 닫으면 끊깁니다.</p>
        </>
      )}
    </div>
  );
}
