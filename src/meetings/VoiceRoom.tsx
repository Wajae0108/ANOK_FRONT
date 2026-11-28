// 음성 회의방 — 접속 토큰(POST /livekit-token)으로 브라우저가 LiveKit에 직접 접속한다(VITE_LIVEKIT_URL).
// 서버가 발급하는 토큰은 오디오 발행·구독만 허용하므로 카메라·화면 공유는 제공하지 않는다. 토큰 수명은 5분이라 방에 들어가는 순간에만 쓰고,
// 끊겼다 다시 접속할 때는 새 토큰을 받는다(onRejoin). mock 모드(VITE_API_BASE_URL 없음)는 토큰이 가짜라 LiveKit에 접속하지 않고 로컬 음량 감지만 한다.
// 마이크 입력 감도(micGate): 마이크 트랙에 처리기를 붙여 문턱보다 작은 소리는 무음으로 보낸다. 내 타일의 "말하는 중" 표시는 문턱을 넘어 실제로 보낼 때만 켜진다.
import { useEffect, useRef, useState } from "react";
import { ConnectionState, Room, RoomEvent, Track, type LocalAudioTrack, type RoomOptions } from "livekit-client";
import { USE_MOCK } from "../api/config";
import type { MeetingParticipantResponse, MeetingResponse } from "../api/meeting";
import { Avatar } from "../ui/kit";
import ChatView from "./ChatView";
import type { MeetingChat } from "./useMeetingChat";
import { createMicGateProcessor, MIC_CAPTURE_CONSTRAINTS, micErrorText, useMicGatePreview } from "./micGate";
import type { MicGateState } from "./micGateCore";
import { MicSensitivitySettings } from "./MicSensitivity";

const LIVEKIT_URL = (import.meta.env.VITE_LIVEKIT_URL as string | undefined) ?? "";
const PARTICIPANT_IDENTITY_PREFIX = "anok-user:"; // meeting-service의 participantIdentity 규칙(`anok-user:<userId>`)
// 잡음("쉬~") 대응 — 원인 후보를 한 단계씩 바꿔 비교한다. 단계를 넘길 때는 앞 단계 설정을 유지한 채 다음 줄만 바꾼다.
//  1) dtx: false (현재) — DTX가 켜져 있으면 말하지 않는 구간의 전송이 끊기고, 받는 쪽 Chrome이 그 빈 구간을 보내는 쪽 배경 잡음과
//     비슷한 소리(comfort noise)로 채운다. 녹음 서버는 이 구간을 무음으로 처리해 녹음은 깨끗했고, 봇은 무음을 그대로 보내 들리지 않았다.
//     끄면 무음 구간도 계속 전송한다(음성 1인당 초당 수 KB 수준).
//  2) 그래도 남으면 red: false
//  3) 그래도 남으면 audioCaptureDefaults의 noiseSuppression, voiceIsolation
// 라이브러리 기본값(livekit-client 2.22.3): dtx·red는 모노 트랙에서 true, voiceIsolation은 true(여기서 false로 끔).
export const VOICE_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: false,
  dynacast: false,
  audioCaptureDefaults: MIC_CAPTURE_CONSTRAINTS, // echoCancellation·noiseSuppression·autoGainControl 켬, voiceIsolation 끔
  // webAudioMix는 켜지 않는다(다른 사람 소리의 재생 경로가 바뀐다). 입력 감도 처리기에 필요한 AudioContext는 Room이 만들 때 내 마이크 트랙에 넣어 준다.
  publishDefaults: { dtx: false, red: true },
};
const userIdOf = (identity: string) => identity.startsWith(PARTICIPANT_IDENTITY_PREFIX) ? identity.slice(PARTICIPANT_IDENTITY_PREFIX.length) : identity;

function MicIcon({ on }: { on: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><line x1="12" y1="19" x2="12" y2="22" />
      {!on && <line x1="3" y1="3" x2="21" y2="21" />}
    </svg>
  );
}
function CamIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 8l-6 4 6 4V8z" /><rect x="2" y="6" width="14" height="12" rx="2" /><line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="20" y2="18" />
      <circle cx="9" cy="6" r="2" fill="currentColor" /><circle cx="15" cy="12" r="2" fill="currentColor" /><circle cx="7" cy="18" r="2" fill="currentColor" />
    </svg>
  );
}

