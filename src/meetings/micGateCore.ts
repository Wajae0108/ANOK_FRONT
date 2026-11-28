// 마이크 입력 감도(노이즈 게이트)의 계산 부분 — 브라우저 API를 쓰지 않는 순수 코드라 AudioWorklet(micGate.worklet.ts)과 테스트가 같이 쓴다.
//  · 소리 크기(RMS, dB)가 문턱보다 작으면 출력을 0으로 만들고, 넘을 때만 그대로 내보낸다.
//  · 문턱을 넘으면 바로 열고, 작아진 뒤에도 0.3초 더 열어 둔다(말끝이 잘리지 않게).
//  · 열고 닫을 때는 10~20ms 동안 서서히 바꾼다 — 갑자기 끊으면 "딱" 소리가 난다.
//  · 자동 모드: 최근 5초에서 가장 조용했던 0.1초 구간을 주변 소음으로 보고, 그보다 10dB 큰 값을 문턱으로 쓴다.

export const MIC_GATE_MIN_DB = -100;
export const MIC_GATE_MAX_DB = 0;
export const MIC_GATE_DEFAULT_DB = -50;

export const MIC_GATE_HOLD_SEC = 0.3;        // 문턱 아래로 내려간 뒤 더 열어 두는 시간
export const MIC_GATE_OPEN_FADE_SEC = 0.01;  // 열 때 0 → 1
export const MIC_GATE_CLOSE_FADE_SEC = 0.02; // 닫을 때 1 → 0

const AUTO_WINDOW_SEC = 0.1;   // 주변 소음을 재는 한 구간
const AUTO_HISTORY = 50;       // 구간 50개 = 최근 5초
const AUTO_MARGIN_DB = 10;     // 주변 소음보다 이만큼 커야 보낸다
// 자동 문턱이 너무 낮으면 소음 억제 뒤에 남는 잔소리가 새고, 너무 높으면 쉬지 않고 말할 때 작은 말소리가 잘린다.
export const MIC_GATE_AUTO_MIN_DB = -70;
export const MIC_GATE_AUTO_MAX_DB = -30;
// 이보다 조용한 구간은 마이크가 꺼져 있는 것(완전 무음)으로 보고 주변 소음 계산에서 뺀다.
const AUTO_IGNORE_BELOW_DB = -95;

export interface MicGateSettings { auto: boolean; thresholdDb: number }
export const MIC_GATE_DEFAULTS: MicGateSettings = { auto: true, thresholdDb: MIC_GATE_DEFAULT_DB };
/** 게이트가 화면에 알리는 값. levelDb = 지금 마이크 소리 크기, open = 실제로 보내는 중, thresholdDb = 지금 쓰는 문턱(자동이면 계산된 값). */
export interface MicGateState { levelDb: number; open: boolean; thresholdDb: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 저장된 값·입력 값을 믿을 수 있는 설정으로 고친다(범위 밖·형식 오류는 기본값). */
export function sanitizeMicGateSettings(v: unknown): MicGateSettings {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof MicGateSettings, unknown>>;
  const db = typeof o.thresholdDb === "number" && Number.isFinite(o.thresholdDb) ? Math.round(clamp(o.thresholdDb, MIC_GATE_MIN_DB, MIC_GATE_MAX_DB)) : MIC_GATE_DEFAULT_DB;
  return { auto: typeof o.auto === "boolean" ? o.auto : MIC_GATE_DEFAULTS.auto, thresholdDb: db };
}

/** 평균 제곱값 → dB(1.0 = 0dB). 무음은 -100dB로 자른다. */
export function meanSquareToDb(ms: number): number {
  return ms > 0 ? Math.max(MIC_GATE_MIN_DB, 10 * Math.log10(ms)) : MIC_GATE_MIN_DB;
}

/** dB → 막대 위 위치(0~100%). 슬라이더와 마이크 막대가 같은 눈금을 쓴다. */
export function micGateDbToPercent(db: number): number {
  return ((clamp(db, MIC_GATE_MIN_DB, MIC_GATE_MAX_DB) - MIC_GATE_MIN_DB) / (MIC_GATE_MAX_DB - MIC_GATE_MIN_DB)) * 100;
}

export class MicGateCore {
  levelDb = MIC_GATE_MIN_DB;
  open = false;
  thresholdDb = MIC_GATE_DEFAULT_DB;

