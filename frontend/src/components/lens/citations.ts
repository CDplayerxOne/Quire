/*
 * What a citation needs to show and link: a subset of the Ask API's citation
 * (backend/README.md, Ask API). A citation points at whole Stacks chunks, so
 * its link opens those chunks marked on the source page.
 */
export interface CitationRef {
  source_id: string;
  source_title: string;
  /** The cited Stacks chunks, in the order the source holds them. */
  chunk_ids: string[];
  /** The cited passage as our own source text has it, cut short: shown as plain text. */
  excerpt: string;
}
