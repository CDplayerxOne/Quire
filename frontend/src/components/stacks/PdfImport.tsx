"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SignInAgain } from "@/components/docs/SignInAgain";
import { stacksHref } from "@/components/docs/docs-api";
import { Button } from "@/components/ui/button";
import { apiFetch, ApiError } from "@/lib/api";

type Ticket = {
  upload_id: string;
  url: string;
  fields: Record<string, string>;
  max_bytes: number;
};
const MAX = 20 * 1024 * 1024;

async function stage(file: File, ticket: Ticket, signal: AbortSignal) {
  const url = new URL(ticket.url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    file.size > ticket.max_bytes
  )
    throw new Error("Invalid upload ticket");
  const form = new FormData();
  for (const [key, value] of Object.entries(ticket.fields))
    form.append(key, value);
  form.append("file", file);
  // The presigned fields authorize only this upload. Never send Quire's session.
  const response = await fetch(url, {
    method: "POST",
    body: form,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok) throw new Error("Upload failed");
}

export function PdfImport({ workspaceId }: { workspaceId: string }) {
  const cache = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [staged, setStaged] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<ReactNode>("");
  useEffect(() => () => active.current?.abort(), []);
  const refresh = () =>
    cache.invalidateQueries({ queryKey: ["stacks", workspaceId], exact: true });

  async function submit() {
    if (!file || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const path = `/workspaces/${encodeURIComponent(workspaceId)}/stacks/uploads`;
    let uploadId = staged;
    setBusy(true);
    setError("");
    try {
      if (!uploadId) {
        setStatus("Uploading PDF…");
        const ticket = await apiFetch<Ticket>(path, {
          method: "POST",
          json: { content_type: "application/pdf" },
          signal,
        });
        await stage(file, ticket, signal);
        uploadId = ticket.upload_id;
        setStaged(uploadId);
      }
      signal.throwIfAborted();
      setStatus("Importing PDF text…");
      const title = Array.from(
        file.name.replace(/\.pdf$/i, "").trim() || "PDF source",
      )
        .slice(0, 200)
        .join("");
      await apiFetch(`${path}/${encodeURIComponent(uploadId)}/complete`, {
        method: "POST",
        json: { title },
        signal,
      });
      void refresh();
      setStaged(null);
      setFile(null);
      if (input.current) input.current.value = "";
      setStatus("PDF added to Stacks.");
    } catch (err) {
      if (uploadId) void refresh();
      if (signal.aborted) return;
      setStatus("");
      if (err instanceof ApiError && err.status === 401) {
        setError(
          <>
            Your session ended. <SignInAgain next={stacksHref(workspaceId)} />.
          </>,
        );
      } else if (
        uploadId &&
        err instanceof ApiError &&
        [404, 422].includes(err.status)
      ) {
        setStaged(null);
        setError(
          err.status === 422
            ? "Cannot import this PDF. Choose a PDF with readable text."
            : "The staged PDF or workspace is no longer available.",
        );
      } else {
        setError(
          uploadId
            ? "Could not confirm the import. Retry to check the same upload."
            : "Could not upload the PDF. No import was started.",
        );
      }
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="flex w-full min-w-0 flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="flex min-w-0 flex-col gap-1">
        PDF file
        <input
          className="max-w-full text-sm"
          ref={input}
          type="file"
          accept=".pdf,application/pdf"
          disabled={busy}
          onChange={(e) => {
            const next = e.target.files?.[0];
            setStaged(null);
            setStatus("");
            setError("");
            setFile(null);
            if (!next) return;
            if (!next.size || next.size > MAX || !/\.pdf$/i.test(next.name)) {
              setError("Choose a nonempty .pdf file of 20 MiB or less.");
              return;
            }
            setFile(next);
          }}
        />
      </label>
      <Button type="submit" variant="secondary" disabled={!file || busy}>
        {staged && !busy ? "Retry import" : "Import PDF"}
      </Button>
      {status && (
        <p className="w-full" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="w-full" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
