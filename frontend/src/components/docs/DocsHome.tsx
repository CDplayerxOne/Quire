"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";

import { FieldError } from "@/components/auth/FieldError";
import { TextField } from "@/components/auth/TextField";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import {
  createDoc,
  createWorkspace,
  docHref,
  docKey,
  docsHref,
  docsKey,
  listDocs,
  useWorkspaces,
  workspacesKey,
  type Workspace,
} from "./docs-api";
import { SignInAgain } from "./SignInAgain";
import { WorkspaceFrame } from "./WorkspaceFrame";

export interface DocsHomeProps {
  /** `?workspace=`; ignored when it isn't one of the person's workspaces. */
  workspaceId?: string;
  accountName?: string;
}

const BLANK_DOC = { title: "Untitled doc", blocks: [{ type: "text" as const, markdown: "" }] };

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function isSessionEnded(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * The docs list for one workspace: a stand-in until the doc dial (DESIGN.md)
 * replaces it. With no workspace yet, it offers to create one.
 */
export function DocsHome({ workspaceId, accountName }: DocsHomeProps) {
  const workspaces = useWorkspaces();

  if (workspaces.isPending || workspaces.isError) {
    return (
      <WorkspaceFrame workspaces={[]} current={null} accountName={accountName}>
        <Column>
          {workspaces.isError ? (
            <LoadFailed onRetry={() => void workspaces.refetch()} />
          ) : (
            <p className="text-sm text-muted">Loading docs…</p>
          )}
        </Column>
      </WorkspaceFrame>
    );
  }

  const list = workspaces.data;
  const current = list.find((w) => w.id === workspaceId) ?? list[0];

  if (!current) {
    return (
      <WorkspaceFrame workspaces={[]} current={null} accountName={accountName}>
        <Column>
          <CreateWorkspace />
        </Column>
      </WorkspaceFrame>
    );
  }

  return <WorkspaceDocs workspaces={list} current={current} accountName={accountName} />;
}

function Column({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-6 py-12 sm:px-8">{children}</div>;
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className="text-body">
        Couldn&apos;t load your docs.
      </p>
      <Button type="button" variant="secondary" size="lg" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function WorkspaceDocs({
  workspaces,
  current,
  accountName,
}: {
  workspaces: Workspace[];
  current: Workspace;
  accountName?: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const docs = useQuery({
    queryKey: docsKey(current.id),
    queryFn: ({ signal }) => listDocs(current.id, signal),
  });
  const newDoc = useMutation({
    mutationFn: () => createDoc(current.id, BLANK_DOC),
    onSuccess: (doc) => {
      queryClient.setQueryData(docKey(doc.id), doc);
      void queryClient.invalidateQueries({ queryKey: docsKey(current.id) });
      router.push(`${docHref(doc.id)}?edit=1`);
    },
  });

  return (
    <WorkspaceFrame
      workspaces={workspaces}
      current={current}
      accountName={accountName}
      location="Docs"
      onNewDoc={() => newDoc.mutate()}
      newDocPending={newDoc.isPending}
    >
      <Column>
        <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg sm:text-5xl">
          Docs
        </h1>
        {newDoc.isError && (
          <p role="alert" className="text-body">
            {isSessionEnded(newDoc.error) ? (
              <>
                Your session ended. <SignInAgain next={docsHref(current.id)} />.
              </>
            ) : (
              "Couldn't create a doc. Check your connection and try again."
            )}
          </p>
        )}
        {docs.isPending ? (
          <p className="text-sm text-muted">Loading docs…</p>
        ) : docs.isError ? (
          <LoadFailed onRetry={() => void docs.refetch()} />
        ) : docs.data.length === 0 ? (
          <p className="text-body">No docs yet. Start one with New doc.</p>
        ) : (
          <ul className="flex flex-col border-t border-line">
            {docs.data.map((doc) => (
              <li key={doc.id} className="border-b border-line">
                <Link
                  href={docHref(doc.id)}
                  className="flex min-h-11 flex-col gap-1 py-3 hover:bg-surface-1"
                >
                  <span className="font-medium text-fg">{doc.title}</span>
                  <span className="text-[13px] text-muted">
                    Updated{" "}
                    <time dateTime={doc.updated_at}>
                      {dateFormat.format(new Date(doc.updated_at))}
                    </time>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Column>
    </WorkspaceFrame>
  );
}

function CreateWorkspace() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [blank, setBlank] = useState(false);
  const create = useMutation({
    mutationFn: createWorkspace,
    onSuccess: (workspace) => {
      queryClient.setQueryData<Workspace[]>(workspacesKey, (old) => [...(old ?? []), workspace]);
      router.replace(docsHref(workspace.id));
    },
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = inputRef.current?.value.trim() ?? "";
    if (!name) {
      setBlank(true);
      inputRef.current?.focus();
      return;
    }
    setBlank(false);
    create.mutate(name);
  }

  return (
    <form noValidate onSubmit={onSubmit} className="flex max-w-sm flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg sm:text-5xl">
          Create a workspace
        </h1>
        <p className="text-body">A workspace holds your docs and Stacks.</p>
      </div>
      <TextField
        ref={inputRef}
        label="Workspace name"
        name="name"
        autoComplete="off"
        maxLength={200}
        required
        errorId={blank ? errorId : undefined}
        error={blank ? <FieldError id={errorId}>Give the workspace a name.</FieldError> : null}
      />
      <div className="flex flex-col items-start gap-3">
        <Button type="submit" size="lg" disabled={create.isPending}>
          {create.isPending ? "Creating workspace…" : "Create workspace"}
        </Button>
        {create.isError && (
          <p role="alert" className="text-sm text-body">
            {isSessionEnded(create.error) ? (
              <>
                Your session ended. <SignInAgain next="/docs" />.
              </>
            ) : (
              "Couldn't create the workspace. Check your connection and try again."
            )}
          </p>
        )}
      </div>
    </form>
  );
}
