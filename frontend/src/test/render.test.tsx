import { screen } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "./msw";
import { renderWithQuery } from "./render";

function Greeting() {
  const { data, error } = useQuery({
    queryKey: ["greeting"],
    queryFn: async () => {
      const response = await fetch(new URL("/api/backend/me", window.location.origin));
      if (!response.ok) throw new Error(`status ${response.status}`);
      return (await response.json()) as { name: string };
    },
  });
  if (error) return <p>Failed: {error.message}</p>;
  return <p>{data ? `Hello, ${data.name}` : "Loading"}</p>;
}

describe("test setup", () => {
  it("answers requests with MSW handlers", async () => {
    server.use(http.get("*/api/backend/me", () => HttpResponse.json({ name: "Ada" })));
    const { queryClient } = renderWithQuery(<Greeting />);

    expect(await screen.findByText("Hello, Ada")).toBeInTheDocument();
    expect(queryClient.getQueryData(["greeting"])).toEqual({ name: "Ada" });
  });

  it("gives each test a fresh query client that doesn't retry", async () => {
    server.use(http.get("*/api/backend/me", () => new HttpResponse(null, { status: 500 })));
    const { queryClient } = renderWithQuery(<Greeting />);

    expect(await screen.findByText("Failed: status 500")).toBeInTheDocument();
    expect(queryClient.getQueryState(["greeting"])?.fetchFailureCount).toBe(1);
  });

  it("fails requests that no handler answers", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(fetch("http://localhost:3000/api/backend/unhandled")).rejects.toThrow();
    expect(String(consoleError.mock.calls[0]?.[0])).toMatch(/\[MSW\].*without a matching request handler/);
  });
});
