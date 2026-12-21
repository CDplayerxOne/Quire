import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";
import { StacksHome } from "./StacksHome";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

it("does not offer to import into the fallback workspace on a stale link", async () => {
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([{ public_id: "one", name: "First" }]),
    ),
    http.get("*/api/backend/workspaces/one/stacks", () =>
      HttpResponse.json([]),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="gone" />);
  expect(
    await screen.findByText("Choose an available workspace to import a PDF."),
  ).toBeVisible();
  expect(screen.queryByLabelText("PDF file")).not.toBeInTheDocument();
});

it("does not carry a selected file across workspaces", async () => {
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([
        { public_id: "one", name: "First" },
        { public_id: "two", name: "Second" },
      ]),
    ),
    http.get("*/api/backend/workspaces/:workspace/stacks", () =>
      HttpResponse.json([]),
    ),
  );
  const view = renderWithQuery(<StacksHome workspaceId="one" />);
  await userEvent.upload(
    await screen.findByLabelText("PDF file"),
    new File(["%PDF-fixture"], "notes.pdf", { type: "application/pdf" }),
  );
  expect(screen.getByRole("button", { name: "Import PDF" })).toBeEnabled();
  view.rerender(<StacksHome workspaceId="two" />);
  expect(screen.getByRole("button", { name: "Import PDF" })).toBeDisabled();
});

it("names PDF sources in plain words in the list", async () => {
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([{ public_id: "one", name: "First" }]),
    ),
    http.get("*/api/backend/workspaces/one/stacks", () =>
      HttpResponse.json([{ id: "p", title: "Field notes", kind: "pdf", chunk_count: 2 }]),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="one" />);
  expect(await screen.findByRole("row", { name: "Field notes PDF 2" })).toBeVisible();
});

it("offers a way back to this workspace when the session ends before uploading", async () => {
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([{ public_id: "one", name: "First" }]),
    ),
    http.get("*/api/backend/workspaces/one/stacks", () => HttpResponse.json([])),
    http.post("*/api/backend/workspaces/one/stacks/uploads", () =>
      HttpResponse.json({ detail: "Your session ended. Sign in again." }, { status: 401 }),
    ),
  );
  renderWithQuery(<StacksHome workspaceId="one" />);
  await userEvent.upload(
    await screen.findByLabelText("PDF file"),
    new File(["%PDF-fixture"], "notes.pdf", { type: "application/pdf" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Import PDF" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Your session ended.");
  expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/sign-in?callbackURL=%2Fstacks%3Fworkspace%3Done",
  );
});
