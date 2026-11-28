import assert from "node:assert/strict";
import { test } from "node:test";
import { showChunks } from "../lib/show-chunks.js";

test("git show output splits into the message and one chunk per file, each with its path", () => {
  const show = [
    "Add vectors",
    "",
    "Signed-off-by: Someone <someone@example.org>",
    "",
    "diff --git a/packages/x/test/vectors/match-number.json b/packages/x/test/vectors/match-number.json",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/packages/x/test/vectors/match-number.json",
    "@@ -0,0 +1 @@",
    '+{"clientVid": "did:key:z6Mk..."}',
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1 +1 @@",
    "+hello",
  ].join("\n");
  const chunks = showChunks(show);
  assert.deepEqual(chunks.map((c) => c.path), [undefined, "packages/x/test/vectors/match-number.json", "README.md"]);
  assert.match(chunks[0]!.text, /^Add vectors\n/);
  assert.match(chunks[1]!.text, /clientVid/);
  assert.doesNotMatch(chunks[2]!.text, /clientVid/, "a later file's chunk does not inherit the earlier file's lines");
  assert.match(chunks[2]!.text, /\+hello$/);
});

test("a commit with no file changes is one message chunk; an empty show is none", () => {
  assert.deepEqual(showChunks("Empty commit\n"), [{ text: "Empty commit\n" }]);
  assert.deepEqual(showChunks(""), []);
});
