import assert from "node:assert/strict";
import { it } from "vitest";
import {
  dshToolCallDetail,
  dshToolCallTransformer,
  type DshToolCallSnapshot,
} from "./tool-call-detail";

// The snapshot Paseo builds from a dsh-acp tool_call: kind "other", title = tool name.
function dshCall(name: string, input: unknown, outputText?: string): DshToolCallSnapshot {
  const content = outputText === undefined
    ? undefined
    : [{ type: "content", content: { type: "text", text: outputText } }];
  return {
    id: "call-1",
    title: name,
    kind: "other",
    status: "completed",
    input: input as DshToolCallSnapshot["input"],
    output: content ? { content } : null,
    locations: [],
    content,
  };
}

function present(call: DshToolCallSnapshot): DshToolCallSnapshot {
  return dshToolCallTransformer.toolCall!(call, { sessionId: "session-1" });
}

it("shows bash as a shell row with its command, workdir and output", () => {
  assert.deepEqual(
    present(dshCall("bash", { command: "ls -la", description: "list", workdir: "/w" }, "a\nb")).detail,
    { type: "shell", command: "ls -la", cwd: "/w", output: "a\nb" },
  );
});

it("shows text reads with the requested range and result", () => {
  assert.deepEqual(present(dshCall("read", { file_path: "/w/a.ts", offset: 10, limit: 5 }, "x")).detail, {
    type: "read",
    filePath: "/w/a.ts",
    content: "x",
    offset: 10,
    limit: 5,
  });
});

it.each([
  { name: "write", input: { file_path: "a", content: "x" }, text: "Created file" },
  { name: "edit", input: { file_path: "a", old_string: "x", new_string: "y" }, text: "Updated" },
  { name: "read_image", input: { file_path: "a.png" }, text: "image follows" },
])("keeps $name raw from start through completion so Paseo can merge its result", ({ name, input, text }) => {
  const start = dshCall(name, input);
  start.status = "in_progress";
  const content: DshToolCallSnapshot["output"][] = [{ type: "content", content: { type: "text", text } }];
  if (name === "read_image") {
    content.push({ type: "content", content: { type: "image", mimeType: "image/png", data: "AA==" } });
  }
  const end: DshToolCallSnapshot = { ...start, status: "completed", content, output: { content } };
  // A raw completion cannot replace an earlier typed detail in Paseo 0.21.5.
  assert.equal(present(start), start);
  assert.equal(present(end), end);
});

it("shows grep, glob, web_search and web_fetch as search and fetch rows", () => {
  assert.deepEqual(present(dshCall("grep", { pattern: "foo", path: "/w" })).detail, {
    type: "search",
    query: "foo",
    toolName: "grep",
    content: undefined,
    filePaths: ["/w"],
  });
  assert.equal(present(dshCall("glob", { pattern: "**/*.ts" })).detail?.type, "search");
  assert.deepEqual(present(dshCall("web_search", { queries: ["a", "b"] })).detail, {
    type: "search",
    query: "a | b",
    toolName: "web_search",
    content: undefined,
  });
  assert.deepEqual(present(dshCall("web_fetch", { url: "https://example.com" })).detail, {
    type: "fetch",
    url: "https://example.com",
    prompt: undefined,
    result: undefined,
  });
});

it("leaves other tools, malformed input and real ACP kinds unchanged", () => {
  for (const call of [
    dshCall("job_output", { job_id: "j" }),
    dshCall("mcp__server__tool", { q: 1 }),
    dshCall("edit", { file_path: "a" }),
    dshCall("write", { file_path: "a" }),
    dshCall("web_search", { queries: ["ok", 42] }),
    dshCall("bash", "not json"),
    dshCall("bash", { description: "no command" }),
    { ...dshCall("bash", { command: "ls" }), kind: "execute" },
    { ...dshCall("bash", { command: "ls" }), detail: { type: "shell" as const, command: "x" } },
  ]) {
    assert.equal(present(call), call);
    assert.equal(dshToolCallDetail(call), undefined);
  }
});

it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("passes through %s", (name) => {
  const call = dshCall(name, {});
  assert.equal(present(call), call);
});

it("reads the full result from rawOutput on Paseo 0.17.0 through 0.17.3", () => {
  const text = "a".repeat(32_000) + " tail";
  const call = dshCall("bash", { command: "cat note" }, text);
  delete call.content;
  assert.deepEqual(present(call).detail, { type: "shell", command: "cat note", cwd: undefined, output: text });
});

it("keeps raw results with vendor metadata", () => {
  const call = { ...dshCall("bash", { command: "ls" }, "a"), output: { extra: "metadata" } };
  assert.equal(present(call), call);
});

it.each([
  ["read", { file_path: "image.png" }],
  ["pwsh", { command: "Get-Location", description: "Show current working directory" }],
] as const)("leaves running %s calls raw so a mixed result can replace them", (name, input) => {
  const start: DshToolCallSnapshot = { ...dshCall(name, input), status: "in_progress" };
  const content: DshToolCallSnapshot["output"][] = [
    { type: "content", content: { type: "text", text: "Output" } },
    { type: "content", content: { type: "image", mimeType: "image/png", data: "AA==" } },
  ];
  const live: DshToolCallSnapshot = { ...start, status: "completed", content, output: { content } };
  const replay = { ...live, output: { content: [{ type: "content", content: { type: "text", text: "[image]" } }], imageCount: 1 } };
  for (const call of [start, live, replay]) assert.equal(present(call), call);
});

it("keeps image descriptions and placeholders together during replay", () => {
  const content = ["one", "[image]"].map(text => ({ type: "content", content: { type: "text", text } }));
  const call = { ...dshCall("read_image", { file_path: "a.png" }, "one"), content, output: { content } };
  assert.equal(present(call), call);
});

it("joins multiple plain text blocks for typed rows", () => {
  const content = ["one", "two"].map(text => ({ type: "content", content: { type: "text", text } }));
  const call = { ...dshCall("bash", { command: "ls" }, "one"), content, output: { content } };
  assert.deepEqual(present(call).detail, { type: "shell", command: "ls", cwd: undefined, output: "one\ntwo" });
});
