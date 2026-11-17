// 원본 녹음 합본(MP3) 다운로드 관리자 — 화면이 아니라 앱 전체(모듈 전역)에서 다운로드를 쥔다.
//  · 녹음 받기 버튼은 startRecordingDownload()로 "시작"만 요청한다. 화면을 옮겨 컴포넌트가 사라져도 다운로드는 계속된다.
//  · 취소는 사용자가 "취소"를 눌렀을 때(cancelRecordingDownload)뿐이다. 로그아웃·계정 전환으로도 끊지 않는다.
//  · 같은 회의를 받는 중에 다시 시작하면 새 요청을 보내지 않는다(서버가 429 RECORDING_DOWNLOAD_BUSY로 거절한다) — 진행 표시만 다시 강조한다.
//  · 받는 중에만 beforeunload 경고를 건다(새로고침·탭 닫기는 다운로드를 끊는다).
import { useSyncExternalStore } from "react";
import * as api from "../api/meeting";
import { ApiError } from "../api/errors";
import { saveBlob } from "./download";
import { recordingDownloadError } from "./recordingView";

/** 합본 MP3는 96kbps 고정 → 1초에 12,000바이트. 전체 크기를 서버가 알려 주지 않을 때 진행률을 짐작하는 데 쓴다. */
export const RECORDING_BYTES_PER_SEC = 12_000;

export type RecordingJobPhase = "preparing" | "receiving" | "done" | "failed";
export interface RecordingJob {
  meetingId: string;
  title: string;
  phase: RecordingJobPhase;       // preparing = 첫 데이터가 오기 전(서버가 파일을 만드는 중)
  receivedBytes: number;
  estimatedBytes: number | null;  // 회의 길이 × 12,000. 길이를 모르면 null(진행률 없이 받은 양만 보여 준다)
  filename?: string;
  error?: { code: string; text: string; retry: boolean };
  nudge: number;                  // 받는 중에 버튼을 다시 누른 횟수 — 진행 표시를 다시 강조하는 데 쓴다
}

const isActive = (j: RecordingJob) => j.phase === "preparing" || j.phase === "receiving";
const DONE_AUTO_CLOSE_MS = 8000;
const EMIT_INTERVAL_MS = 150;

let jobs: RecordingJob[] = []; // 바뀔 때마다 새 배열·새 객체로 바꾼다(useSyncExternalStore 스냅샷)
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function emit() { syncUnloadGuard(); listeners.forEach(l => l()); }
function patch(meetingId: string, p: Partial<RecordingJob>) { jobs = jobs.map(j => j.meetingId === meetingId ? { ...j, ...p } : j); emit(); }
function remove(meetingId: string) { jobs = jobs.filter(j => j.meetingId !== meetingId); emit(); }

// 받는 중인 다운로드가 하나라도 있을 때만 떠나기 경고를 건다.
let guarding = false;
function onBeforeUnload(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = ""; }
function syncUnloadGuard() {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  const need = jobs.some(isActive);
  if (need === guarding) return;
  guarding = need;
  if (need) window.addEventListener("beforeunload", onBeforeUnload);
  else window.removeEventListener("beforeunload", onBeforeUnload);
}

/** 진행률(0~100). 대략치라서 다 받기 전에는 99에서 멈춘다. 전체 크기를 짐작할 수 없으면 null. */
export function recordingProgressPercent(j: Pick<RecordingJob, "phase" | "receivedBytes" | "estimatedBytes">): number | null {
  if (j.phase === "done") return 100;
  if (!j.estimatedBytes || j.estimatedBytes <= 0) return null;
  return Math.max(0, Math.min(99, Math.floor((j.receivedBytes / j.estimatedBytes) * 100)));
}

/** "12.3MB" 형식. */
export function formatMegabytes(bytes: number): string { return `${(bytes / (1024 * 1024)).toFixed(1)}MB`; }

