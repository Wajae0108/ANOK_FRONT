// 마이크 입력 감도(디스코드의 "입력 감도") — 브라우저 쪽 연결. 계산은 micGateCore, 오디오 스레드 코드는 micGate.worklet.ts.
//  · 설정(자동 여부·문턱)은 localStorage에 저장해 다음 회의에도 그대로 쓴다. 바꾸면 돌고 있는 게이트에 바로 반영된다.
//  · MicGate: 마이크 트랙 → AudioWorklet(문턱 아래면 0) → 새 트랙(processedTrack). 소리 크기·열림 여부를 화면에 알린다.
//  · createMicGateProcessor: LiveKit LocalAudioTrack.setProcessor()에 넘기는 처리기. 다른 사람에게는 processedTrack이 간다.
//    track.mute()로 끄고 켜지 않는다 — 그러면 다른 참가자 화면에서 마이크 꺼짐 아이콘이 깜빡인다. 트랙은 계속 살아 있고 소리만 0이 된다.
//  · useMicGatePreview: LiveKit 없이(입장 전 확인, mock 모드) 마이크를 직접 열어 같은 게이트를 돌린다. 어디로도 전송하지 않는다.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { AudioProcessorOptions, Track, TrackProcessor } from "livekit-client";
import { MIC_GATE_DEFAULTS, sanitizeMicGateSettings } from "./micGateCore";
import type { MicGateSettings, MicGateState } from "./micGateCore";

// ── 설정 저장 ─────────────────────────────────────────────────────
const STORAGE_KEY = "anok.micGate.v1";
let settings: MicGateSettings | null = null; // 처음 읽을 때 localStorage에서 채운다
const settingsListeners = new Set<() => void>();

export function getMicGateSettings(): MicGateSettings {
  if (!settings) {
    let raw: unknown = null;
    try { raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"); } catch { /* 저장소를 못 쓰거나 값이 깨졌으면 기본값 */ }
    settings = raw ? sanitizeMicGateSettings(raw) : MIC_GATE_DEFAULTS;
  }
  return settings;
}
export function setMicGateSettings(patch: Partial<MicGateSettings>): void {
  settings = sanitizeMicGateSettings({ ...getMicGateSettings(), ...patch });
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* 저장 실패해도 이번 회의에는 적용된다 */ }
  settingsListeners.forEach(l => l());
}
function subscribeMicGateSettings(l: () => void): () => void { settingsListeners.add(l); return () => { settingsListeners.delete(l); }; }
export function useMicGateSettings(): MicGateSettings { return useSyncExternalStore(subscribeMicGateSettings, getMicGateSettings, getMicGateSettings); }

// ── 게이트 ────────────────────────────────────────────────────────
// 회의방(LiveKit 캡처 기본값)과 입장 전 확인이 같은 조건으로 마이크를 열어야 막대가 실제 전송 음량과 맞는다.
export const MIC_CAPTURE_CONSTRAINTS = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, voiceIsolation: false };

const workletReady = new WeakMap<BaseAudioContext, Promise<void>>();
function ensureWorklet(ctx: AudioContext): Promise<void> {
  let p = workletReady.get(ctx);
  if (!p) {
    if (!ctx.audioWorklet) return Promise.reject(new Error("이 브라우저는 AudioWorklet을 지원하지 않습니다."));
    // `?worker&url`: Vite가 워클릿 파일을 따로 묶어 그 주소를 돌려준다. 브라우저에서만 실행되도록 여기서 불러온다.
    p = import("./micGate.worklet.ts?worker&url").then(m => ctx.audioWorklet.addModule(m.default));
    workletReady.set(ctx, p);
    p.catch(() => workletReady.delete(ctx)); // 실패는 기억하지 않는다 — 다음에 다시 시도한다
  }
  return p;
}

export class MicGate {
  private source: MediaStreamAudioSourceNode | null = null;
  private readonly node: AudioWorkletNode;
  private readonly dest: MediaStreamAudioDestinationNode;
  private readonly unsubscribe: () => void;

  /** 게이트를 거친 트랙. 문턱 아래일 때는 무음이 흐른다(트랙은 끊기지 않는다). */
  readonly processedTrack: MediaStreamTrack;

