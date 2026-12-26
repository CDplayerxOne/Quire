import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { DocsHome } from "./DocsHome";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));

const push = vi.fn();
const replace = vi.fn();

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  vi.mocked(useRouter).mockReturnValue({ push, replace } as unknown as ReturnType<
    typeof useRouter
  >);
});

const WORKSPACES = [
  { id: 1, public_id: "w1", user_id: 9, name: "Course notes" },
  { id: 2, public_id: "w2", user_id: 9, name: "Side project" },
];

function doc(id: string, title: string, updated_at = "2026-12-16T12:00:00Z") {
  return { id, title, revision: 1, created_at: updated_at, updated_at };
}

function serveWorkspaces(rows: unknown[] = WORKSPACES) {
  server.use(http.get("*/api/backend/workspaces", () => HttpResponse.json(rows)));
}

function serveDocs(workspaceId: string, docs: unknown[]) {
  server.use(
    http.get(`*/api/backend/workspaces/${workspaceId}/docs`, () => HttpResponse.json(docs)),
  );
}

describe("DocsHome", () => {
  it("offers to create a workspace when there are none, then opens it", async () => {
    let body: unknown;
    serveWorkspaces([]);
    server.use(
      http.post("*/api/backend/workspaces", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: 3, public_id: "w3", user_id: 9, name: "Thesis" });
      }),
    );
    renderWithQuery(<DocsHome accountName="Sam" />);

    expect(await screen.findByRole("heading", { level: 1, name: "Create a workspace" })).toBeVisible();
    expect(screen.getByText("A workspace holds your docs and Stacks.")).toBeVisible();
    await userEvent.type(screen.getByLabelText("Workspace name"), "Thesis");
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/docs?workspace=w3"));
    expect(body).toEqual({ name: "Thesis" });
  });

  it("asks for a workspace name before creating one", async () => {
    serveWorkspaces([]);
    renderWithQuery(<DocsHome />);
    await userEvent.click(await screen.findByRole("button", { name: "Create workspace" }));
    const field = screen.getByLabelText("Workspace name");
    expect(field).toHaveAccessibleDescription("Give the workspace a name.");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveFocus();
  });

  it("explains a failed workspace create", async () => {
    serveWorkspaces([]);
    server.use(http.post("*/api/backend/workspaces", () => HttpResponse.error()));
    renderWithQuery(<DocsHome />);
    await userEvent.type(await screen.findByLabelText("Workspace name"), "Thesis");
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't create the workspace. Check your connection and try again.",
    );
    expect(replace).not.toHaveBeenCalled();
  });

  it("lists the first workspace's docs as links", async () => {
    serveWorkspaces();
    serveDocs("w1", [doc("d1", "Paging"), doc("d2", "Scheduling")]);
    renderWithQuery(<DocsHome accountName="Sam" />);

    const link = await screen.findByRole("link", { name: /Paging/ });
    const main = screen.getByRole("main");
    expect(main).toContainElement(link);
    expect(link).toHaveAttribute("href", "/docs/d1");
    expect(link).toHaveTextContent("Updated Dec 16, 2026");
    expect(within(main).getByRole("link", { name: /Scheduling/ })).toHaveAttribute(
      "href",
      "/docs/d2",
    );
    expect(screen.getByRole("button", { name: "Course notes" })).toBeInTheDocument();
  });

  it("uses ?workspace when it's one of yours", async () => {
    serveWorkspaces();
    serveDocs("w2", [doc("d9", "Roadmap")]);
    renderWithQuery(<DocsHome workspaceId="w2" />);
    expect(await screen.findByRole("link", { name: /Roadmap/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "Side project" })).toBeInTheDocument();
  });

  it("falls back to the first workspace when ?workspace isn't yours", async () => {
    serveWorkspaces();
    serveDocs("w1", [doc("d1", "Paging")]);
    renderWithQuery(<DocsHome workspaceId="someone-elses" />);
    expect(await screen.findByRole("link", { name: /Paging/ })).toBeVisible();
  });

  it("says when a workspace has no docs yet", async () => {
    serveWorkspaces();
    serveDocs("w1", []);
    renderWithQuery(<DocsHome />);
    expect(await screen.findByText("No docs yet. Build one from Stacks, or start one with New doc.")).toBeVisible();
  });

  it("links to Build a doc in the workspace", async () => {
    serveWorkspaces();
    serveDocs("w2", []);
    renderWithQuery(<DocsHome workspaceId="w2" />);

    const link = await screen.findByRole("link", { name: "Build a doc" });
    expect(link).toHaveAttribute("href", "/docs/new?workspace=w2");
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "Build a doc" })).toBe(link);
  });

  it("New doc creates a blank doc and opens it in edit mode", async () => {
    let body: unknown;
    serveWorkspaces();
    serveDocs("w1", []);
    server.use(
      http.post("*/api/backend/workspaces/w1/docs", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          {
            ...doc("new1", "Untitled doc"),
            workspace_id: "w1",
            blocks: [{ id: "b1", type: "text", markdown: "" }],
          },
          { status: 201 },
        );
      }),
    );
    const { queryClient } = renderWithQuery(<DocsHome />);
    await screen.findByText("No docs yet. Build one from Stacks, or start one with New doc.");

    await userEvent.click(screen.getByRole("button", { name: "New doc" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/docs/new1?edit=1"));
    expect(body).toEqual({ title: "Untitled doc", blocks: [{ type: "text", markdown: "" }] });
    expect(queryClient.getQueryData(["doc", "new1"])).toMatchObject({ title: "Untitled doc" });
  });

  it("explains a failed New doc", async () => {
    serveWorkspaces();
    serveDocs("w1", []);
    server.use(
      http.post("*/api/backend/workspaces/w1/docs", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );
    renderWithQuery(<DocsHome />);
    await screen.findByText("No docs yet. Build one from Stacks, or start one with New doc.");
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't create a doc. Check your connection and try again.",
    );
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "New doc" })).toBeEnabled();
  });

  it("sends a signed-out person to sign in when New doc is refused", async () => {
    serveWorkspaces();
    serveDocs("w1", []);
    server.use(
      http.post("*/api/backend/workspaces/w1/docs", () =>
        HttpResponse.json({ detail: "Your session ended. Sign in again." }, { status: 401 }),
      ),
    );
    renderWithQuery(<DocsHome workspaceId="w1" />);
    await screen.findByText("No docs yet. Build one from Stacks, or start one with New doc.");
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fdocs%3Fworkspace%3Dw1",
    );
  });

  it("explains a failed load and tries again", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/backend/workspaces", () => {
        calls += 1;
        return calls === 1 ? HttpResponse.error() : HttpResponse.json(WORKSPACES);
      }),
    );
    serveDocs("w1", [doc("d1", "Paging")]);
    renderWithQuery(<DocsHome />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your docs.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: /Paging/ })).toBeVisible();
  });
});
