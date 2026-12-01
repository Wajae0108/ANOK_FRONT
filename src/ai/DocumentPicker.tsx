// Anok 문서에서 고르기 — 사용자가 볼 수 있는 Anok 문서(문서 서비스 기존 API) 중 1~3개를 고른다.
// 고른 문서의 id와 화면에 보인 제목을 같은 순서로 돌려준다. 권한 확인과 본문 읽기는 AI 서비스가 작업 중에 사용자 권한으로 한다.
// (anok_프론트_AI결과형식_변경 7절)
import { useEffect, useState } from "react";
import { DOCUMENT_TITLE_MAX, MAX_PICK_DOCUMENTS } from "../api/assistant";
import * as docApi from "../api/document";
import type { DocumentResponse } from "../api/document";
import { errorText } from "../api/errors";
import { ProcessingBadge } from "../documents/shared";
import { Button, Input, Modal } from "../ui/kit";

export interface PickedDocument { documentId: string; title: string }

/** 고른 문서를 요청 칸으로: documentIds·documentTitles(같은 순서, 제목은 200자 이내). */
export const pickedFields = (docs: PickedDocument[]) => docs.length === 0 ? {} : {
  documentIds: docs.map(d => d.documentId),
  documentTitles: docs.map(d => d.title.slice(0, DOCUMENT_TITLE_MAX)),
};

export default function DocumentPicker({ initial = [], exclude = [], onClose, onPick, confirmLabel = "고르기" }: {
  initial?: PickedDocument[];
  /** 고를 수 없게 표시할 문서(예: 권한이 없어 쓰지 못한 문서). */
  exclude?: string[];
  onClose: () => void;
  onPick: (docs: PickedDocument[]) => void;
  confirmLabel?: string;
}) {
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [items, setItems] = useState<DocumentResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedDocument[]>(initial.filter(d => !exclude.includes(d.documentId)));

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null);
    docApi.listDocuments({ status: "ACTIVE", limit: 50, ...(applied ? { q: applied } : {}) })
      .then(p => { if (alive) { setItems(p.items); setLoading(false); } })
      .catch(e => { if (alive) { setError(errorText(e)); setLoading(false); } });
    return () => { alive = false; };
  }, [applied]);

  const full = picked.length >= MAX_PICK_DOCUMENTS;
  function toggle(d: DocumentResponse) {
    setPicked(p => p.some(x => x.documentId === d.documentId)
      ? p.filter(x => x.documentId !== d.documentId)
      : p.length >= MAX_PICK_DOCUMENTS ? p : [...p, { documentId: d.documentId, title: d.title }]);
  }

  return (
    <Modal title="Anok 문서에서 고르기" description={`AI가 근거로 읽을 문서를 1~${MAX_PICK_DOCUMENTS}개 고르세요`} onClose={onClose} width="max-w-lg" compact
      footer={<>
        <Button variant="secondary" onClick={onClose}>취소</Button>
        <Button onClick={() => onPick(picked)} disabled={picked.length === 0}>{confirmLabel} ({picked.length}/{MAX_PICK_DOCUMENTS})</Button>
      </>}>
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); setApplied(query.trim()); }}>
        <Input value={query} onChange={e => setQuery(e.target.value)} placeholder="문서 제목으로 찾기" aria-label="문서 찾기" autoFocus />
        <Button type="submit" variant="secondary" className="shrink-0 whitespace-nowrap">찾기</Button>
      </form>
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map(d => (
            <span key={d.documentId} className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 rounded-full pl-2.5 pr-1.5 py-0.5">
              <span className="max-w-[180px] truncate">{d.title}</span>
              <button onClick={() => setPicked(p => p.filter(x => x.documentId !== d.documentId))} aria-label={`${d.title} 빼기`} className="text-indigo-400 hover:text-indigo-700">✕</button>
            </span>
          ))}
        </div>
      )}
      {full && <p className="text-[11px] text-amber-700">한 번에 {MAX_PICK_DOCUMENTS}개까지 고를 수 있습니다.</p>}
      <div className="max-h-72 overflow-y-auto -mx-1 px-1 space-y-1" aria-busy={loading}>
        {loading && <p className="text-[12px] text-slate-400 py-4 text-center">문서를 불러오는 중...</p>}
        {!loading && error && <p className="text-[12px] text-rose-500 py-4 text-center" role="alert">{error}</p>}
        {!loading && !error && items.length === 0 && <p className="text-[12px] text-slate-400 py-4 text-center">{applied ? "찾는 문서가 없습니다." : "볼 수 있는 문서가 없습니다."}</p>}
        {!loading && !error && items.map(d => {
          const checked = picked.some(x => x.documentId === d.documentId);
          const blocked = exclude.includes(d.documentId);
          const disabled = blocked || (!checked && full);
          return (
            <label key={d.documentId} className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-[13px] transition-colors ${checked ? "border-indigo-300 bg-indigo-50" : "border-slate-100 hover:border-indigo-200"} ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}>
              <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggle(d)} />
              <span className="flex-1 min-w-0">
                <span className="block truncate text-slate-700 font-medium">{d.title}</span>
                {blocked && <span className="block text-[11px] text-rose-500">이번 요청에 쓰지 못한 문서입니다</span>}
              </span>
              <ProcessingBadge status={d.processingStatus} />
            </label>
          );
        })}
      </div>
    </Modal>
  );
}
