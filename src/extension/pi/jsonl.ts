import { StringDecoder } from "node:string_decoder";

export interface JsonlSplitter {
  push(chunk: Buffer | Uint8Array | string): void;
  flush(): void;
}

/**
 * Strict JSONL framing as required by Pi: records are separated by LF (\n)
 * only. `readline` must not be used because it also splits on U+2028/U+2029,
 * which are valid inside JSON strings.
 */
export function createJsonlSplitter(onLine: (line: string) => void): JsonlSplitter {
  const decoder = new StringDecoder("utf8");
  let buffer = "";

  const emit = (raw: string): void => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length > 0) {
      onLine(line);
    }
  };

  return {
    push(chunk) {
      if (typeof chunk === "string") {
        buffer += chunk;
      } else {
        buffer += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      let index: number;
      while ((index = buffer.indexOf("\n")) !== -1) {
        emit(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    },
    flush() {
      buffer += decoder.end();
      if (buffer.length > 0) {
        emit(buffer);
        buffer = "";
      }
    },
  };
}
