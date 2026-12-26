import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";

import { createLinkRouter } from "@/test/link-router";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";
import { StacksHome } from "./StacksHome";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const workspaces = [
  { public_id: "one", name: "First" },
  { public_id: "two", name: "Second" },
];
function serveWorkspaces(rows = workspaces) {
  server.use(http.get("*/api/backend/workspaces", () => HttpResponse.json(rows)));
}

it("reads only the chosen workspace and keeps the rail and switcher in context", async () => {
  serveWorkspaces();
  server.use(
    http.get("*/api/backend/workspaces/two/stacks", () =>
      HttpResponse.json([{ id: "a", title: "Class notes", kind: "text", chunk_count: 3 }]),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="two" />);
  expect(await screen.findByRole("row", { name: "Class notes Text 3" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Stacks" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs?workspace=two");
  await userEvent.click(screen.getByRole("button", { name: "Second" }));
  expect(screen.getByRole("link", { name: "First" })).toHaveAttribute(
    "href",
    "/stacks?workspace=one",
  );
});

it("links each source's title to the source", async () => {
  serveWorkspaces();
  server.use(
    http.get("*/api/backend/workspaces/one/stacks", () =>
      HttpResponse.json([{ id: "a b", title: "Class notes", kind: "text", chunk_count: 3 }]),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="one" />);
  expect(await screen.findByRole("link", { name: "Class notes" })).toHaveAttribute(
    "href",
    "/stacks/a%20b",
  );
});

it("falls back to an owned workspace and offers a retry when listing fails", async () => {
  serveWorkspaces();
  let count = 0;
  server.use(
    http.get("*/api/backend/workspaces/one/stacks", () =>
      ++count === 1 ? HttpResponse.json({}, { status: 503 }) : HttpResponse.json([]),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="unknown" />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading");
  await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No sources yet.")).toBeVisible();
});

it("links to workspace creation when none exist", async () => {
  serveWorkspaces([]);
  renderWithQuery(<StacksHome />);
  expect(await screen.findByRole("link", { name: "Create a workspace" })).toHaveAttribute(
    "href",
    "/docs",
  );
});

it("offers a return path when the session ends", async () => {
  serveWorkspaces();
  server.use(
    http.get("*/api/backend/workspaces/two/stacks", () => HttpResponse.json({}, { status: 401 })),
  );
  renderWithQuery(<StacksHome workspaceId="two" />);
  expect(await screen.findByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/sign-in?callbackURL=%2Fstacks%3Fworkspace%3Dtwo",
  );
});

it("keeps a rejected draft, retries only on request, and adds the server's summary", async () => {
  serveWorkspaces();
  const attempts: unknown[] = [];
  server.use(
    http.get("*/api/backend/workspaces/one/stacks", () =>
      HttpResponse.json([]),
    ),
    http.post("*/api/backend/workspaces/one/stacks", async ({ request }) => {
      attempts.push(await request.json());
      return attempts.length === 1
        ? HttpResponse.json({}, { status: 422 })
        : HttpResponse.json(
            { id: "note-1", title: "Lecture", kind: "text", chunk_count: 2 },
            { status: 201 },
          );
    }),
  );
  renderWithQuery(<StacksHome />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Paste text" }),
  );
  const title = screen.getByRole("textbox", { name: "Title" });
  const body = screen.getByRole("textbox", { name: "Source text" });
  expect(title).toHaveFocus();
  await userEvent.type(title, "Lecture");
  await userEvent.type(body, "My notes");
  const save = screen.getByRole("button", { name: "Add source" });
  await userEvent.click(save);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(title).toHaveValue("Lecture");
  expect(body).toHaveValue("My notes");
  await userEvent.click(save);
  expect(
    await screen.findByRole("row", { name: "Lecture Text 2" }),
  ).toBeVisible();
  expect(attempts).toEqual(
    Array(2).fill({ kind: "text", title: "Lecture", text: "My notes" }),
  );
});

it("validates blank fields before sending and does not move drafts between workspaces", async () => {
  serveWorkspaces();
  server.use(
    http.get("*/api/backend/workspaces/:id/stacks", () =>
      HttpResponse.json([]),
    ),
  );
  const view = renderWithQuery(<StacksHome workspaceId="one" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Paste text" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Add source" }));
  expect(screen.getByLabelText("Title")).toBeInvalid();
  expect(screen.getByLabelText("Title")).toHaveFocus();
  await userEvent.type(screen.getByLabelText("Title"), "First workspace only");
  await userEvent.click(screen.getByRole("button", { name: "Add source" }));
  expect(screen.getByLabelText("Source text")).toBeInvalid();
  view.rerender(<StacksHome workspaceId="two" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Paste text" }),
  );
  expect(screen.getByLabelText("Title")).toHaveValue("");
});

it("refreshes the originating list after a lost write reply without replaying the POST", async () => {
  serveWorkspaces();
  let attempts = 0;
  server.use(
    http.get("*/api/backend/workspaces/one/stacks", () =>
      HttpResponse.json(
        attempts
          ? [{ id: "s1", title: "Received", kind: "text", chunk_count: 1 }]
          : [],
      ),
    ),
    http.post("*/api/backend/workspaces/one/stacks", () => {
      attempts++;
      return HttpResponse.error();
    }),
  );
  renderWithQuery(<StacksHome />);
  await screen.findByText("No sources yet.");
  await userEvent.click(screen.getByRole("button", { name: "Paste text" }));
  await userEvent.type(screen.getByLabelText("Title"), "Received");
  await userEvent.type(screen.getByLabelText("Source text"), "Keep my draft");
  await userEvent.click(screen.getByRole("button", { name: "Add source" }));
  expect(
    await screen.findByRole("row", { name: "Received Text 1" }),
  ).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Check the source list");
  expect(screen.getByLabelText("Source text")).toHaveValue("Keep my draft");
  expect(attempts).toBe(1);
});

it("asks about the source draft, not a doc, before the rail leaves", async () => {
  serveWorkspaces();
  server.use(http.get("*/api/backend/workspaces/one/stacks", () => HttpResponse.json([])));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const router = createLinkRouter();
  const WithRouter = router.wrapper;
  renderWithQuery(
    <WithRouter>
      <StacksHome workspaceId="one" />
    </WithRouter>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Paste text" }));
  await userEvent.type(screen.getByLabelText("Title"), "Lecture");
  await userEvent.click(screen.getByRole("link", { name: "Docs" }));
  expect(confirm).toHaveBeenCalledWith(
    "You have a source draft that isn't added yet. Leave Stacks without adding it?",
  );
  expect(router.push).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Title")).toHaveValue("Lecture");
  confirm.mockRestore();
});

it("keeps the draft and offers a way back when the session ends while adding", async () => {
  serveWorkspaces();
  server.use(
    http.get("*/api/backend/workspaces/one/stacks", () => HttpResponse.json([])),
    http.post("*/api/backend/workspaces/one/stacks", () =>
      HttpResponse.json({ detail: "Your session ended. Sign in again." }, { status: 401 }),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="one" />);
  await userEvent.click(await screen.findByRole("button", { name: "Paste text" }));
  await userEvent.type(screen.getByLabelText("Title"), "Lecture");
  await userEvent.type(screen.getByLabelText("Source text"), "My notes");
  await userEvent.click(screen.getByRole("button", { name: "Add source" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Your session ended and the source wasn't added. Copy your draft to keep it. Sign in again.",
  );
  expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/sign-in?callbackURL=%2Fstacks%3Fworkspace%3Done",
  );
  expect(screen.getByLabelText("Source text")).toHaveValue("My notes");
});
