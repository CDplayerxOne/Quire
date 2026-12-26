/**
 * A parser for server-sent events read from a fetch body, after the WHATWG
 * "event stream interpretation" rules. EventSource can't send a POST body, so
 * Compose's stream is read with fetch and parsed here.
 *
 * Only `event` and `data` matter to Quire: `id` and `retry` are ignored, as
 * are comment lines (`: keep-alive`). An event is handed over only at the blank
 * line that ends it, so a stream cut off mid-event never yields half of one.
 */

export interface SseEvent {
  /** The event's name; "message" when it gave none. */
  event: string;
  data: string;
}

export interface SseParser {
  /** Feeds the next piece of decoded text; it may end anywhere, even mid-line. */
  push(chunk: string): void;
}

const LINE_END = /\r\n|\r|\n/g;

export function createSseParser(onEvent: (event: SseEvent) => void): SseParser {
  let partial = "";
  // A chunk that ended on CR: if the next one starts with LF, that LF is the
  // rest of the same CRLF, not a second (blank) line.
  let skipLeadingLf = false;
  let eventName = "";
  let dataLines: string[] = [];

  function line(text: string) {
    if (text === "") {
      if (dataLines.length) onEvent({ event: eventName || "message", data: dataLines.join("\n") });
      eventName = "";
      dataLines = [];
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
  }

  return {
    push(chunk) {
      // An empty chunk changes nothing, and mustn't forget a CR left waiting.
      if (chunk === "") return;
      if (skipLeadingLf && chunk.startsWith("\n")) chunk = chunk.slice(1);
      skipLeadingLf = false;
      const text = partial + chunk;
      let start = 0;
      for (const match of text.matchAll(LINE_END)) {
        line(text.slice(start, match.index));
        start = match.index + match[0].length;
      }
      partial = text.slice(start);
      skipLeadingLf = text.endsWith("\r");
    },
  };
}
