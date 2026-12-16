"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { ReactNode } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import { docHref, docKey, getDoc, useWorkspaces, type Block, type Doc } from "./docs-api";
import { Markdown } from "./Markdown";
import { NewDocError, useNewDoc } from "./new-doc";
import { WorkspaceFrame } from "./WorkspaceFrame";

export interface DocScreenProps {
  docId: string;
  accountName?: string;
  /** `?edit=1`: a doc that was just created opens ready to write in. */
  startEditing?: boolean;
}

/** One doc in its workspace's frame (DESIGN.md, Layout). It opens in read mode. */
export function DocScreen({ docId, accountName }: DocScreenProps) {
  const doc = useQuery({ queryKey: docKey(docId), queryFn: ({ signal }) => getDoc(docId, signal) });
  const workspaces = useWorkspaces();
  const list = workspaces.data ?? [];
  const current = doc.data ? (list.find((w) => w.id === doc.data.workspace_id) ?? null) : null;
  const newDoc = useNewDoc(current?.id);

  let body: ReactNode;
  if (doc.isPending) {
    body = <p className="text-sm text-muted">Loading doc…</p>;
  } else if (doc.isError) {
    body = isMissing(doc.error) ? (
      <div className="flex flex-col items-start gap-4">
        <p className="text-body">This doc doesn&apos;t exist, or you don&apos;t have access to it.</p>
        <Link href="/docs" className={buttonVariants({ variant: "secondary", size: "lg" })}>
          Back to docs
        </Link>
      </div>
    ) : (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-body">
          Couldn&apos;t load this doc.
        </p>
        <Button type="button" variant="secondary" size="lg" onClick={() => void doc.refetch()}>
          Try again
        </Button>
      </div>
    );
  } else {
    body = <DocArticle doc={doc.data} />;
  }

  return (
    <WorkspaceFrame
      workspaces={list}
      current={current}
      accountName={accountName}
      location={doc.data?.title}
      onNewDoc={() => newDoc.mutate()}
      newDocPending={newDoc.isPending}
    >
      <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-6 py-12 sm:px-8 sm:py-16">
        {newDoc.isError && <NewDocError error={newDoc.error} next={docHref(docId)} />}
        {body}
      </div>
    </WorkspaceFrame>
  );
}

// A malformed id is refused with 422 before the lookup: it can't name a doc either.
function isMissing(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 422);
}

export const TITLE_CLASS =
  "text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg sm:text-5xl";

function isEmpty(blocks: Block[]): boolean {
  return blocks.every((block) => block.type === "text" && !block.markdown.trim());
}

function DocArticle({ doc }: { doc: Doc }) {
  return (
    <article className="flex flex-col gap-6">
      <h1 className={TITLE_CLASS}>{doc.title}</h1>
      {isEmpty(doc.blocks) ? (
        <p className="text-muted">This doc is empty.</p>
      ) : (
        doc.blocks.map((block) => <ReadBlock key={block.id} block={block} />)
      )}
    </article>
  );
}

export function ReadBlock({ block }: { block: Block }) {
  switch (block.type) {
    case "text":
      return <Markdown>{block.markdown}</Markdown>;
    case "image":
      // An https URL the API has checked; next/image would need every host listed.
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={block.src} alt={block.alt} className="h-auto w-full rounded-xl" />;
    case "widget":
      return (
        <div className="rounded-[14px] border border-line bg-surface-2 px-7 py-6 text-sm text-muted">
          This widget can&apos;t be shown yet.
        </div>
      );
  }
}
