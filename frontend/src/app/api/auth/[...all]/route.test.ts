// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { getAuth } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));

describe("/api/auth route", () => {
  it("creates the auth instance only when a request arrives", async () => {
    const { GET, POST } = await import("./route");
    expect(getAuth).not.toHaveBeenCalled();

    const handler = vi.fn().mockResolvedValue(new Response("ok"));
    vi.mocked(getAuth).mockReturnValue({ handler } as never);
    const request = new Request("http://localhost:3000/api/auth/ok");

    expect(await (await GET(request)).text()).toBe("ok");
    await POST(new Request("http://localhost:3000/api/auth/sign-out", { method: "POST" }));
    expect(handler).toHaveBeenCalledWith(request);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
