/** A whole response body, saying how much has arrived as it does. */
export async function readAll(res: Response, onBytes?: (bytes: number) => void): Promise<Buffer> {
  if (!onBytes || !res.body) return Buffer.from(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    onBytes(chunk.byteLength);
  }
  return Buffer.concat(chunks);
}
