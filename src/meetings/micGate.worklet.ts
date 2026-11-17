// 마이크 입력 감도 AudioWorklet — 오디오 스레드에서 돈다. 계산은 micGateCore가 하고, 여기서는 연결만 한다.
// micGate.ts가 `?worker&url`로 이 파일의 주소를 받아 audioContext.audioWorklet.addModule()에 넘긴다.
import { MicGateCore, sanitizeMicGateSettings } from "./micGateCore";
import type { MicGateState } from "./micGateCore";

// AudioWorkletGlobalScope 전역(TS의 DOM lib에는 없다)
declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort; }
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const REPORT_SEC = 0.05; // 화면(막대)에 알리는 간격

class MicGateProcessor extends AudioWorkletProcessor {
  private core = new MicGateCore(sampleRate);
  private sinceReport = 0;
  private peakDb = -100; // 알림 간격 동안 가장 컸던 값 — 막대가 순간 소리를 놓치지 않게

  constructor() {
    super();
    this.port.onmessage = e => {
      if (e.data?.type === "config") this.core.configure(sanitizeMicGateSettings(e.data.settings));
      else if (e.data?.type === "reset") this.core.resetNoiseFloor();
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    this.core.process(inputs[0] ?? [], out);
    if (this.core.levelDb > this.peakDb) this.peakDb = this.core.levelDb;
    this.sinceReport += out[0].length;
    if (this.sinceReport >= sampleRate * REPORT_SEC) {
      const state: MicGateState = { levelDb: this.peakDb, open: this.core.open, thresholdDb: this.core.thresholdDb };
      this.port.postMessage(state);
      this.sinceReport = 0; this.peakDb = -100;
    }
    return true;
  }
}

registerProcessor("anok-mic-gate", MicGateProcessor);
