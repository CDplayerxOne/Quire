import { Markdown } from "./Markdown";
import type { Block } from "./docs-api";

/** The doc title's type (DESIGN.md, Typography): 48/1.05, 34 on phones. */
export const TITLE_CLASS =
  "text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg sm:text-5xl";

/**
 * Lens's trace mark (DESIGN.md, Lens marks): a dotted underline, 1.5px thick,
 * offset 5px. Set on the block's root, it carries down to all its text.
 */
export const TRACE_CLASS =
  "underline decoration-dotted decoration-trace decoration-[length:1.5px] underline-offset-[5px]";

/**
 * A block as it reads. Images and widgets look the same in edit mode.
 * `traced` marks a text block Lens has traced to Stacks.
 */
export function ReadBlock({ block, traced = false }: { block: Block; traced?: boolean }) {
  switch (block.type) {
    case "text":
      return <Markdown className={traced ? TRACE_CLASS : undefined}>{block.markdown}</Markdown>;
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
