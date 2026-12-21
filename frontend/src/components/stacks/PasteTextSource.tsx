"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { FieldError } from "@/components/auth/FieldError";
import { TextField } from "@/components/auth/TextField";
import { refocus } from "@/components/auth/refocus";
import { SignInAgain } from "@/components/docs/SignInAgain";
import { stacksHref } from "@/components/docs/docs-api";
import { Button } from "@/components/ui/button";
import { apiFetch, ApiError } from "@/lib/api";

export type SourceSummary = {
  id: string;
  title: string;
  kind: string;
  chunk_count: number;
};
type Field = "title" | "text";

function invalidField(title: string, text: string): [Field, string] | null {
  if (!title.trim()) return ["title", "Give your source a title."];
  if (Array.from(title.trim()).length > 200)
    return ["title", "Use 200 characters or fewer."];
  if (!text.trim()) return ["text", "Paste some text to add."];
  // FastAPI measures the normalized text in Unicode code points, not UTF-16 units.
  if (
    Array.from(text.replace(/\r\n?/g, "\n").normalize("NFC").trimEnd()).length >
    500_000
  )
    return [
      "text",
      "Split text longer than 500,000 characters into smaller sources.",
    ];
  return null;
}

/** The parent keys this form by workspace. A late response can only update its original list. */
export function PasteTextSource({
  workspaceId,
  onDirty,
  blocked,
}: {
  workspaceId: string;
  onDirty: (dirty: boolean) => void;
  blocked: boolean;
}) {
  const client = useQueryClient();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [field, setField] = useState<[Field, string] | null>(null);
  const [failure, setFailure] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const dirty = Boolean(title || text);
  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, onDirty]);

  function close() {
    flushSync(() => {
      setPending(false);
      setOpen(false);
      setTitle("");
      setText("");
      setField(null);
      setFailure(null);
    });
    trigger.current?.focus();
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || blocked) return;
    const problem = invalidField(title, text);
    flushSync(() => {
      setField(problem);
      setFailure(null);
    });
    if (problem) {
      refocus(problem[0] === "title" ? titleInput.current : textInput.current);
      return;
    }
    submitting.current = true;
    setPending(true);
    const key = ["stacks", workspaceId];
    try {
      const {
        id,
        title: savedTitle,
        kind,
        chunk_count,
      } = await apiFetch<SourceSummary>(
        `/workspaces/${encodeURIComponent(workspaceId)}/stacks`,
        { method: "POST", json: { kind: "text", title: title.trim(), text } },
      );
      // Only summaries belong in the list. Do not cache the echoed source text or chunks.
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData<SourceSummary[]>(key, (old) =>
        old
          ? [
              { id, title: savedTitle, kind, chunk_count },
              ...old.filter((row) => row.id !== id),
            ]
          : undefined,
      );
      // If the initial list has not loaded, fetch it rather than fabricating a partial one.
      void client.invalidateQueries({
        queryKey: key,
        exact: true,
        refetchType: client.getQueryData(key) ? "none" : "active",
      });
      setNotice(`Added “${savedTitle}” to Stacks.`);
      close();
    } catch (error) {
      // A lost reply need not mean a lost write. Refresh the list but never replay a POST.
      if (
        !(error instanceof ApiError) ||
        error.status === 0 ||
        error.status >= 500
      )
        void client.invalidateQueries({ queryKey: key, exact: true });
      flushSync(() => {
        setPending(false);
        setFailure(error instanceof ApiError ? error.status : 0);
      });
      submit.current?.focus();
    } finally {
      submitting.current = false;
    }
  }

  return (
    <div className="flex w-full max-w-xl flex-col items-start gap-3">
      {!open ? (
        <Button
          ref={trigger}
          type="button"
          size="lg"
          disabled={blocked}
          onClick={() => {
            flushSync(() => {
              setOpen(true);
              setNotice("");
            });
            titleInput.current?.focus();
          }}
        >
          Paste text
        </Button>
      ) : (
        <form
          aria-label="Paste text"
          onSubmit={add}
          className="flex w-full flex-col gap-4"
        >
          <TextField
            label="Title"
            ref={titleInput}
            value={title}
            disabled={pending || blocked}
            onChange={(event) => {
              setTitle(event.target.value);
              if (field?.[0] === "title") setField(null);
            }}
            errorId={field?.[0] === "title" ? id + "-title-error" : undefined}
            error={
              field?.[0] === "title" && (
                <FieldError id={id + "-title-error"}>{field[1]}</FieldError>
              )
            }
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={id} className="text-sm font-medium text-fg">
              Source text
            </label>
            <textarea
              ref={textInput}
              id={id}
              rows={6}
              value={text}
              disabled={pending || blocked}
              onChange={(event) => {
                setText(event.target.value);
                if (field?.[0] === "text") setField(null);
              }}
              aria-invalid={field?.[0] === "text" || undefined}
              aria-describedby={
                field?.[0] === "text" ? id + "-text-error" : undefined
              }
              className="w-full resize-y rounded-lg border border-line-strong bg-surface-1 p-3 text-base text-fg aria-[invalid=true]:border-fg aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-inset aria-[invalid=true]:ring-fg sm:text-sm"
            />
            {field?.[0] === "text" && (
              <FieldError id={id + "-text-error"}>{field[1]}</FieldError>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              ref={submit}
              size="lg"
              disabled={pending || blocked}
            >
              {pending ? "Adding source…" : "Add source"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={pending || blocked}
              onClick={() => {
                if (!dirty || window.confirm("Discard this source draft?"))
                  close();
              }}
            >
              Cancel
            </Button>
          </div>
          {failure !== null && (
            <p role="alert" className="text-sm text-body">
              {failure === 401 ? (
                <>
                  Your session ended and the source wasn&apos;t added. Copy
                  your draft to keep it.{" "}
                  <SignInAgain next={stacksHref(workspaceId)} />.
                </>
              ) : failure === 422 ? (
                "The source was rejected. Check the title and text, then try again."
              ) : (
                "Couldn’t confirm whether the source was added. Check the source list before trying again."
              )}
            </p>
          )}
        </form>
      )}
      {notice && (
        <p role="status" className="text-sm text-body">
          {notice}
        </p>
      )}
    </div>
  );
}
