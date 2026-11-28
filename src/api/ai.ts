// 회사 AI 설정 관리(관리자) — /api/admin/ai/**.
// ⚠ 게이트웨이에서 삭제된 경로다(프론트_연결_업무지능서비스_API_2026-11-27.md 4장: /api/admin/ai/settings·models·usage). 관리자 콘솔의 'AI 설정' 탭은
//   숨겨 두었고(CompanyAdmin의 ADMIN_TABS), 이 파일은 API가 다시 생길 때를 위해 남겨 둔다. 실제 서버에서는 404 ROUTE_NOT_FOUND가 난다.
// Ask ANOK(대화·질문)은 업무지능 서비스로 옮겨 갔다 → ./assistant.ts. 예전 대화형 API(/api/ai/conversations·models)와 그 스트림 클라이언트는 지웠다.
// 아래 대화 관련 타입은 mock(mockAi.ts)이 아직 쓰고 있어 남겨 둔 것이다.
import { request } from "./http";
import type { Rfc3339, Uuid } from "./types";

export type ConversationScopeType = "PROJECT" | "DOCUMENT" | "MEETING";
export type ConversationStatus = "ACTIVE" | "CLOSED";
export type MessageRole = "USER" | "ASSISTANT";
export type MessagePersistenceStatus = "COMPLETED" | "ABORTED";
export type SourceResourceType = "DOCUMENT" | "MEETING_MINUTES" | "PROJECT";

export interface SourceRef { sourceId: Uuid; resourceType: SourceResourceType; resourceId: Uuid; resourceVersionId?: Uuid | null; label: string }
export interface CompanyAiSettingsResponse {
  aiEnabled: boolean; defaultGenerationProvider: string; defaultGenerationModel: string;
  enabledGenerationModels: { provider: string; model: string }[]; updatedByUserId: Uuid | null; updatedAt: Rfc3339; version: number;
}
export interface AdminGenerationModelsResponse {
  models: { provider: string; model: string; enabledForCompany: boolean; defaultForCompany: boolean; policyStatus: "AVAILABLE" }[];
  registryAsOf: Rfc3339;
}
export interface CompanyAiUsageResponse {
  period: { from: string | null; to: string | null };
  totals: { requestCount: number; inputTokens: number; outputTokens: number; estimatedCost: number };
  breakdown: { key: string; requestCount: number; inputTokens: number; outputTokens: number; estimatedCost: number }[];
  blockedRequestCount: number; failedRequestCount: number;
}

const auth = { auth: "bearer" } as const;

export const getCompanyAiSettings = () => request<CompanyAiSettingsResponse>({ method: "GET", path: "/api/admin/ai/settings", ...auth });
export const updateCompanyAiSettings = (b: { aiEnabled: boolean; defaultGenerationProvider: string; defaultGenerationModel: string; enabledGenerationModels: { provider: string; model: string }[]; version: number }) =>
  request<CompanyAiSettingsResponse>({ method: "PUT", path: "/api/admin/ai/settings", body: b, ...auth });
export const listAdminApprovedModels = (q: { provider?: string } = {}) =>
  request<AdminGenerationModelsResponse>({ method: "GET", path: "/api/admin/ai/models", query: q, ...auth });
export const getCompanyAiUsage = (q: { from?: string; to?: string; groupBy?: "DAY" | "PROVIDER" | "MODEL" | "REQUEST_TYPE" } = {}) =>
  request<CompanyAiUsageResponse>({ method: "GET", path: "/api/admin/ai/usage", query: q, ...auth });
