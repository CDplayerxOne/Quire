import { useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { apiFetch } from "@/lib/api";
import { server } from "@/test/msw";

import ReactQueryProvider from "./ReactQueryProvider";

const ENDPOINT = "*/api/backend/me";

function Me() {
  const me = useQuery({ queryKey: ["me"], queryFn: () => apiFetch<{ email: string }>("/me") });
  if (me.data) return <p>{me.data.email}</p>;
  if (me.error) return <p>Failed</p>;
  return <p>Loading</p>;
}

function countRequests(statuses: number[]) {
  let requests = 0;
  server.use(
    http.get(ENDPOINT, () => {
      const status = statuses[requests] ?? 200;
      requests += 1;
      return status === 200
        ? HttpResponse.json({ email: "ada@example.com" })
        : HttpResponse.json({ detail: "No." }, { status });
    }),
  );
  return () => requests;
}

describe("ReactQueryProvider", () => {
  it.each([401, 403, 404, 422])("doesn't retry a query the API refused with %i", async (status) => {
    const requests = countRequests([status]);
    render(
      <ReactQueryProvider>
        <Me />
      </ReactQueryProvider>,
    );

    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(requests()).toBe(1);
  });

  it("retries a query that failed on the server's side", async () => {
    const requests = countRequests([503]);
    render(
      <ReactQueryProvider>
        <Me />
      </ReactQueryProvider>,
    );

    // The first retry waits about a second.
    expect(await screen.findByText("ada@example.com", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(requests()).toBe(2);
  });
});