export default function VoiceRoom({ m, token, myUserId, participants, nameOf, chat, onLeave, onRejoin, onOpenDoc, onUploadDoc }: {
  m: MeetingResponse; token: string; myUserId?: string; participants: MeetingParticipantResponse[];
  nameOf: (id?: string | null) => string; chat: MeetingChat; onLeave: () => void;
  /** 채팅에 공유된 문서를 연다(미리보기 창은 상위 화면이 회의방 위에 띄운다). */
  onOpenDoc: (documentId: string) => void;
  /** 문서 업로드 창을 연다. 업로드가 끝나면 상위가 채팅에 문서 링크를 올린다. */
  onUploadDoc: () => void;
  /** 새 접속 토큰을 받아 token을 바꾼다. 실패하면 사유 문구를 돌려준다. */
  onRejoin: () => Promise<string | null>;
}) {
  const [micOn, setMicOn] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [conn, setConn] = useState<"connecting" | "connected" | "failed">(USE_MOCK ? "connected" : "connecting");
  const [connError, setConnError] = useState<string | null>(null);
  const [rejoining, setRejoining] = useState(false);
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(new Set());
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set());
  const roomRef = useRef<Room | null>(null);
  const audioHost = useRef<HTMLDivElement>(null);
  const [audioSettingsOpen, setAudioSettingsOpen] = useState(false);
  // 입력 감도 게이트 상태(소리 크기·보내는 중 여부). mock 모드는 마이크를 직접 열어 같은 게이트를 돌리고, 실제 회의는 LiveKit 마이크 트랙의 처리기가 알려 준다.
  const previewGate = useMicGatePreview(USE_MOCK && micOn, msgText => { setMicError(msgText); setMicOn(false); });
  const [liveGate, setLiveGate] = useState<MicGateState | null>(null);
  const [gateFailed, setGateFailed] = useState(false);
  const gate = micOn ? (USE_MOCK ? previewGate : liveGate) : null;
  const tiles = participants.filter(p => p.participationStatus === "ACTIVE");

  useEffect(() => {
    if (USE_MOCK) return;
    if (!LIVEKIT_URL) { setConn("failed"); setConnError("VITE_LIVEKIT_URL이 설정되지 않았습니다."); return; }
    setConn("connecting"); setConnError(null);
    const room = new Room(VOICE_ROOM_OPTIONS);
    roomRef.current = room;
    let alive = true;
    const syncOnline = () => setOnlineIds(new Set([room.localParticipant.identity, ...Array.from(room.remoteParticipants.values(), p => p.identity)].map(userIdOf)));
    room
      .on(RoomEvent.ParticipantConnected, syncOnline)
      .on(RoomEvent.ParticipantDisconnected, syncOnline)
      .on(RoomEvent.ActiveSpeakersChanged, speakers => setSpeakingIds(new Set(speakers.map(p => userIdOf(p.identity)))))
      .on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
        if (track.kind !== Track.Kind.Audio) return;
        const el = track.attach();
        el.dataset.identity = participant.identity;
        audioHost.current?.appendChild(el);
      })
      .on(RoomEvent.TrackUnsubscribed, track => { track.detach().forEach(el => el.remove()); })
      .on(RoomEvent.Disconnected, () => {
        if (!alive) return;
        setConn("failed"); setConnError("회의 연결이 끊어졌습니다. 다시 연결할 수 있습니다."); setMicOn(false);
      });
    (async () => {
      try {
        await room.connect(LIVEKIT_URL, token);
        if (!alive) { room.disconnect(); return; }
        syncOnline();
        setConn("connected");
        await room.startAudio(); // 브라우저 자동재생 정책: 사용자 클릭(회의 참가) 직후라 허용된다
      } catch {
        if (!alive) return;
        setConn("failed"); setConnError("회의 서버에 연결할 수 없습니다. 다시 연결해 보세요.");
      }
    })();
    return () => { alive = false; room.removeAllListeners(); room.disconnect(); roomRef.current = null; setLiveGate(null); };
  }, [token]);

  async function toggleMic() {
    setMicError(null);
    const next = !micOn;
    if (USE_MOCK) { setMicOn(next); return; }
    const room = roomRef.current;
    if (!room || room.state !== ConnectionState.Connected) return;
    try { await room.localParticipant.setMicrophoneEnabled(next); setMicOn(next); }
    catch (e) { setMicError(micErrorText(e)); setMicOn(false); return; }
    if (next) await attachMicGate(room);
  }

  // 마이크 트랙에 입력 감도 처리기를 붙인다(트랙당 한 번). 마이크를 껐다 켜도 같은 트랙이라 처리기는 남아 있고,
  // 장치가 바뀌어 트랙이 다시 만들어지면 LiveKit이 처리기의 restart()를 불러 새 장치에 다시 붙는다.
  // 붙이지 못해도(AudioWorklet 미지원 등) 회의는 계속한다 — 그때는 감도 조절 없이 마이크 소리가 그대로 간다.
  async function attachMicGate(room: Room) {
    const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack as LocalAudioTrack | undefined;
    if (!track || track.getProcessor()) return;
    try { await track.setProcessor(createMicGateProcessor(setLiveGate)); setGateFailed(false); }
    catch (e) { console.warn("마이크 입력 감도 처리기를 붙이지 못했습니다.", e); setGateFailed(true); }
  }

  async function rejoin() {
    setRejoining(true);
    const err = await onRejoin();
    setRejoining(false);
    if (err) { setConn("failed"); setConnError(err); }
  }

  return (
    <div className="fixed inset-0 z-[300] bg-slate-900 flex flex-col">
      <div className="shrink-0 flex items-center justify-between px-5 py-3">
        <div>
          <p className="text-[13px] font-bold text-white">{m.title}</p>
          <p className={`text-[11px] ${conn === "failed" ? "text-rose-400" : "text-slate-400"}`}>
            {USE_MOCK ? "mock 모드 — 마이크 음량만 로컬에서 감지합니다(다른 참가자에게 전송되지 않음)"
              : conn === "connecting" ? "회의 서버에 연결 중..."
              : conn === "failed" ? connError
              : "음성 전용 회의 · 연결됨"}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {conn === "failed" && !USE_MOCK && <button disabled={rejoining} onClick={rejoin} className="text-[12px] text-indigo-300 hover:text-white font-semibold disabled:opacity-50">{rejoining ? "연결 중..." : "다시 연결"}</button>}
          <button onClick={onLeave} className="text-[12px] text-slate-300 hover:text-white font-semibold">닫기</button>
        </div>
      </div>
      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 overflow-y-auto px-5 pb-3">
          <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
            {tiles.map(p => {
              const isMe = p.userId === myUserId;
              // 내 타일은 문턱을 넘어 실제로 보내는 동안만 "말하는 중"이다. 감도 처리기가 없으면(붙이지 못함) 서버가 알려 주는 값을 쓴다.
              const isSpeaking = isMe && (USE_MOCK || gate) ? !!gate?.open : speakingIds.has(p.userId);
              const online = USE_MOCK ? isMe : onlineIds.has(p.userId);
              return (
                <div key={p.participantId} className={`aspect-video bg-slate-800 rounded-2xl flex flex-col items-center justify-center gap-2 relative transition-all ${isSpeaking ? "ring-4 ring-emerald-400" : ""} ${online ? "" : "opacity-50"}`}>
                  <Avatar name={nameOf(p.userId)} seed={p.userId} size={56} />
                  <p className="text-[12px] text-slate-200 font-semibold">{nameOf(p.userId)}{isMe && " (나)"}</p>
                  {!online && <span className="absolute top-2 right-2 text-[10px] text-slate-400">미접속</span>}
                  {isMe && !micOn && (
                    <span className="absolute bottom-2 left-2 w-6 h-6 rounded-full bg-rose-500/90 flex items-center justify-center text-white"><MicIcon on={false} /></span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <ChatView m={m} chat={chat} myUserId={myUserId} nameOf={nameOf} variant="panel" onOpenDoc={onOpenDoc}
          header={
            <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <p className="text-[13px] font-bold text-slate-800">채팅</p>
              {m.status === "IN_PROGRESS" && <button onClick={onUploadDoc} className="text-[11px] text-indigo-500 font-semibold hover:text-indigo-700">문서 업로드</button>}
            </div>
          } />
      </div>
      <div className="shrink-0 flex flex-col items-center gap-1.5 py-4 relative">
        {audioSettingsOpen && (
          <div role="dialog" aria-label="오디오 설정" className="absolute bottom-full mb-1 w-[340px] max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-2xl p-4 z-10">
            <div className="flex items-center justify-between mb-3">
              <p className="text-[13px] font-bold text-slate-800">오디오 설정</p>
              <button onClick={() => setAudioSettingsOpen(false)} aria-label="닫기" className="text-slate-300 hover:text-slate-500 text-lg leading-none">×</button>
            </div>
            <MicSensitivitySettings state={gate} />
            {gateFailed && <p className="mt-2 text-[11px] text-amber-600">이 브라우저에서는 입력 감도를 적용하지 못했습니다. 마이크 소리가 그대로 전송됩니다.</p>}
          </div>
        )}
        <div className="flex items-center justify-center gap-3">
          <button disabled={conn !== "connected"} onClick={toggleMic} aria-label={micOn ? "마이크 끄기" : "마이크 켜기"} className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 ${micOn ? "bg-slate-700 text-white hover:bg-slate-600" : "bg-rose-500 text-white hover:bg-rose-600"}`}><MicIcon on={micOn} /></button>
          <button disabled title="음성 전용 회의입니다" className="w-11 h-11 rounded-full flex items-center justify-center bg-slate-700 text-slate-400 opacity-40 cursor-not-allowed"><CamIcon /></button>
          <button onClick={() => setAudioSettingsOpen(o => !o)} aria-label="오디오 설정" aria-expanded={audioSettingsOpen} title="오디오 설정" className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors ${audioSettingsOpen ? "bg-indigo-500 text-white" : "bg-slate-700 text-white hover:bg-slate-600"}`}><SettingsIcon /></button>
          <button onClick={onLeave} className="px-5 h-11 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[13px] font-bold">나가기</button>
        </div>
        {micError && <p className="text-[11px] text-rose-400 font-medium">{micError}</p>}
      </div>
      <div ref={audioHost} className="hidden" />
      <p className="text-center text-[10px] text-slate-500 pb-3">음성 전용 회의입니다. 카메라는 사용할 수 없습니다. 녹음이 하나도 없으면 회의록을 만들 수 없으니 발언할 때는 마이크를 켜 주세요.</p>
    </div>
  );
}
