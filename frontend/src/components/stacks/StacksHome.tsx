"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { PdfImport } from "./PdfImport";
import { SignInAgain } from "@/components/docs/SignInAgain";
import { WorkspaceFrame } from "@/components/docs/WorkspaceFrame";
import { stacksHref, useWorkspaces, type Workspace } from "@/components/docs/docs-api";
import { NewDocError, useNewDoc } from "@/components/docs/new-doc";
import { sourceHref } from "@/components/stacks/stacks-api";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiFetch, ApiError } from "@/lib/api";

import { PasteTextSource, type SourceSummary } from "./PasteTextSource";

/** Leaving with a paste-text draft drops a source, not doc edits. */
const DRAFT_LEAVE_MESSAGE =
  "You have a source draft that isn't added yet. Leave Stacks without adding it?";

function LoadError({
  error,
  next,
  retry,
  label,
}: {
  error: unknown;
  next: string;
  retry: () => void;
  label: string;
}) {
  if (error instanceof ApiError && error.status === 401) {
    return (
      <p role="alert">
        Your session ended. <SignInAgain next={next} />.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert">Couldn&apos;t load {label}. Check your connection and try again.</p>
      <Button type="button" variant="secondary" size="lg" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export function StacksHome({
  workspaceId,
  accountName,
}: {
  workspaceId?: string;
  accountName?: string;
}) {
  const spaces = useWorkspaces();
  const current = spaces.data?.find((w) => w.id === workspaceId) ?? spaces.data?.[0];
  return (
    <ScopedStacks
      key={current?.id ?? "none"}
      {...{ spaces, current, workspaceId, accountName }}
    />
  );
}

function ScopedStacks({
  spaces,
  current,
  workspaceId,
  accountName,
}: {
  spaces: ReturnType<typeof useWorkspaces>;
  current?: Workspace;
  workspaceId?: string;
  accountName?: string;
}) {
  const [dirty, setDirty] = useState(false);
  const id = current?.id;
  const next = id ? stacksHref(id) : workspaceId ? stacksHref(workspaceId) : "/stacks";
  const newDoc = useNewDoc(id);

  return (
    <WorkspaceFrame
      active="stacks"
      current={current ?? null}
      workspaces={spaces.data ?? []}
      accountName={accountName}
      location="Stacks"
      unsavedChanges={dirty}
      leaveMessage={DRAFT_LEAVE_MESSAGE}
      onNewDoc={() => newDoc.mutate()}
      newDocPending={newDoc.isPending}
    >
      <div className="mx-auto flex w-full max-w-[880px] min-w-0 flex-col items-start gap-6 px-4 py-8 sm:px-8">
        <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg sm:text-5xl">
          Stacks
        </h1>
        {current && (!workspaceId || current.id === workspaceId) ? (
          <PdfImport key={current.id} workspaceId={current.id} />
        ) : current ? (
          <p>Choose an available workspace to import a PDF.</p>
        ) : null}
        {newDoc.isError && <NewDocError error={newDoc.error} next={next} />}
        {spaces.isPending ? (
          <p role="status">Loading workspaces…</p>
        ) : spaces.isError ? (
          <LoadError
            error={spaces.error}
            next={next}
            retry={() => void spaces.refetch()}
            label="workspaces"
          />
        ) : !current ? (
          <div className="flex flex-col items-start gap-3">
            <p>A workspace holds your docs and sources.</p>
            <Link href="/docs" className={buttonVariants({ variant: "secondary", size: "lg" })}>
              Create a workspace
            </Link>
          </div>
        ) : (
          <>
            <PasteTextSource
              workspaceId={current.id}
              onDirty={setDirty}
              blocked={newDoc.isPending}
            />
            <WorkspaceSources workspace={current} />
          </>
        )}
      </div>
    </WorkspaceFrame>
  );
}

function WorkspaceSources({ workspace }: { workspace: Workspace }) {
  const sources = useQuery({
    queryKey: ["stacks", workspace.id],
    queryFn: ({ signal }) =>
      apiFetch<SourceSummary[]>(`/workspaces/${encodeURIComponent(workspace.id)}/stacks`, {
        signal,
      }),
  });
  if (sources.isPending) return <p role="status">Loading sources…</p>;
  if (sources.isError)
    return (
      <LoadError
        error={sources.error}
        next={stacksHref(workspace.id)}
        retry={() => void sources.refetch()}
        label="sources"
      />
    );
  if (!sources.data.length) return <p>No sources yet.</p>;
  return <SourceTable workspace={workspace} sources={sources.data} />;
}

/** How each kind of source reads in the Type column. */
const KIND_LABELS: Record<string, string> = { text: "Text", pdf: "PDF" };

function SourceTable({ workspace, sources }: { workspace: Workspace; sources: SourceSummary[] }) {
  return (
    <table className="w-full table-fixed border-collapse bg-surface-1 text-left text-sm">
      <caption className="sr-only">Sources in {workspace.name}</caption>
      <thead className="bg-surface-3 text-fg">
        <tr>
          <th scope="col" className="w-1/2 px-3 py-3">
            Source
          </th>
          <th scope="col" className="px-2 py-3">
            Type
          </th>
          <th scope="col" className="px-2 py-3 text-right">
            Chunks
          </th>
        </tr>
      </thead>
      <tbody>
        {sources.map((source) => (
          <tr key={source.id} className="border-b border-line">
            <th scope="row" className="px-3 py-0 font-medium text-fg [overflow-wrap:anywhere]">
              <Link
                href={sourceHref(source.id)}
                className="-mx-1 inline-flex min-h-11 items-center rounded px-1 underline-offset-4 hover:underline"
              >
                {source.title}
              </Link>
            </th>
            <td className="px-2 py-3 text-body">{KIND_LABELS[source.kind] ?? source.kind}</td>
            <td className="px-2 py-3 text-right tabular-nums text-body">{source.chunk_count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