/** 회의 시작·종료 시각 → 길이(초). 알 수 없으면 null. */
export function meetingDurationSec(startedAt?: string | null, endedAt?: string | null): number | null {
  if (!startedAt || !endedAt) return null;
  const sec = (Date.parse(endedAt) - Date.parse(startedAt)) / 1000;
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

/**
 * 다운로드를 시작한다. 같은 회의를 이미 받는 중이면 새 요청을 보내지 않고 "already"를 돌려준다.
 * 끝나면 스스로 파일을 저장한다 — 호출한 화면이 그때까지 남아 있을 필요가 없다.
 */
export function startRecordingDownload(o: { meetingId: string; title: string; durationSec?: number | null }): "started" | "already" {
  const existing = jobs.find(j => j.meetingId === o.meetingId);
  if (existing && isActive(existing)) { patch(o.meetingId, { nudge: existing.nudge + 1 }); return "already"; }

  const ac = new AbortController();
  controllers.set(o.meetingId, ac);
  const job: RecordingJob = {
    meetingId: o.meetingId, title: o.title, phase: "preparing", receivedBytes: 0,
    estimatedBytes: o.durationSec && o.durationSec > 0 ? Math.round(o.durationSec * RECORDING_BYTES_PER_SEC) : null, nudge: 0,
  };
  jobs = [...jobs.filter(j => j.meetingId !== o.meetingId), job];
  emit();
  void run(o.meetingId, ac);
  return "started";
}

async function run(meetingId: string, ac: AbortController) {
  const mine = () => controllers.get(meetingId) === ac; // 취소 뒤 같은 회의를 다시 시작했으면 옛 작업은 상태를 건드리지 않는다
  let lastEmit = 0;
  try {
    const r = await api.downloadRecording(meetingId, ac.signal, received => {
      if (!mine() || ac.signal.aborted) return;
      const now = Date.now();
      if (lastEmit !== 0 && now - lastEmit < EMIT_INTERVAL_MS) return; // 조각마다 화면을 다시 그리지 않는다
      lastEmit = now;
      patch(meetingId, { phase: "receiving", receivedBytes: received });
    });
    if (!mine() || ac.signal.aborted) return;
    saveBlob(r.blob, r.filename); // 저장 뒤 URL.revokeObjectURL로 메모리를 푼다(saveBlob 안)
    controllers.delete(meetingId);
    patch(meetingId, { phase: "done", receivedBytes: r.blob.size, filename: r.filename });
    setTimeout(() => { if (jobs.some(j => j.meetingId === meetingId && j.phase === "done")) remove(meetingId); }, DONE_AUTO_CLOSE_MS);
  } catch (e) {
    if (!mine()) return;
    controllers.delete(meetingId);
    if (ac.signal.aborted) { remove(meetingId); return; }
    const err = e instanceof ApiError ? e : { status: 0, errorCode: "NETWORK_ERROR" };
    patch(meetingId, { phase: "failed", error: { code: err.errorCode, ...recordingDownloadError(err) } });
  }
}

/** 사용자가 "취소"를 눌렀을 때만 부른다. */
export function cancelRecordingDownload(meetingId: string): void {
  const ac = controllers.get(meetingId);
  if (!ac) return;
  controllers.delete(meetingId);
  ac.abort();
  remove(meetingId);
}

/** 받던 것을 모두 끊고 표시를 지운다. 앱에서는 부르지 않는다(로그아웃해도 다운로드는 계속된다) — 테스트 초기화용. */
export function cancelAllRecordingDownloads(): void {
  const all = [...controllers.values()];
  controllers.clear();
  all.forEach(ac => ac.abort());
  if (jobs.length === 0) return;
  jobs = [];
  emit();
}

/** 끝났거나 실패한 표시를 닫는다. 받는 중인 것은 닫지 않는다(취소로만 끝낸다). */
export function dismissRecordingDownload(meetingId: string): void {
  const j = jobs.find(x => x.meetingId === meetingId);
  if (j && !isActive(j)) remove(meetingId);
}

export function getRecordingJobs(): RecordingJob[] { return jobs; }
export function subscribeRecordingJobs(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

export function useRecordingJobs(): RecordingJob[] { return useSyncExternalStore(subscribeRecordingJobs, getRecordingJobs, getRecordingJobs); }
export function useRecordingJob(meetingId: string): RecordingJob | null { return useRecordingJobs().find(j => j.meetingId === meetingId) ?? null; }
export { isActive as isRecordingJobActive };
