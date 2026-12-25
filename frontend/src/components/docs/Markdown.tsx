import type { ComponentProps, ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/lib/utils";

/*
 * A text block's markdown in the reading column (DESIGN.md, Typography).
 * Raw HTML is never rendered (`skipHtml`), react-markdown's default URL
 * transform empties javascript: and other unsafe link targets, and images
 * show only from https URLs.
 */

type Level = 2 | 3 | 4 | 5 | 6;

const HEADING_STYLES: Record<Level, string> = {
  2: "mt-10 mb-3 text-[22px] leading-[1.2] tracking-[-0.01em] sm:text-[26px]",
  3: "mt-8 mb-2 text-[19px] leading-[1.25] sm:text-xl",
  4: "mt-6 mb-2 text-[17.5px] leading-[1.3]",
  5: "mt-6 mb-2 text-base leading-[1.3]",
  6: "mt-6 mb-2 text-[15px] leading-[1.3] text-body",
};

// The doc's title is the page's only h1, so every heading in a block moves
// down one level; there's no h7, so the smallest stays an h6.
function heading(level: Level) {
  const Tag = `h${level}` as const;
  return function Heading({ children }: { children?: ReactNode }) {
    return (
      <Tag className={cn("font-semibold text-fg first:mt-0", HEADING_STYLES[level])}>
        {children}
      </Tag>
    );
  };
}

function Anchor({ href, children }: ComponentProps<"a">) {
  // An unsafe target comes through emptied: keep the text, drop the link.
  if (!href) return <span>{children}</span>;
  return (
    <a href={href} className="text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg">
      {children}
    </a>
  );
}

function Image({ src, alt }: ComponentProps<"img">) {
  // Like image blocks, only https images: no tracking pixels over http, and no
  // relative URLs that would call Quire's own routes with the reader's cookies.
  if (typeof src !== "string" || !src.startsWith("https://")) {
    return alt ? <span>{alt}</span> : null;
  }
  // An image in a block's markdown can come from any host, which next/image
  // would need listed.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt ?? ""} className="h-auto max-w-full rounded-xl" />;
}

const components: Components = {
  h1: heading(2),
  h2: heading(3),
  h3: heading(4),
  h4: heading(5),
  h5: heading(6),
  h6: heading(6),
  p: ({ children }) => <p className="my-4 first:mt-0 last:mb-0">{children}</p>,
  a: ({ href, children }) => <Anchor href={href}>{children}</Anchor>,
  img: ({ src, alt }) => <Image src={src} alt={alt} />,
  ul: ({ children }) => <ul className="my-4 list-disc pl-6">{children}</ul>,
  ol: ({ children }) => <ol className="my-4 list-decimal pl-6">{children}</ol>,
  li: ({ children }) => <li className="my-1 pl-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-4 border-l-2 border-line-strong pl-4 text-secondary">{children}</blockquote>
  ),
  hr: () => <hr className="my-8 border-line" />,
  pre: ({ children }) => (
    <pre className="my-4 overflow-x-auto rounded-xl bg-surface-3 px-4 py-3 text-sm leading-relaxed [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  code: ({ children }) => (
    <code className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[0.88em]">{children}</code>
  ),
  table: ({ children }) => (
    <div className="my-4 overflow-x-auto">
      <table className="w-full border-collapse text-[15px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-line-strong bg-surface-3 px-3 py-2 text-left font-semibold text-fg">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-b border-line px-3 py-2">{children}</td>,
  strong: ({ children }) => <strong className="font-semibold text-fg">{children}</strong>,
};

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("text-[16.5px] leading-[1.7] text-body sm:text-[17.5px]", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
