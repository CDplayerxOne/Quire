import { describe, expect, it } from "vitest";

import { createSseParser, type SseEvent } from "./sse";

function parse(...chunks: string[]): SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createSseParser((event) => events.push(event));
  for (const chunk of chunks) parser.push(chunk);
  return events;
}

describe("createSseParser", () => {
  it("dispatches an event at a blank line", () => {
    expect(parse('event: progress\ndata: {"step":"reading"}\n')).toEqual([]);
    expect(parse('event: progress\ndata: {"step":"reading"}\n\n')).toEqual([
      { event: "progress", data: '{"step":"reading"}' },
    ]);
  });

  it("joins multi-line data with newlines", () => {
    expect(parse("event: done\ndata: one\ndata: two\ndata:\ndata: four\n\n")).toEqual([
      { event: "done", data: "one\ntwo\n\nfour" },
    ]);
  });

  it("handles CRLF, LF and CR, including a CRLF split across chunks", () => {
    expect(parse("data: a\r\n\r\ndata: b\n\ndata: c\r\rdata: d\r", "\n\r", "\n")).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "b" },
      { event: "message", data: "c" },
      { event: "message", data: "d" },
    ]);
  });

  it("doesn't take a CR at the end of a chunk and an LF at the start of the next for two line ends", () => {
    // If the split CRLF counted as two line ends, "data: x" would be dispatched alone.
    expect(parse("data: x\r", "\ndata: y\r", "\n\r\n")).toEqual([
      { event: "message", data: "x\ny" },
    ]);
  });

  it("keeps a CR and LF split by an empty chunk as one line end", () => {
    // A chunk can decode to "" (only the first bytes of a multi-byte character).
    expect(parse("data: x\r", "", "\ndata: y\r", "", "\n\r\n")).toEqual([
      { event: "message", data: "x\ny" },
    ]);
  });

  it("handles a field split across chunks", () => {
    expect(parse("ev", "ent: do", "ne\nda", 'ta: {"a"', ":1}\n", "\n")).toEqual([
      { event: "done", data: '{"a":1}' },
    ]);
  });

  it("ignores comments, id and retry", () => {
    expect(
      parse(": keep-alive\n\n", "id: 7\nretry: 100\n: note\nevent: done\ndata: ok\n\n"),
    ).toEqual([{ event: "done", data: "ok" }]);
  });

  it("doesn't dispatch a block that holds no data", () => {
    expect(parse("event: progress\n\n")).toEqual([]);
  });

  it("defaults the event name to message", () => {
    expect(parse("data: hi\n\n")).toEqual([{ event: "message", data: "hi" }]);
  });

  it("drops an event with no closing blank line", () => {
    expect(parse("data: one\n\ndata: two\n", "data: three")).toEqual([
      { event: "message", data: "one" },
    ]);
  });

  it("strips one leading space only", () => {
    expect(parse("event:  done\ndata:  two spaces\ndata:none\n\n")).toEqual([
      { event: " done", data: " two spaces\nnone" },
    ]);
  });

  it("treats a line with no colon as a field with an empty value", () => {
    expect(parse("data\ndata: x\n\n")).toEqual([{ event: "message", data: "\nx" }]);
  });
});
