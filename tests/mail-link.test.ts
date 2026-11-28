import { describe, expect, it } from "vitest";
import { parseMailLink } from "../src/auth/mailLink";

describe("메일 링크", () => {
  it("이메일 인증·초대·비밀번호 재설정 링크의 화면과 코드를 읽는다", () => {
    expect(parseMailLink("/auth/verify-email", "?token=abc123")).toEqual({ mode: "verify", token: "abc123" });
    expect(parseMailLink("/auth/invitations/accept", "?token=inv-1")).toEqual({ mode: "accept", token: "inv-1" });
    expect(parseMailLink("/auth/reset-password", "?token=rst_9")).toEqual({ mode: "reset", token: "rst_9" });
  });

  it("끝의 슬래시와 코드 앞뒤 공백은 무시한다", () => {
    expect(parseMailLink("/auth/verify-email/", "?token=%20abc%20")).toEqual({ mode: "verify", token: "abc" });
  });

  it("코드가 없거나 다른 주소면 메일 링크가 아니다", () => {
    expect(parseMailLink("/auth/verify-email", "")).toBeNull();
    expect(parseMailLink("/auth/verify-email", "?token=")).toBeNull();
    expect(parseMailLink("/", "?token=abc")).toBeNull();
    expect(parseMailLink("/meetings", "?token=abc")).toBeNull();
  });
});
