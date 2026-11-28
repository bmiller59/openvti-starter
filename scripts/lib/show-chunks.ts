// Splits `git show --format=%B -U0` output into the commit message and one chunk per file, so a scan can apply a
// path's allow-list to the lines of that file's diff only.

export interface ShowChunk {
  /** The file the chunk is a diff of (the `b/` side); absent for the commit message before the first diff. */
  path?: string;
  text: string;
}

const HEADER = /^diff --git a\/.+? b\/(.+)$/;

export function showChunks(show: string): ShowChunk[] {
  const chunks: ShowChunk[] = [];
  let current: ShowChunk = { text: "" };
  const lines: string[] = [];
  const flush = () => {
    current.text = lines.join("\n");
    if (current.path !== undefined || current.text !== "") chunks.push(current);
    lines.length = 0;
  };
  for (const line of show.split("\n")) {
    const m = HEADER.exec(line);
    if (m) {
      flush();
      current = { path: m[1]!, text: "" };
    }
    lines.push(line);
  }
  flush();
  return chunks;
}
