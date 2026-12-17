import { Markdown } from "./Markdown";
import type { Block } from "./docs-api";

/** The doc title's type (DESIGN.md, Typography): 48/1.05, 34 on phones. */
export const TITLE_CLASS =
  "text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] text-fg sm:text-5xl";

/** A block as it reads. Images and widgets look the same in edit mode. */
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
