/**
 * The admin session's restore path.
 *
 * The sign-in gate is already exercised by the browser suite; what these tests pin is the RESTORE
 * gate — the one a demoted account would hit — and the token lifecycle around it: a refused refresh
 * clears the tab token, and a non-staff refresh revokes the rotated family instead of keeping a
 * credential the dashboard will never use (Phase 5 review).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const REFRESH_KEY = "roadhelp.admin.refreshToken";
const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.resetModules();
  window.sessionStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the admin restore gate", () => {
  it("restores a staff session and keeps the rotated token", async () => {
    window.sessionStorage.setItem(REFRESH_KEY, "refresh-1");
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        expiresIn: 900,
        user: { id: "user-1", role: "ADMIN", phoneMasked: "+213•••01" },
      }),
    );

    const session = await import("./session.js");
    const restored = await session.restoreSession();

    expect(restored?.user.role).toBe("ADMIN");
    expect(session.currentSession()?.user.id).toBe("user-1");
    expect(window.sessionStorage.getItem(REFRESH_KEY)).toBe("refresh-2");
  });

  it("refuses to restore a non-staff account and revokes the rotated token", async () => {
    window.sessionStorage.setItem(REFRESH_KEY, "refresh-1");
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          expiresIn: 900,
          user: { id: "user-2", role: "CUSTOMER" },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}));

    const session = await import("./session.js");
    expect(await session.restoreSession()).toBeNull();
    expect(session.currentSession()).toBeNull();
    expect(window.sessionStorage.getItem(REFRESH_KEY)).toBeNull();

    const logoutCall = fetchMock.mock.calls[1];
    expect(String(logoutCall?.[0])).toContain("/auth/logout");
    expect(String(logoutCall?.[1]?.body)).toContain("refresh-2");
  });

  it("clears the tab token when the refresh is refused", async () => {
    window.sessionStorage.setItem(REFRESH_KEY, "refresh-1");
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: "unauthenticated" }, 401));

    const session = await import("./session.js");
    expect(await session.restoreSession()).toBeNull();
    expect(window.sessionStorage.getItem(REFRESH_KEY)).toBeNull();
  });
});
