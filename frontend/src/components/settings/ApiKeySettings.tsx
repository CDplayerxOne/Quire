"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";

import { FieldError } from "@/components/auth/FieldError";
import { TextField } from "@/components/auth/TextField";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import {
  apiKeyQueryKey,
  deleteApiKey,
  getApiKeyStatus,
  NO_KEY,
  saveApiKey,
  type ApiKeyStatus,
} from "./api-key";

const SAVE_FAILED = "Couldn't save the key. Check your connection and try again.";
const DELETE_FAILED = "Couldn't delete the key. Check your connection and try again.";
const SIGN_IN_AGAIN_HREF = `/sign-in?callbackURL=${encodeURIComponent("/settings")}`;

type Problem =
  | { kind: "field"; message: string }
  | { kind: "form"; message: string }
  | { kind: "signedOut" };

function isSignedOut(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}

function saveProblem(error: unknown): Problem {
  if (isSignedOut(error)) return { kind: "signedOut" };
  if (error instanceof ApiError && error.detail) {
    // The backend's messages say what went wrong and how to fix it; show them as they are.
    if (error.status === 422) return { kind: "field", message: error.detail };
    if (error.status === 503) return { kind: "form", message: error.detail };
  }
  return { kind: "form", message: SAVE_FAILED };
}

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

type View = "details" | "replacing" | "confirmingDelete";
type FocusTarget = "field" | "save" | "replace" | "delete" | "cancelDelete";

function SignedOutMessage() {
  return (
    <p role="alert" className="text-sm text-body">
      Your session ended.{" "}
      <Link href={SIGN_IN_AGAIN_HREF} className="font-medium text-fg underline underline-offset-4">
        Sign in again
      </Link>
      .
    </p>
  );
}

/**
 * Save, show and delete the Claude API key Quire uses for this person. The key
 * is read from the field only when it's sent, so it never sits in React state
 * or in the query client's caches, and the field is cleared once it's saved.
 */
export function ApiKeySettings() {
  const queryClient = useQueryClient();
  const errorId = useId();
  const [view, setView] = useState<View>("details");
  const [announcement, setAnnouncement] = useState("");

  const field = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelDeleteButton = useRef<HTMLButtonElement>(null);
  const targets: Record<FocusTarget, RefObject<HTMLElement | null>> = {
    field,
    save: saveButton,
    replace: replaceButton,
    delete: deleteButton,
    cancelDelete: cancelDeleteButton,
  };
  // Where focus goes after the next render, once the element is there and enabled.
  const pendingFocus = useRef<FocusTarget | null>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const element = targets[target].current;
    if (!element) return;
    // Field errors are read as the field's description when focus moves to it
    // (they aren't live regions). If Enter left focus on the field, focusing it
    // again does nothing, so blur it first to make the move a real one.
    if (element === document.activeElement) element.blur();
    element.focus();
  });

  const status = useQuery({
    queryKey: apiKeyQueryKey,
    queryFn: ({ signal }) => getApiKeyStatus(signal),
  });

  // Called with no variables, so the mutation cache never holds the key.
  const save = useMutation({
    mutationFn: () => saveApiKey(field.current?.value ?? ""),
    onSuccess: (saved: ApiKeyStatus) => {
      queryClient.setQueryData(apiKeyQueryKey, saved);
      if (field.current) field.current.value = "";
      setView("details");
      setAnnouncement("Key saved.");
      pendingFocus.current = "replace";
    },
    onError: (error) => {
      pendingFocus.current = saveProblem(error).kind === "field" ? "field" : "save";
    },
  });

  const remove = useMutation({
    mutationFn: deleteApiKey,
    onSuccess: () => {
      queryClient.setQueryData(apiKeyQueryKey, NO_KEY);
      setView("details");
      setAnnouncement("Key deleted.");
      pendingFocus.current = "field";
    },
    onError: () => {
      pendingFocus.current = "cancelDelete";
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setAnnouncement("");
    save.mutate();
  }

  function show(next: View, focus: FocusTarget) {
    save.reset();
    remove.reset();
    setAnnouncement("");
    setView(next);
    pendingFocus.current = focus;
  }

  const data = status.data;
  let body;
  if (data) {
    const showForm = !data.saved || view === "replacing";
    const problem = save.error ? saveProblem(save.error) : null;
    body = (
      <>
        {data.saved && (
          <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-1 px-4 py-3">
            <p className="text-sm font-medium text-fg">
              {data.last_four ? `Key ending in ${data.last_four}` : "A key is saved"}
            </p>
            {data.updated_at && (
              <p className="text-sm text-muted">
                Saved{" "}
                <time dateTime={data.updated_at}>{dateFormat.format(new Date(data.updated_at))}</time>
              </p>
            )}
          </div>
        )}

        {showForm && (
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <TextField
              ref={field}
              label="Claude API key"
              name="api_key"
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              errorId={problem?.kind === "field" ? errorId : undefined}
              error={
                problem?.kind === "field" && <FieldError id={errorId}>{problem.message}</FieldError>
              }
            />
            <div className="flex flex-wrap gap-3">
              <Button ref={saveButton} type="submit" size="lg" disabled={save.isPending}>
                {save.isPending ? "Checking key…" : "Save key"}
              </Button>
              {data.saved && (
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => show("details", "replace")}
                >
                  Cancel
                </Button>
              )}
            </div>
            {problem?.kind === "form" && (
              <p role="alert" className="text-sm text-body">
                {problem.message}
              </p>
            )}
            {problem?.kind === "signedOut" && <SignedOutMessage />}
          </form>
        )}

        {data.saved && view === "details" && (
          <div className="flex flex-wrap gap-3">
            <Button
              ref={replaceButton}
              variant="secondary"
              size="lg"
              onClick={() => show("replacing", "field")}
            >
              Replace key
            </Button>
            <Button
              ref={deleteButton}
              variant="destructive"
              size="lg"
              onClick={() => show("confirmingDelete", "cancelDelete")}
            >
              Delete key
            </Button>
          </div>
        )}

        {data.saved && view === "confirmingDelete" && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-fg">
              Delete this key? Quire can&apos;t write or answer until you add another.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="destructive"
                size="lg"
                disabled={remove.isPending}
                onClick={() => {
                  setAnnouncement("");
                  remove.mutate();
                }}
              >
                {remove.isPending ? "Deleting key…" : "Delete key"}
              </Button>
              <Button
                ref={cancelDeleteButton}
                variant="secondary"
                size="lg"
                disabled={remove.isPending}
                onClick={() => show("details", "delete")}
              >
                Cancel
              </Button>
            </div>
            {remove.error &&
              (isSignedOut(remove.error) ? (
                <SignedOutMessage />
              ) : (
                <p role="alert" className="text-sm text-body">
                  {DELETE_FAILED}
                </p>
              ))}
          </div>
        )}
      </>
    );
  } else if (status.error) {
    body = isSignedOut(status.error) ? (
      <SignedOutMessage />
    ) : (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm text-body">
          Couldn&apos;t load your key settings.
        </p>
        <Button
          variant="secondary"
          size="lg"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  } else {
    body = <p className="text-sm text-muted">Loading your key settings…</p>;
  }

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold text-fg">
          Claude API key
        </h2>
        <p className="text-sm text-body">
          Quire writes and answers with your own Claude API key. It&apos;s stored encrypted and
          never shown again after you save it.
        </p>
      </div>
      {body}
      <p role="status" className="text-sm text-body">
        {announcement}
      </p>
    </section>
  );
}