  private settings: MicGateSettings = MIC_GATE_DEFAULTS;
  private gain = 0;          // 지금 곱하고 있는 값(0 = 막힘, 1 = 그대로)
  private holdLeft = 0;      // 더 열어 둘 샘플 수
  private winSum = 0;        // 자동 모드: 지금 구간의 제곱합
  private winCount = 0;
  private history: number[] = []; // 자동 모드: 최근 구간들의 크기(dB)

  constructor(private readonly sampleRate: number) {}

  configure(s: MicGateSettings): void {
    this.settings = sanitizeMicGateSettings(s);
    this.thresholdDb = this.currentThreshold();
  }

  /** 마이크 장치가 바뀌면 이전 장치의 주변 소음 기록은 맞지 않으므로 버린다. */
  resetNoiseFloor(): void { this.history = []; this.winSum = 0; this.winCount = 0; this.thresholdDb = this.currentThreshold(); }

  private currentThreshold(): number {
    if (!this.settings.auto) return this.settings.thresholdDb;
    if (this.history.length === 0) return MIC_GATE_DEFAULT_DB;
    return clamp(Math.min(...this.history) + AUTO_MARGIN_DB, MIC_GATE_AUTO_MIN_DB, MIC_GATE_AUTO_MAX_DB);
  }

  /** 한 블록(보통 128샘플)을 처리한다. inputs가 비어 있으면(마이크 없음) 무음으로 본다. 채널이 여럿이면 같은 게인을 곱한다. */
  process(inputs: Float32Array[], outputs: Float32Array[]): void {
    const n = outputs[0]?.length ?? inputs[0]?.length ?? 0;
    if (n === 0) return;

    // 1) 소리 크기
    let sum = 0;
    for (const ch of inputs) for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
    const ms = inputs.length > 0 ? sum / (inputs.length * n) : 0;
    this.levelDb = meanSquareToDb(ms);

    // 2) 자동 모드의 주변 소음(수동 모드에서도 계속 재 둔다 — 자동으로 바꾸면 바로 쓸 수 있게)
    this.winSum += ms * n; this.winCount += n;
    if (this.winCount >= this.sampleRate * AUTO_WINDOW_SEC) {
      const db = meanSquareToDb(this.winSum / this.winCount);
      if (db > AUTO_IGNORE_BELOW_DB) { this.history.push(db); if (this.history.length > AUTO_HISTORY) this.history.shift(); }
      this.winSum = 0; this.winCount = 0;
    }
    this.thresholdDb = this.currentThreshold();

    // 3) 열림·닫힘: 넘으면 바로 열고, 내려간 뒤에는 hold 시간만큼 더 연다
    if (this.levelDb >= this.thresholdDb) this.holdLeft = Math.round(this.sampleRate * MIC_GATE_HOLD_SEC);
    else this.holdLeft = Math.max(0, this.holdLeft - n);
    this.open = this.holdLeft > 0;

    // 4) 게인을 서서히 바꿔 곱한다
    const up = 1 / (this.sampleRate * MIC_GATE_OPEN_FADE_SEC);
    const down = 1 / (this.sampleRate * MIC_GATE_CLOSE_FADE_SEC);
    let g = this.gain;
    for (let i = 0; i < n; i++) {
      g = this.open ? Math.min(1, g + up) : Math.max(0, g - down);
      for (let c = 0; c < outputs.length; c++) {
        const src = inputs[Math.min(c, inputs.length - 1)];
        outputs[c][i] = src ? src[i] * g : 0;
      }
    }
    this.gain = g;
  }
}
