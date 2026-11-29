/**
 * V6-CAR-01: read a provider JSON reply without letting an unbounded body through.
 * The declared Content-Length is checked first, then the stream is counted as it arrives,
 * so a reply larger than `maxBytes` is cancelled instead of buffered in full.
 */
export class ReplyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Provider reply larger than ${maxBytes} bytes`);
    this.name = "ReplyTooLargeError";
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- provider JSON, validated by the caller
export async function readJsonBounded(
  response: Pick<globalThis.Response, "headers" | "body" | "text">,
  maxBytes: number,
): Promise<any> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes)
    throw new ReplyTooLargeError(maxBytes);
  const body = response.body;
  if (!body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new ReplyTooLargeError(maxBytes);
    return JSON.parse(text);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ReplyTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
}
