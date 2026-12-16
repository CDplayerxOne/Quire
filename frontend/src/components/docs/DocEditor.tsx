"use client";

import { useId, type Ref } from "react";

import { FieldError } from "@/components/auth/FieldError";
import { cn } from "@/lib/utils";

import { ReadBlock, TITLE_CLASS } from "./DocBlocks";
import type { Block } from "./docs-api";

// The API's limits (backend/app/schemas/docs.py), so the browser stops typing
// rather than the save being refused.
const MAX_TITLE = 200;
const MAX_MARKDOWN = 200_000;

/** What's being edited: the title and the whole block list, in order. */
export interface DocDraft {
  title: string;
  blocks: Block[];
}

export interface DocEditorProps {
  draft: DocDraft;
  onChange: (draft: DocDraft) => void;
  /** Why the title can't be saved, shown under it; null when it's fine. */
  titleError: string | null;
  titleRef?: Ref<HTMLInputElement>;
}

/**
 * Edit mode (DESIGN.md, Edit mode): the title and each text block's markdown
 * source in a field. Images and widgets stay as they read; they can't be
 * edited here yet. Only a text block's markdown ever changes, so every block
 * keeps its id.
 */
export function DocEditor({ draft, onChange, titleError, titleRef }: DocEditorProps) {
  const titleId = useId();
  const titleErrorId = useId();
  // Text blocks are numbered among themselves: "Text block 2" is the second one.
  const textNumbers = new Map(
    draft.blocks.filter((block) => block.type === "text").map((block, i) => [block.id, i + 1]),
  );

  function setMarkdown(id: string, markdown: string) {
    onChange({
      ...draft,
      blocks: draft.blocks.map((block) =>
        block.id === id && block.type === "text" ? { ...block, markdown } : block,
      ),
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <label htmlFor={titleId} className="sr-only">
          Title
        </label>
        <input
          id={titleId}
          ref={titleRef}
          value={draft.title}
          onChange={(event) => onChange({ ...draft, title: event.target.value })}
          maxLength={MAX_TITLE}
          autoComplete="off"
          aria-invalid={titleError ? true : undefined}
          aria-describedby={titleError ? titleErrorId : undefined}
          className={cn(
            TITLE_CLASS,
            "w-full rounded-lg border border-transparent bg-transparent px-2 py-1 -mx-2 font-stretch-85% hover:border-line-strong",
            "aria-[invalid=true]:border-fg aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-fg aria-[invalid=true]:ring-inset",
          )}
        />
        {titleError && <FieldError id={titleErrorId}>{titleError}</FieldError>}
      </div>
      {draft.blocks.map((block) => {
        if (block.type !== "text") return <ReadBlock key={block.id} block={block} />;
        return (
          <TextBlockField
            key={block.id}
            label={`Text block ${textNumbers.get(block.id)}`}
            value={block.markdown}
            onChange={(markdown) => setMarkdown(block.id, markdown)}
          />
        );
      })}
    </div>
  );
}

function TextBlockField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={MAX_MARKDOWN}
        spellCheck
        // Grows with its content where field-sizing is supported; the min
        // height keeps it usable where it isn't.
        className="field-sizing-content min-h-40 w-full resize-y rounded-lg border border-line-strong bg-surface-1 px-4 py-3 text-base leading-[1.6] text-fg"
      />
    </div>
  );
}
