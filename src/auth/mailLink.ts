// 메일로 받은 링크(이메일 인증·직원 초대·비밀번호 재설정)로 들어온 경우를 읽는다.
// 서버가 보내는 메일 링크는 `/auth/verify-email?token=…` 같은 주소지만, 이 앱은 주소로 화면을 나누지 않고 코드 입력칸으로 받는다.
// 그래서 주소의 경로로 어느 화면인지 고르고, token 값을 그 화면의 코드 칸에 미리 넣어 준다. 코드는 한 번 쓰는 비밀값이라 읽은 뒤 주소창에서 지운다.
export type MailLinkMode = "verify" | "accept" | "reset";
export interface MailLink { mode: MailLinkMode; token: string }

const PATHS: Record<string, MailLinkMode> = {
  "/auth/verify-email": "verify",
  "/auth/invitations/accept": "accept",
  "/auth/reset-password": "reset",
};

/** pathname·search로 메일 링크인지 판별한다. 메일 링크가 아니거나 token이 없으면 null. */
export function parseMailLink(pathname: string, search: string): MailLink | null {
  const mode = PATHS[pathname.replace(/\/+$/, "")];
  if (!mode) return null;
  const token = new URLSearchParams(search).get("token")?.trim();
  return token ? { mode, token } : null;
}

export function readMailLink(): MailLink | null {
  if (typeof window === "undefined") return null;
  return parseMailLink(window.location.pathname, window.location.search);
}

/** 코드가 주소창·방문 기록에 남지 않도록 첫 화면 주소(/)로 바꾼다. */
export function clearMailLinkFromUrl(): void {
  try { window.history.replaceState(null, "", "/"); } catch { /* 주소를 못 바꿔도 화면은 동작한다 */ }
}
