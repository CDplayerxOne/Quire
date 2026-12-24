import { act, render, screen } from "@testing-library/react";
import { useRef, type RefObject } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useTextSelection } from "./use-text-selection";

function Harness({ long = "" }: { long?: string }) {
  const article = useRef<HTMLElement>(null);
  const selection = useTextSelection(article);
  return (
    <>
      <article ref={article}>
        <div data-block-id="b1" data-block-type="text" className="contents">
          <p>
            Pages map to <em>frames</em>.
          </p>
        </div>
        <div data-block-id="b2" data-block-type="image" className="contents">
          <figure>
            <figcaption>A TLB lookup</figcaption>
          </figure>
        </div>
        <div data-block-id="b3" data-block-type="text" className="contents">
          <p>A small cache.{long}</p>
        </div>
      </article>
      <p>Outside the doc.</p>
      <output aria-label="Selection">{selection ? `${selection.blockId}|${selection.text}` : ""}</output>
    </>
  );
}

/** Selects from the start of `from`'s text to the end of `to`'s, as a reader dragging would. */
function select(from: Node, to: Node = from, startOffset = 0, endOffset?: number) {
  const range = document.createRange();
  range.setStart(from, startOffset);
  range.setEnd(to, endOffset ?? (to.textContent ?? "").length);
  act(() => {
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

function textOf(text: string): Node {
  return screen.getByText(text, { exact: false }).firstChild!;
}

/** Selects the whole paragraph that starts with `start`, across its text nodes. */
function selectParagraph(start: string) {
  const paragraph = screen.getByText(start, { exact: false });
  select(paragraph.firstChild!, paragraph.lastChild!);
}

const output = () => screen.getByLabelText("Selection");

afterEach(() => {
  document.getSelection()?.removeAllRanges();
});

describe("useTextSelection", () => {
  it("reports a selection inside one text block", () => {
    render(<Harness />);
    // From inside the paragraph's first text node to the end of the <em>.
    select(textOf("Pages map to"), screen.getByText("frames").firstChild!, 6);
    expect(output()).toHaveTextContent("b1|map to frames");
  });

  it("clears once the selection collapses", () => {
    render(<Harness />);
    select(textOf("A small cache."));
    expect(output()).toHaveTextContent("b3|A small cache.");
    act(() => {
      document.getSelection()!.collapseToStart();
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(output()).toBeEmptyDOMElement();
  });

  it("reads the selection again when the page scrolls, so its place stays current", () => {
    render(<Harness />);
    const range = document.createRange();
    range.selectNodeContents(textOf("A small cache."));
    act(() => {
      document.getSelection()!.addRange(range);
      window.dispatchEvent(new Event("scroll"));
    });
    expect(output()).toHaveTextContent("b3|A small cache.");
  });

  it("ignores selections across blocks", () => {
    render(<Harness />);
    select(textOf("Pages map to"), textOf("A small cache."));
    expect(output()).toBeEmptyDOMElement();
  });

  it("keeps a selection that ends at the start of the next block, as a triple-click does", () => {
    render(<Harness />);
    const paragraph = screen.getByText("Pages map to", { exact: false });
    const next = paragraph.closest("[data-block-id]")!.nextElementSibling!;
    const range = document.createRange();
    range.setStart(paragraph.firstChild!, 0);
    range.setEnd(next, 0);
    act(() => {
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(output()).toHaveTextContent("b1|Pages map to frames.");
  });

  it("keeps a selection that starts at the very end of the block before", () => {
    render(<Harness />);
    const caption = textOf("A TLB lookup");
    select(caption, textOf("A small cache."), (caption.textContent ?? "").length);
    expect(output()).toHaveTextContent("b3|A small cache.");
  });

  it("reads a selection already made when it starts watching", () => {
    // The floating Ask mounts again after a thread closes, with the selection still there.
    function Late({ watching }: { watching: boolean }) {
      const article = useRef<HTMLElement>(null);
      return (
        <>
          <article ref={article}>
            <div data-block-id="b1" data-block-type="text" className="contents">
              <p>Pages map to frames.</p>
            </div>
          </article>
          {watching && <Watcher article={article} />}
        </>
      );
    }
    function Watcher({ article }: { article: RefObject<HTMLElement | null> }) {
      const selection = useTextSelection(article);
      return (
        <output aria-label="Selection">
          {selection ? `${selection.blockId}|${selection.text}` : ""}
        </output>
      );
    }
    const { rerender } = render(<Late watching={false} />);
    const range = document.createRange();
    range.selectNodeContents(textOf("Pages map to frames."));
    document.getSelection()!.addRange(range);
    rerender(<Late watching />);
    expect(output()).toHaveTextContent("b1|Pages map to frames.");
  });

  it("ignores selections in images or widgets", () => {
    render(<Harness />);
    select(textOf("A TLB lookup"));
    expect(output()).toBeEmptyDOMElement();
  });

  it("ignores selections outside the doc", () => {
    render(<Harness />);
    select(textOf("Outside the doc."));
    expect(output()).toBeEmptyDOMElement();
  });

  it("ignores more than 5,000 code points", () => {
    // "A small cache." is 14 code points: 4,987 emoji more is 5,001. Each emoji is
    // two UTF-16 units, so counting units would refuse far shorter selections.
    const { unmount } = render(<Harness long={"😀".repeat(4987)} />);
    selectParagraph("A small cache.");
    expect(output()).toBeEmptyDOMElement();
    unmount();

    render(<Harness long={"😀".repeat(4986)} />);
    selectParagraph("A small cache.");
    expect(output().textContent).toMatch(/^b3\|A small cache\./);
  });

  it("ignores an empty selection", () => {
    render(<Harness />);
    const node = textOf("A small cache.");
    select(node, node, 2, 2);
    expect(output()).toBeEmptyDOMElement();
    // Only spaces selected reads as nothing too.
    select(textOf("Pages map to"), textOf("Pages map to"), 5, 6);
    expect(output()).toBeEmptyDOMElement();
  });
});
