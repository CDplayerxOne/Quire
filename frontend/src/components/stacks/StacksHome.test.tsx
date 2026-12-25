import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";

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