  private constructor(private readonly ctx: AudioContext, onState: (s: MicGateState) => void) {
    // 모노로 고정한다 — 스테레오 트랙이 되면 LiveKit이 모노 음성용 설정(dtx·red)을 다르게 잡는다.
    this.node = new AudioWorkletNode(ctx, "anok-mic-gate", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
    this.dest = ctx.createMediaStreamDestination();
    this.dest.channelCount = 1;
    this.node.connect(this.dest); // 스피커(ctx.destination)에는 연결하지 않는다 — 내 목소리가 되먹임되지 않게
    this.processedTrack = this.dest.stream.getAudioTracks()[0];
    this.node.port.onmessage = e => onState(e.data as MicGateState);
    const push = () => this.node.port.postMessage({ type: "config", settings: getMicGateSettings() });
    push();
    this.unsubscribe = subscribeMicGateSettings(push);
  }

  static async create(ctx: AudioContext, track: MediaStreamTrack, onState: (s: MicGateState) => void): Promise<MicGate> {
    await ensureWorklet(ctx);
    if (ctx.state === "suspended") void ctx.resume().catch(() => { /* 사용자 동작 뒤에 다시 풀린다 */ });
    const gate = new MicGate(ctx, onState);
    gate.setTrack(track);
    return gate;
  }

  /** 마이크 장치가 바뀌었을 때: 같은 게이트에 새 트랙을 붙인다(processedTrack은 그대로라 전송은 끊기지 않는다). */
  setTrack(track: MediaStreamTrack): void {
    const hadSource = !!this.source;
    this.source?.disconnect();
    this.source = this.ctx.createMediaStreamSource(new MediaStream([track]));
    this.source.connect(this.node);
    if (hadSource) this.node.port.postMessage({ type: "reset" }); // 새 장치는 주변 소음이 다르다
  }

  destroy(): void {
    this.unsubscribe();
    this.node.port.onmessage = null;
    this.source?.disconnect(); this.source = null;
    this.node.disconnect();
    this.processedTrack.stop();
  }
}

/** LiveKit 마이크 트랙용 처리기. 트랙에 AudioContext가 있어야 한다(Room이 만들 때 localParticipant에 넣어 준다). */
export function createMicGateProcessor(onState: (s: MicGateState | null) => void): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let gate: MicGate | null = null;
  const processor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: "anok-mic-gate",
    async init(opts) {
      gate = await MicGate.create(opts.audioContext, opts.track, onState);
      processor.processedTrack = gate.processedTrack;
    },
    // 마이크 장치 변경·트랙 재시작: LiveKit이 새 MediaStreamTrack으로 부른다(여기서는 audioContext를 다시 주지 않는다).
    async restart(opts) {
      if (gate) gate.setTrack(opts.track);
      else await processor.init(opts);
    },
    async destroy() {
      gate?.destroy(); gate = null;
      processor.processedTrack = undefined;
      onState(null);
    },
  };
  return processor;
}

function micErrorText(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  return name === "NotAllowedError" ? "마이크 권한이 거부되었습니다." : name === "NotFoundError" ? "사용 가능한 마이크 장치가 없습니다." : "마이크에 연결할 수 없습니다.";
}
export { micErrorText };

/** 마이크를 직접 열어 게이트를 돌리고 상태만 돌려준다(전송 없음). active가 false가 되면 마이크를 놓는다. */
export function useMicGatePreview(active: boolean, onError: (msg: string) => void): MicGateState | null {
  const [state, setState] = useState<MicGateState | null>(null);
  useEffect(() => {
    if (!active) { setState(null); return; }
    let alive = true;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let gate: MicGate | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CAPTURE_CONSTRAINTS as MediaTrackConstraints });
        if (!alive) { stream.getTracks().forEach(t => t.stop()); return; }
        ctx = new AudioContext();
        const g = await MicGate.create(ctx, stream.getAudioTracks()[0], s => { if (alive) setState(s); });
        if (!alive) { g.destroy(); return; }
        gate = g;
      } catch (e) {
        if (alive) onError(micErrorText(e));
      }
    })();
    return () => {
      alive = false;
      gate?.destroy();
      stream?.getTracks().forEach(t => t.stop());
      if (ctx && ctx.state !== "closed") void ctx.close();
      setState(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  return state;
}
