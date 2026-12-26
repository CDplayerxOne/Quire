"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { SignInAgain } from "@/components/docs/SignInAgain";
import { WorkspaceFrame } from "@/components/docs/WorkspaceFrame";
import { stacksHref, useWorkspaces, type Workspace } from "@/components/docs/docs-api";
import { NewDocError, useNewDoc } from "@/components/docs/new-doc";
import { Button, buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import {
  chunkIdsFromParam,
  getSource,
  indexSource,
  kindLabel,
  passageRange,
  removeSource,
  sourceHref,
  sourceKey,
  splitAtPassage,
  type SourceRead,
} from "./stacks-api";

/** While a source is indexing, check every 3 s, for at most 40 checks (2 minutes). */
const POLL_MS = 3000;
const MAX_POLLS = 40;

const STATUS_WORDS = { pending: "Indexing…", indexed: "Indexed", failed: "Not indexed" } as const;

function status(error: unknown): number {
  return error instanceof ApiError ? error.status : 0;
}

export interface SourceScreenProps {
  sourceId: string;
  accountName?: string;
}

/** One Stacks source in its workspace's frame: read it, index it again, remove it. */
export function SourceScreen({ sourceId, accountName }: SourceScreenProps) {
  // The workspace a removed source was in, so the frame keeps it until the list opens.
  const [removedFrom, setRemovedFrom] = useState<string | null>(null);
  const removed = removedFrom !== null;
  // The check count when the source was first seen indexing, so polling stops after MAX_POLLS.
  const pendingFrom = useRef<number | null>(null);
  const source = useQuery({
    queryKey: sourceKey(sourceId),
    queryFn: ({ signal }) => getSource(sourceId, signal),
    // Once it's gone, nothing should ask for it again before the page changes.
    enabled: !removed,
    refetchInterval: (query) => {
      const { data, dataUpdateCount, errorUpdateCount } = query.state;
      if (data?.index_status !== "pending") {
        pendingFrom.current = null;
        return false;
      }
      // Failed checks count too: a server that keeps failing mustn't be asked forever.
      const checks = dataUpdateCount + errorUpdateCount;
      pendingFrom.current ??= checks;
      return checks - pendingFrom.current < MAX_POLLS ? POLL_MS : false;
    },
  });
  const workspaces = useWorkspaces();
  const list = workspaces.data ?? [];

  if (removed) {
    return (
      <WorkspaceFrame
        active="stacks"
        workspaces={list}
        current={list.find((w) => w.id === removedFrom) ?? null}
        accountName={accountName}
        location="Stacks"
      >
        <Column>
          <p role="status" className="text-body">
            Removed from Stacks.
          </p>
        </Column>
      </WorkspaceFrame>
    );
  }

  if (source.data) {
    return (
      <LoadedSource
        source={source.data}
        workspaces={list}
        current={list.find((w) => w.id === source.data.workspace_id) ?? null}
        accountName={accountName}
        onRemoved={() => setRemovedFrom(source.data.workspace_id)}
      />
    );
  }

  const next = sourceHref(sourceId);
  return (
    <WorkspaceFrame active="stacks" workspaces={list} current={null} accountName={accountName}>
      <Column>
        {source.isPending ? (
          <p className="text-sm text-muted">Loading source…</p>
        ) : status(source.error) === 401 ? (
          <p role="alert" className="text-body">
            Your session ended. <SignInAgain next={next} />.
          </p>
        ) : [404, 422].includes(status(source.error)) ? (
          // A malformed id is refused with 422 before the lookup: it can't name a source either.
          <div className="flex flex-col items-start gap-4">
            <p className="text-body">This source isn&apos;t in your Stacks. It may have been removed.</p>
            <Link href="/stacks" className={buttonVariants({ variant: "secondary", size: "lg" })}>
              Back to Stacks
            </Link>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-body">
              Couldn&apos;t load this source. Check your connection and try again.
            </p>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={source.isFetching}
              onClick={() => void source.refetch()}
            >
              Try again
            </Button>
          </div>
        )}
      </Column>
    </WorkspaceFrame>
  );
}

function Column({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-[680px] min-w-0 flex-col items-start gap-6 px-6 py-12 sm:px-8 sm:py-16">
      {children}
    </div>
  );
}

function LoadedSource({
  source,
  workspaces,
  current,
  accountName,
  onRemoved,
}: {
  source: SourceRead;
  workspaces: Workspace[];
  current: Workspace | null;
  accountName?: string;
  onRemoved: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const newDoc = useNewDoc(current?.id);
  const listHref = stacksHref(source.workspace_id);
  const next = sourceHref(source.id);

  const reindex = useMutation({
    mutationFn: () => indexSource(source.id),
    // Its answer reads "pending", which starts the checks again.
    onSuccess: (updated) => queryClient.setQueryData(sourceKey(source.id), updated),
  });

  return (
    <WorkspaceFrame
      active="stacks"
      workspaces={workspaces}
      current={current}
      accountName={accountName}
      location="Stacks"
      onNewDoc={() => newDoc.mutate()}
      newDocPending={newDoc.isPending || newDoc.isSuccess}
    >
      <Column>
        <Link
          href={listHref}
          className="-ml-1 inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-medium text-body hover:text-fg"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to Stacks
        </Link>
        {newDoc.isError && <NewDocError error={newDoc.error} next={next} />}
        <div className="flex w-full min-w-0 flex-col gap-2">
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg [overflow-wrap:anywhere] sm:text-5xl">
            {source.title}
          </h1>
          <p className="text-[13px] text-muted">
            {kindLabel(source.kind)} · {source.chunk_count}{" "}
            {source.chunk_count === 1 ? "chunk" : "chunks"}
          </p>
        </div>

        {source.index_status && (
          <div className="flex flex-col items-start gap-3">
            <div role="status" className="flex flex-col gap-1 text-sm">
              <p className="font-medium text-fg">{STATUS_WORDS[source.index_status]}</p>
              {source.index_status === "failed" && source.index_error && (
                <p className="text-body">{source.index_error}</p>
              )}
            </div>
            {source.index_status === "failed" && (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                disabled={reindex.isPending}
                onClick={() => reindex.mutate()}
              >
                {reindex.isPending ? "Indexing…" : "Index again"}
              </Button>
            )}
            {reindex.isError && (
              <p role="alert" className="text-sm text-body">
                {status(reindex.error) === 401 ? (
                  <>
                    Your session ended. <SignInAgain next={next} />.
                  </>
                ) : (
                  "Couldn't start indexing. Check your connection and try again."
                )}
              </p>
            )}
          </div>
        )}

        <SourceText source={source} />

        <RemoveSource
          source={source}
          next={next}
          onRemoved={() => {
            onRemoved();
            queryClient.removeQueries({ queryKey: sourceKey(source.id), exact: true });
            void queryClient.invalidateQueries({ queryKey: ["stacks", source.workspace_id] });
            router.replace(listHref);
          }}
        />
      </Column>
    </WorkspaceFrame>
  );
}

/**
 * The source's text, with the passage a citation links to (`?chunks=`) marked,
 * focused and scrolled to. When a cited chunk is gone, the passage has changed.
 */
function SourceText({ source }: { source: SourceRead }) {
  const param = useSearchParams().get("chunks");
  const cited = chunkIdsFromParam(param);
  const range = cited.length > 0 ? passageRange(source, cited) : null;
  const changed = cited.length > 0 && (range === null || range.missing);
  const mark = useRef<HTMLElement>(null);
  // Focus the passage once per link, not again each time the source is checked.
  const shownFor = useRef<string | null>(null);
  const linkKey = range ? `${source.id}?${param}` : null;

  useEffect(() => {
    if (!linkKey || shownFor.current === linkKey || !mark.current) return;
    shownFor.current = linkKey;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    mark.current.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
    mark.current.focus({ preventScroll: true });
  }, [linkKey]);

  const [before, passage, after] = range ? splitAtPassage(source.text, range) : [source.text];
  return (
    <>
      {changed && (
        <p role="status" className="text-sm text-body">
          This passage has changed since it was cited. Here&apos;s the source as it is now.
        </p>
      )}
      {/* Plain text, never markup: citation offsets point into this exact text. */}
      <p className="w-full min-w-0 text-[16.5px] leading-[1.7] whitespace-pre-wrap text-body [overflow-wrap:anywhere] sm:text-[17.5px]">
        {range ? (
          <>
            {before}
            <span className="sr-only">Cited passage: </span>
            <mark
              ref={mark}
              id="cited-passage"
              tabIndex={-1}
              // Focus is set by script on arrival, so the ring is shown on :focus, not only :focus-visible.
              className="rounded-sm bg-accent-surface text-fg focus:outline-2 focus:outline-offset-2 focus:outline-accent"
            >
              {passage}
            </mark>
            <span className="sr-only">, end of cited passage</span>
            {after}
          </>
        ) : (
          before
        )}
      </p>
    </>
  );
}

function RemoveSource({
  source,
  next,
  onRemoved,
}: {
  source: SourceRead;
  next: string;
  onRemoved: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const questionId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // Where focus goes once the next render has put it on the page.
  const focusNext = useRef<"cancel" | "trigger" | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === "cancel") cancel.current?.focus();
    if (target === "trigger") trigger.current?.focus();
  }, [confirming]);

  const remove = useMutation({
    mutationFn: async () => {
      try {
        await removeSource(source.id);
      } catch (error) {
        // Already gone is what was asked for.
        if (status(error) !== 404) throw error;
      }
    },
    onSuccess: onRemoved,
  });

  if (!confirming) {
    return (
      <Button
        ref={trigger}
        type="button"
        variant="secondary"
        size="lg"
        onClick={() => {
          focusNext.current = "cancel";
          remove.reset();
          setConfirming(true);
        }}
      >
        Remove from Stacks
      </Button>
    );
  }

  return (
    // Focus opens on Cancel, so the group carries the question as its name.
    <div
      role="group"
      aria-labelledby={questionId}
      className="flex w-full flex-col items-start gap-3 border-t border-line pt-6"
    >
      <p id={questionId} className="text-sm text-fg [overflow-wrap:anywhere]">
        Remove “{source.title}” from Stacks? This can&apos;t be undone.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="destructive"
          size="lg"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          {remove.isPending ? "Removing…" : "Remove from Stacks"}
        </Button>
        <Button
          ref={cancel}
          type="button"
          variant="secondary"
          size="lg"
          disabled={remove.isPending}
          onClick={() => {
            focusNext.current = "trigger";
            setConfirming(false);
          }}
        >
          Cancel
        </Button>
      </div>
      {remove.isError && (
        <p role="alert" className="text-sm text-body">
          {status(remove.error) === 401 ? (
            <>
              Your session ended. <SignInAgain next={next} />.
            </>
          ) : (
            "Couldn't remove this source. Check your connection and try again."
          )}
        </p>
      )}
    </div>
  );
}
