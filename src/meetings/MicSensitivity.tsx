// 마이크 입력 감도 설정 — 회의 들어가기 전 확인 창(MicCheckModal)과 회의 중 "오디오 설정"이 같은 화면(MicSensitivitySettings)을 쓴다.
// 슬라이더와 같은 막대 위에 지금 마이크 소리 크기를 겹쳐 그린다(디스코드 방식): 실제로 보내는 중이면 초록, 문턱 아래라 막히는 중이면 회색.
import { useState } from "react";
import { Modal } from "../ui/kit";
import { setMicGateSettings, useMicGatePreview, useMicGateSettings } from "./micGate";
import { MIC_GATE_MAX_DB, MIC_GATE_MIN_DB, micGateDbToPercent } from "./micGateCore";
import type { MicGateState } from "./micGateCore";

/** state: 돌고 있는 게이트의 상태. 마이크가 꺼져 있으면 null(막대는 비고 설정만 바꿀 수 있다). */
export function MicSensitivitySettings({ state, idleHint }: { state: MicGateState | null; idleHint?: string }) {
  const s = useMicGateSettings();
  // 자동일 때는 게이트가 계산한 문턱을 보여 준다(조절은 못 한다). 게이트가 없으면 저장된 값을 그린다.
  const shownDb = s.auto ? (state?.thresholdDb ?? s.thresholdDb) : s.thresholdDb;
  const thresholdPct = micGateDbToPercent(shownDb);
  const levelPct = state ? micGateDbToPercent(state.levelDb) : 0;
  const sending = !!state?.open;

  return (
    <div className="space-y-3">
      <label className="flex items-center justify-between gap-3 cursor-pointer">
        <span>
          <span className="block text-[13px] font-semibold text-slate-700">입력 감도 자동 조절</span>
          <span className="block text-[11px] text-slate-400">주변 소음보다 조금 큰 소리부터 보냅니다.</span>
        </span>
        <span className="relative inline-flex shrink-0">
          <input type="checkbox" role="switch" checked={s.auto} onChange={e => setMicGateSettings({ auto: e.target.checked })} className="peer sr-only" />
          <span className="w-10 h-6 rounded-full bg-slate-200 peer-checked:bg-indigo-500 transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-500" />
          <span className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
        </span>
      </label>

      <div>
        <div className="flex items-baseline justify-between mb-1.5">
          <span className="text-[12px] font-semibold text-slate-600">감도</span>
          <span className="text-[11px] text-slate-400 tabular-nums">{Math.round(shownDb)}dB{s.auto && " (자동)"}</span>
        </div>
        <div className="relative h-6">
          {/* 막대: 지금 마이크 소리 크기 */}
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-2.5 rounded-full bg-slate-100 overflow-hidden">
            <div className={`h-full rounded-full transition-[width] duration-75 ${sending ? "bg-emerald-500" : "bg-slate-400"}`} style={{ width: `${levelPct}%` }} />
          </div>
          {/* 문턱 표시(슬라이더 손잡이 자리) */}
          <div className={`absolute top-1/2 w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow pointer-events-none ${s.auto ? "bg-slate-400" : "bg-indigo-500"}`} style={{ left: `${thresholdPct}%` }} />
          {/* 실제 조절은 보이지 않는 range 입력이 맡는다(키보드·스크린리더 지원) */}
          <input type="range" min={MIC_GATE_MIN_DB} max={MIC_GATE_MAX_DB} step={1} value={Math.round(shownDb)} disabled={s.auto}
            onChange={e => setMicGateSettings({ thresholdDb: Number(e.target.value) })}
            aria-label="입력 감도 문턱(dB)" aria-valuetext={`${Math.round(shownDb)}dB`}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed" />
        </div>
        <div className="flex justify-between text-[10px] text-slate-400 mt-1"><span>작은 소리도 보냄</span><span>큰 소리만 보냄</span></div>
      </div>

      <p className="text-[11px] text-slate-500" aria-live="polite">
        {!state ? (idleHint ?? "마이크를 켜면 막대가 움직입니다.")
          : sending ? <><span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1.5" />소리를 보내는 중입니다.</>
          : <><span className="inline-block w-2 h-2 rounded-full bg-slate-400 mr-1.5" />문턱보다 작아 보내지 않습니다.</>}
      </p>
    </div>
  );
}

/** 회의 들어가기 전 마이크 확인. 마이크를 직접 열어 막대만 움직인다 — 어디로도 전송하지 않고, 닫으면 마이크를 놓는다. */
export function MicCheckModal({ onClose }: { onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const state = useMicGatePreview(!error, setError);
  return (
    <Modal compact title="마이크 확인" description="말해 보면서 내 목소리만 초록으로 칠해지도록 맞춰 주세요. 설정은 이 브라우저에 저장되어 다음 회의에도 그대로 쓰입니다." onClose={onClose}>
      <MicSensitivitySettings state={state} idleHint={error ?? "마이크를 여는 중..."} />
      {error && <button onClick={() => setError(null)} className="mt-3 text-[11px] font-semibold text-indigo-500 hover:text-indigo-700">다시 시도</button>}
    </Modal>
  );
}
