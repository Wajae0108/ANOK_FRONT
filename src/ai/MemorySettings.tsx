// 설정 'AI 기억' — 나 / 이 프로젝트 / 회사 묶음으로 기억을 보고, 더하고, 고치고, 지운다. 승인 대기와 켜기·끄기도 여기서.
// (anok_프론트_AI결과형식_변경 11-2절, anok_AI_메모리_설계.md)
import { useEffect, useState } from "react";
import * as asst from "../api/assistant";
import type { MemoryItem, MemoryKind, MemoryOverview, MemoryScope } from "../api/assistant";
import { aiErrorText } from "../api/errors";
import { Badge, Button, Drawer, Select, Spinner, Textarea } from "../ui/kit";

const KINDS = Object.keys(asst.MEMORY_KIND_LABEL) as MemoryKind[];
const scopeLabel = (s: string) => asst.MEMORY_SCOPE_LABEL[s as MemoryScope] ?? s;
const kindLabel = (k: string) => asst.MEMORY_KIND_LABEL[k as MemoryKind] ?? k;

export default function MemorySettings({ projectId, projectName, onClose, onPendingCount }: {
  projectId?: string; projectName?: string; onClose: () => void;
  /** 승인 대기 수가 바뀌면 알린다(배지). */
  onPendingCount?: (n: number) => void;
}) {
  const [data, setData] = useState<MemoryOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true); setLoadError(null);
    asst.getMemory(projectId ? { projectId } : {})
      .then(d => { if (alive) { setData(d); setLoading(false); onPendingCount?.(d.pending?.length ?? 0); } })
      .catch(e => { if (alive) { setLoadError(aiErrorText(e)); setLoading(false); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, tick]);
  const reload = () => setTick(t => t + 1);

  /** 호출하고 다시 읽는다. 오류는 서버 message를 그대로 보여 준다. */
  async function act(fn: () => Promise<unknown>, okText?: string) {
    setNote(null);
    try { await fn(); if (okText) setNote({ tone: "ok", text: okText }); reload(); return true; }
    catch (e) { setNote({ tone: "err", text: aiErrorText(e) }); return false; }
  }

  const maxChars = data?.limits?.itemMaxChars ?? asst.MEMORY_ITEM_MAX_CHARS;
  const s = data?.settings;

  return (
    // Drawer는 flex 행에 도킹되는 패널이라, Ask ANOK 위에 오른쪽 겹침 패널로 띄운다(바깥을 누르면 닫힘).
    <div className="fixed inset-0 z-[150] flex justify-end bg-black/20" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <Drawer title="AI 기억" onClose={onClose} width={480}>
      <div className="space-y-5 px-5 py-4">
        <p className="text-[12px] text-slate-500 leading-relaxed">
          AI가 선호·용어·양식을 기억해 다음 요청부터 알아서 따릅니다. 수치·날짜 같은 사실은 기억하지 않습니다.
          채팅에 “앞으로 답은 개조식으로 해 줘, 기억해”처럼 말해도 기억합니다.
        </p>
        {loading && !data && <Spinner text="기억을 불러오는 중..." />}
        {loadError && <p className="text-[12px] text-rose-500" role="alert">{loadError}</p>}
        {note && <p className={`text-[12px] rounded-lg px-3 py-2 ${note.tone === "ok" ? "text-emerald-700 bg-emerald-50" : "text-rose-600 bg-rose-50"}`} role={note.tone === "err" ? "alert" : "status"}>{note.text}</p>}

        {data && s && (
          <>
            <section className="space-y-2">
              <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">켜기·끄기</h3>
              <Toggle label="AI 기억 사용" checked={s.enabled} onChange={v => void act(() => asst.updateMemorySettings({ enabled: v }))} />
              <Toggle label="대화에서 기억할 것을 알아서 찾기" hint="‘이것도 기억할까요?’로 먼저 물어봅니다" checked={s.inferEnabled} disabled={!s.enabled}
                onChange={v => void act(() => asst.updateMemorySettings({ inferEnabled: v }))} />
              {data.canManage.company && (
                <Toggle label="회사 기억 사용" hint="회사 관리자만 바꿀 수 있습니다" checked={s.companyEnabled}
                  onChange={v => void act(() => asst.updateMemorySettings({ companyEnabled: v }))} />
              )}
            </section>

            {data.pending.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-wide flex items-center gap-2">승인 대기 <Badge tone="amber">{data.pending.length}</Badge></h3>
                {data.pending.map(m => (
                  <div key={m.itemId} className="border border-amber-100 bg-amber-50/50 rounded-xl px-3 py-2 space-y-1.5">
                    <p className="text-[11px] text-slate-400">{scopeLabel(m.scope)} · {kindLabel(m.kind)}</p>
                    <p className="text-[13px] text-slate-700">{m.text}</p>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void act(() => asst.acceptMemory(m.itemId), "승인했습니다.")}>승인</Button>
                      <Button size="sm" variant="secondary" onClick={() => void act(() => asst.rejectMemory(m.itemId), "거절했습니다.")}>거절</Button>
                    </div>
                  </div>
                ))}
              </section>
            )}

            <MemoryGroup title="나" items={data.items.user} maxChars={maxChars} act={act} />
            {projectId && <MemoryGroup title={projectName ? `이 프로젝트 · ${projectName}` : "이 프로젝트"} items={data.items.project} maxChars={maxChars} act={act} />}
            <MemoryGroup title="회사" items={data.items.company} maxChars={maxChars} act={act} canEnforce={data.canManage.company} />

            <AddMemory projectId={projectId} canEnforce={data.canManage.company} maxChars={maxChars} disabled={!s.enabled}
              onAdd={async b => {
                setNote(null);
                try {
                  const r = await asst.addMemory(b);
                  setNote({ tone: "ok", text: r.status === "PROPOSED" ? (r.message || "관리자가 승인하면 적용됩니다.") : "기억했습니다." });
                  reload();
                  return true;
                } catch (e) { setNote({ tone: "err", text: aiErrorText(e) }); return false; }
              }} />
          </>
        )}
      </div>
    </Drawer>
    </div>
  );
}

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={`flex items-start gap-2.5 text-[13px] ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span><span className="text-slate-700">{label}</span>{hint && <span className="block text-[11px] text-slate-400">{hint}</span>}</span>
    </label>
  );
}

function MemoryGroup({ title, items, maxChars, act, canEnforce = false }: {
  title: string; items: MemoryItem[]; maxChars: number; canEnforce?: boolean;
  act: (fn: () => Promise<unknown>, okText?: string) => Promise<boolean>;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">{title} <span className="font-normal normal-case">{items.length}개</span></h3>
      {items.length === 0 && <p className="text-[12px] text-slate-400">아직 기억한 것이 없습니다.</p>}
      {items.map(m => <MemoryRow key={m.itemId} m={m} maxChars={maxChars} act={act} canEnforce={canEnforce} />)}
    </section>
  );
}

function MemoryRow({ m, maxChars, act, canEnforce }: { m: MemoryItem; maxChars: number; canEnforce: boolean; act: (fn: () => Promise<unknown>, okText?: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);
  const [kind, setKind] = useState<MemoryKind>(m.kind);
  const pendingMine = m.status === "PROPOSED" && m.mine;
  return (
    <div className="border border-slate-100 rounded-xl px-3 py-2 space-y-1.5">
      <div className="flex items-center gap-1.5 flex-wrap">
        <Badge>{kindLabel(m.kind)}</Badge>
        {m.enforced && <Badge tone="violet">꼭 지킬 것</Badge>}
        {pendingMine && <Badge tone="amber">승인 대기 중</Badge>}
      </div>
      {editing ? (
        <div className="space-y-1.5">
          <Select value={kind} onChange={e => setKind(e.target.value as MemoryKind)} aria-label="종류">
            {KINDS.map(k => <option key={k} value={k}>{kindLabel(k)}</option>)}
          </Select>
          <Textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={maxChars} aria-label="기억 내용" />
          <p className="text-[10px] text-slate-400 text-right">{text.length}/{maxChars}</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={!text.trim()} onClick={() => void act(() => asst.updateMemory(m.itemId, { text: text.trim(), kind }), "고쳤습니다.").then(ok => ok && setEditing(false))}>저장</Button>
            <Button size="sm" variant="secondary" onClick={() => { setEditing(false); setText(m.text); setKind(m.kind); }}>취소</Button>
          </div>
        </div>
      ) : <p className="text-[13px] text-slate-700 whitespace-pre-wrap break-words">{m.text}</p>}
      {!editing && (m.canManage || pendingMine) && (
        <div className="flex items-center gap-3 text-[11px] font-semibold">
          {m.canManage && !pendingMine && <button onClick={() => setEditing(true)} className="text-indigo-500 hover:text-indigo-700">고치기</button>}
          {m.canManage && canEnforce && m.scope === "COMPANY" && !pendingMine && (
            <button onClick={() => void act(() => asst.updateMemory(m.itemId, { enforced: !m.enforced }))} className="text-violet-500 hover:text-violet-700">{m.enforced ? "꼭 지킬 것 해제" : "꼭 지킬 것으로"}</button>
          )}
          <button onClick={() => void act(() => asst.deleteMemory(m.itemId), pendingMine ? "거둬들였습니다." : "지웠습니다.")} className="text-rose-500 hover:text-rose-700">{pendingMine ? "거둬들이기" : "지우기"}</button>
        </div>
      )}
    </div>
  );
}

function AddMemory({ projectId, canEnforce, maxChars, disabled, onAdd }: {
  projectId?: string; canEnforce: boolean; maxChars: number; disabled: boolean;
  onAdd: (b: { scope: MemoryScope; kind: MemoryKind; text: string; projectId?: string; enforced?: boolean }) => Promise<boolean>;
}) {
  const [scope, setScope] = useState<MemoryScope>("USER");
  const [kind, setKind] = useState<MemoryKind>("PREFERENCE");
  const [text, setText] = useState("");
  const [enforced, setEnforced] = useState(false);
  const [working, setWorking] = useState(false);
  const scopes: MemoryScope[] = projectId ? ["USER", "PROJECT", "COMPANY"] : ["USER", "COMPANY"];
  async function submit() {
    if (!text.trim() || working) return;
    setWorking(true);
    const ok = await onAdd({ scope, kind, text: text.trim(), ...(scope === "PROJECT" && projectId ? { projectId } : {}), ...(scope === "COMPANY" && canEnforce && enforced ? { enforced: true } : {}) });
    setWorking(false);
    if (ok) { setText(""); setEnforced(false); }
  }
  return (
    <section className="space-y-2 border-t border-slate-100 pt-4">
      <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">새로 기억하기</h3>
      <div className="flex gap-2">
        <Select value={scope} onChange={e => setScope(e.target.value as MemoryScope)} aria-label="범위" disabled={disabled}>
          {scopes.map(s => <option key={s} value={s}>{scopeLabel(s)}</option>)}
        </Select>
        <Select value={kind} onChange={e => setKind(e.target.value as MemoryKind)} aria-label="종류" disabled={disabled}>
          {KINDS.map(k => <option key={k} value={k}>{kindLabel(k)}</option>)}
        </Select>
      </div>
      <Textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={maxChars} disabled={disabled}
        placeholder="예: 보고서는 개조식으로, 날짜는 YYYY.MM.DD로" aria-label="기억할 내용" />
      <div className="flex items-center gap-3">
        {scope === "COMPANY" && canEnforce && (
          <label className="flex items-center gap-1.5 text-[12px] text-slate-600"><input type="checkbox" checked={enforced} onChange={e => setEnforced(e.target.checked)} />꼭 지킬 것</label>
        )}
        <span className="ml-auto text-[10px] text-slate-400">{text.length}/{maxChars}</span>
        <Button size="sm" disabled={disabled || working || !text.trim()} onClick={() => void submit()}>{working ? "저장하는 중..." : "기억하기"}</Button>
      </div>
      {scope !== "USER" && <p className="text-[11px] text-slate-400">권한이 없으면 승인 요청으로 올라가고, 관리자가 승인하면 적용됩니다.</p>}
    </section>
  );
}
