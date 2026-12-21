import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeReplayFixture } from "../tests/replay-fixture";
import type {
  AcpStream,
  AcpStreamMessage,
} from "@getpaseo/plugin/server/acp";
import {
  assertSupportedNodeVersion,
  compareSemver,
  createAcpCompatibilityStream,
  extractDshVersion,
  isSupportedDshVersion,
  parseSemver,
  redactDiagnostic,
  type AcpStreamOwner,
} from "./dsh-compatibility";
import { dshToolCallTransformer, type DshToolCallSnapshot } from "./tool-call-detail";

interface MemoryTransport {
  source: AcpStream;
  input: ReadableStreamDefaultController<AcpStreamMessage>;
  writes: AcpStreamMessage[];
  owner: AcpStreamOwner;
  close: ReturnType<typeof vi.fn>;
}

function memoryTransport(): MemoryTransport {
  let input: ReadableStreamDefaultController<AcpStreamMessage> | undefined;
  const writes: AcpStreamMessage[] = [];
  const source: AcpStream = {
    readable: new ReadableStream<AcpStreamMessage>({
      start(controller) {
        input = controller;
      },
    }),
    writable: new WritableStream<AcpStreamMessage>({
      write(message) {
        writes.push(message);
      },
    }),
  };
  const close = vi.fn(async () => undefined);
  const owner: AcpStreamOwner = {
    close,
    onFailure() {
      return () => undefined;
    },
  };
  return {
    source,
    input: input as ReadableStreamDefaultController<AcpStreamMessage>,
    writes,
    owner,
    close,
  };
}

function frame(value: unknown): AcpStreamMessage {
  return value as AcpStreamMessage;
}

async function readMessage(
  reader: ReadableStreamDefaultReader<AcpStreamMessage>,
): Promise<AcpStreamMessage> {
  const result = await reader.read();
  if (result.done) {
    throw new Error("memory ACP stream ended");
  }
  return result.value;
}

// DSH's published dsh-tool-pwsh renderer returns text blocks. A nonzero
// process exit still completes the ACP call. Tool errors use "failed".
it.each([
  ["success", "completed", {}, "hello\r\n"],
  ["nonzero exit", "completed", {}, "[stderr]\nfailed\r\n[exit code: 1]"],
  ["tool failure", "failed", {}, "PowerShell could not start"],
  ["background job", "completed", { run_in_background: true }, "started background job job-1"],
  ["timeout promotion", "completed", { timeoutMs: 1000 },
    "hello\r\n[still running after 1000ms; moved to background job job-1]"],
] as const)("shows live pwsh %s as a shell row", async (_case, status, options, output) => {
  const transport = memoryTransport();
  const { managed, reader } = await handshake(transport, {});
  const command = "Get-Location";
  const workdir = "C:\\workspace";
  const rawInput = { command, description: "Show current working directory", workdir, ...options };
  const content = [{ type: "content", content: { type: "text", text: output } }];
  const start = {
    sessionUpdate: "tool_call", toolCallId: "pwsh-1", title: "pwsh", kind: "other",
    status: "in_progress", rawInput,
  } as const;
  const finish = { sessionUpdate: "tool_call_update", toolCallId: start.toolCallId, status, content };
  try {
    for (const update of [start, finish]) {
      transport.input.enqueue(frame({
        jsonrpc: "2.0", method: "session/update", params: { sessionId: "native-1", update },
      }));
    }
    const started = await readMessage(reader) as { params: { update: typeof start } };
    const finished = await readMessage(reader) as {
      params: { update: typeof finish & { rawOutput: { content: typeof content } } };
    };
    expect(started.params.update).toEqual(start);
    expect(finished.params.update).toEqual({ ...finish, rawOutput: { content } });
    const call: DshToolCallSnapshot = {
      id: started.params.update.toolCallId, title: started.params.update.title,
      kind: started.params.update.kind, input: started.params.update.rawInput,
      status: started.params.update.status, output: null, locations: [],
    };
    const present = dshToolCallTransformer.toolCall!;
    expect(present(call, { sessionId: "native-1" })).toBe(call);
    expect(present({
      ...call, status: finished.params.update.status, output: finished.params.update.rawOutput,
    }, { sessionId: "native-1" })).toMatchObject({
      detail: { type: "shell", command, cwd: workdir, output },
    });
  } finally {
    await managed.close();
  }
});

it("keeps live tool image data and emits the same preview surface as replay", async () => {
  const home = await mkdtemp(join(tmpdir(), "dsh-live-image-"));
  vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", home);
  const transport = memoryTransport();
  const { managed, reader } = await handshake(transport, {});
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII=";
  const content = [
    { type: "content", content: { type: "text", text: "Rendered chart" } },
    { type: "content", content: { type: "image", mimeType: "image/png", data } },
    { type: "content", content: { type: "image", mimeType: "image/png", data: "corrupt" } },
  ];
  try {
    transport.input.enqueue(frame({
      jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "native-1", update: {
          sessionUpdate: "tool_call_update", toolCallId: "chart", status: "completed", content,
        },
      },
    }));
    const nextFrame = frame({ jsonrpc: "2.0", id: 2, result: {} });
    transport.input.enqueue(nextFrame);
    expect(await readMessage(reader)).toMatchObject({ params: { update: { rawOutput: { content } } } });
    const preview = await readMessage(reader) as any;
    expect(preview.params.update).toMatchObject({
      sessionUpdate: "agent_message_chunk", messageId: "replay:tool-image:chart:0", content: { type: "text" },
    });
    const uri = /!\[Image\]\((file:\/\/\/[^)]+)\)/.exec(preview.params.update.content.text)?.[1];
    expect(uri).toBeDefined();
    expect(await readFile(fileURLToPath(uri!))).toEqual(Buffer.from(data, "base64"));
    expect(await readMessage(reader)).toMatchObject({ params: { update: {
      messageId: "replay:tool-image:chart:1", content: { text: "[image output unavailable]" },
    } } });
    expect(await readMessage(reader)).toEqual(nextFrame);
  } finally {
    await managed.close();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});

it("adds profile guidance to an initialize error while retaining its code and redacting its data", async () => {
  const transport = memoryTransport();
  const managed = createAcpCompatibilityStream(
    transport.source, transport.owner, undefined, undefined, undefined, () => "startup guidance",
  );
  const writer = managed.writable.getWriter();
  const reader = managed.readable.getReader();
  try {
    await writer.write(frame({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }));
    transport.input.enqueue(frame({
      jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Bad profile config", data: { token: "private" } },
    }));
    expect(await readMessage(reader)).toMatchObject({
      error: { code: -32000, message: expect.stringMatching(/Bad profile config.*--dump-config/), data: { token: "[redacted]" } },
    });
  } finally {
    await managed.close();
  }
});

async function handshake(
  transport: MemoryTransport,
  capabilities: Record<string, unknown>,
  replayEnv?: Readonly<Record<string, string>>,
  onReplayFailure?: Parameters<typeof createAcpCompatibilityStream>[4],
): Promise<{
  managed: ReturnType<typeof createAcpCompatibilityStream>;
  writer: WritableStreamDefaultWriter<AcpStreamMessage>;
  reader: ReadableStreamDefaultReader<AcpStreamMessage>;
}> {
  const managed = createAcpCompatibilityStream(
    transport.source,
    transport.owner,
    undefined,
    replayEnv,
    onReplayFailure,
  );
  const writer = managed.writable.getWriter();
  const reader = managed.readable.getReader();
  await writer.write(
    frame({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1 },
    }),
  );
  transport.input.enqueue(
    frame({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: 1,
        agentCapabilities: capabilities,
      },
    }),
  );
  await readMessage(reader);
  return { managed, writer, reader };
}

const runs = { numRuns: 200 };
const numericIdentifier = fc.oneof(
  fc.nat().map(String),
  fc.bigInt({ min: 0n, max: 10n ** 320n }).map(String),
);
const prereleaseIdentifier = fc.oneof(numericIdentifier, fc.stringMatching(/^r[0-9A-Za-z-]{0,10}$/));
const prerelease = fc.array(prereleaseIdentifier, { maxLength: 4 })
  .map(parts => parts.length ? "-" + parts.join(".") : "");
const build = fc.stringMatching(/^\+[0-9A-Za-z-]{1,10}$/);
const core = fc.tuple(numericIdentifier, numericIdentifier, numericIdentifier)
  .map(parts => parts.join("."));
const version = fc.tuple(core, prerelease, build).map(parts => parts.join(""));

it.each([
  ["9007199254740992.0.0", "9007199254740993.0.0"],
  ["1.0.0-rc.9007199254740992", "1.0.0-rc.9007199254740993"],
])("compares %s below %s without losing integer precision", (a, b) => {
  expect(compareSemver(parseSemver(a)!, parseSemver(b)!)).toBeLessThan(0);
});

it("orders SemVer triples and compares adjacent long numeric identifiers exactly", () => {
  const sameCore = fc.tuple(core, prerelease, prerelease, prerelease, build)
    .map(([base, a, b, c, metadata]) => [base + a + metadata, base + b, base + c]);
  const triple = fc.oneof(fc.tuple(version, version, version), sameCore);
  const nearPrecisionLimit = fc.nat(100).map(offset => 2n ** 53n + BigInt(offset));
  fc.assert(fc.property(triple, nearPrecisionLimit, ([a, b, c], n) => {
    const compare = (x: string, y: string) => Math.sign(compareSemver(parseSemver(x)!, parseSemver(y)!));
    for (const [x, y] of [[a, b], [b, c], [a, c]]) {
      expect(compare(x, x)).toBe(0);
      expect(compare(x, y) + compare(y, x)).toBe(0);
    }
    for (const [x, y, z] of [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) {
      if (compare(x, y) <= 0 && compare(y, z) <= 0) expect(compare(x, z)).toBeLessThanOrEqual(0);
    }
    expect(compare(a, a.split("+")[0])).toBe(0);
    expect(compare(n + ".0.0", (n + 1n) + ".0.0")).toBe(-1);
    expect(compare("1.0.0-rc." + n, "1.0.0-rc." + (n + 1n))).toBe(-1);
  }), runs);
});

describe("DeepSeek ACP compatibility stream", () => {
  it("round-trips the default reasoning alias through randomized option collisions", async () => {
    const baseAlias = "__dsh_provider_default__";
    const values = fc.tuple(
      fc.nat(12),
      fc.uniqueArray(fc.string({ unit: "binary", minLength: 1, maxLength: 16 }), { maxLength: 12 }),
    ).chain(([suffixes, extras]) => {
      const suffixValues = Array.from({ length: suffixes }, (_, i) => baseAlias + "_" + (i + 1));
      const occupied = [...new Set(["", baseAlias, ...suffixValues, ...extras])];
      return fc.shuffledSubarray(occupied, { minLength: occupied.length });
    });
    await fc.assert(fc.asyncProperty(values, fc.nat(), fc.boolean(), async (original, pivot, grouped) => {
      const entries = original.map(value => ({ value, name: "Effort " + value }));
      const split = 1 + (pivot % (entries.length - 1));
      const options = grouped ? [
        { group: "first", name: "First", options: entries.slice(0, split) },
        { group: "second", name: "Second", options: entries.slice(split) },
      ] : entries;
      const control = { id: "reasoning_effort", type: "select", currentValue: "", options };
      const transport = memoryTransport();
      const { managed, reader, writer } = await handshake(transport, {});
      const sessionId = "property-session";
      try {
        await writer.write(frame({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/workspace", mcpServers: [] } }));
        transport.input.enqueue(frame({ jsonrpc: "2.0", id: 2, result: { sessionId, configOptions: [control] } }));
        const response = await readMessage(reader) as { result: { configOptions: (typeof control)[] } };
        const projected = response.result.configOptions[0];
        const alias = projected.currentValue;
        expect(alias).toBeTruthy();
        expect(original).not.toContain(alias);
        const replaceDefault = (entry: (typeof entries)[number]) =>
          entry.value === "" ? { ...entry, value: alias } : entry;
        expect(projected.options).toEqual(options.map(option => "options" in option
          ? { ...option, options: option.options.map(replaceDefault) }
          : replaceDefault(option)));
        for (const [id, value, expected] of [[3, alias, ""], [4, baseAlias, baseAlias]] as const) {
          const request = { jsonrpc: "2.0", id, method: "session/set_config_option",
            params: { sessionId, configId: control.id, value, _meta: { preserve: true } } };
          await writer.write(frame(request));
          expect(transport.writes.at(-1)).toEqual({ ...request, params: { ...request.params, value: expected } });
        }
      } finally {
        await managed.close();
      }
    }), runs);
  });

  it.each(["session/new", "session/load", "session/resume", "native load"])(
    "round-trips provider default and refreshes session controls after %s",
    async (openMethod) => {
      const transport = memoryTransport();
      const { managed, writer, reader } = await handshake(transport,
        openMethod === "native load" ? { loadSession: true } : { sessionCapabilities: { resume: {} } });
      const providerDefault = { value: "", name: "Provider default", description: "Use model defaults" };
      const high = { value: "high", name: "High" };
      const other = { id: "other", type: "select", currentValue: "", options: [providerDefault] };
      const reasoning = (currentValue: string, options: unknown[]) =>
        ({ id: "reasoning_effort", category: "thought_level", type: "select", currentValue, options });
      const sessionId = "dsh-session";
      const session = { sessionId };
      let id = 1;
      async function send(method: string, params: object) {
        await writer.write(frame({ jsonrpc: "2.0", id: ++id, method, params }));
        return transport.writes.at(-1);
      }
      async function receive(payload: object) {
        transport.input.enqueue(frame({ jsonrpc: "2.0", ...payload }));
        return readMessage(reader);
      }
      async function respond(configOptions: unknown[]) {
        return receive({
          id, result: { ...(openMethod === "session/new" && id === 2 ? session : {}), configOptions },
        });
      }
      const setEffort = (value: string, target = sessionId, configId = "reasoning_effort") =>
        send("session/set_config_option", { sessionId: target, configId, value, _meta: { preserve: true } });
      try {
        await send(openMethod === "native load" ? "session/load" : openMethod,
          { ...session, cwd: "/workspace", mcpServers: [] });
        const original = reasoning("", [providerDefault, high]);
        const opened = await respond([original, other]);
        const alias = (opened as { result: { configOptions: { currentValue: string }[] } })
          .result.configOptions[0].currentValue;
        expect(alias).toBeTruthy();
        const projectedDefault = { ...providerDefault, value: alias };
        expect(opened).toMatchObject({ result: { configOptions: [
          reasoning(alias, [projectedDefault, high]), other,
        ] } });
        expect(original.currentValue).toBe("");
        expect(providerDefault.value).toBe("");

        expect(await setEffort("high")).toMatchObject({ params: { value: "high" } });
        expect(await respond([reasoning("high", [providerDefault, high])])).toMatchObject({
          result: { configOptions: [reasoning("high", [projectedDefault, high])] },
        });
        expect(await setEffort("high")).toMatchObject({ params: { value: "high" } });
        expect(await receive({ id, result: {} })).toEqual({ jsonrpc: "2.0", id, result: {} });
        expect(await setEffort(alias)).toMatchObject({ params: { value: "", _meta: { preserve: true } } });
        expect(await respond([original])).toMatchObject({
          result: { configOptions: [reasoning(alias, [projectedDefault, high])] },
        });
        expect(await setEffort(alias, "other-session")).toMatchObject({ params: { value: alias } });
        expect(await setEffort(alias, sessionId, "other")).toMatchObject({ params: { value: alias } });
        await receive({ id, error: { code: -32602, message: "unsupported option" } });

        const group = { group: "levels", name: "Levels", options: [providerDefault, high] };
        const real = { value: alias, name: "Real effort" };
        const secondGroup = { group: "more", name: "More", options: [real] };
        const notification = await receive({ method: "session/update", params: {
          ...session, update: { sessionUpdate: "config_option_update", configOptions: [
            reasoning("", [group, secondGroup]),
          ] },
        } });
        const groupedAlias = (notification as {
          params: { update: { configOptions: { currentValue: string }[] } };
        }).params.update.configOptions[0].currentValue;
        expect(groupedAlias).toBeTruthy();
        expect(groupedAlias).not.toBe(alias);
        expect(notification).toMatchObject({ params: { update: { configOptions: [
          reasoning(groupedAlias, [
            { ...group, options: [{ ...providerDefault, value: groupedAlias }, high] }, secondGroup,
          ]),
        ] } } });
        expect(await setEffort(groupedAlias)).toMatchObject({ params: { value: "" } });
        expect(await setEffort(alias)).toMatchObject({ params: { value: alias } });

        await send("session/set_config_option", { ...session, configId: "model", value: "built-in" });
        const builtIn = reasoning("high", [high, { value: groupedAlias, name: "Real built-in effort" }]);
        expect(await respond([builtIn])).toMatchObject({ result: { configOptions: [builtIn] } });
        expect(await setEffort(groupedAlias)).toMatchObject({ params: { value: groupedAlias } });
        expect(await setEffort("")).toMatchObject({ params: { value: "" } });
        await respond([original]);
        await send("session/close", session);
        await receive({ id, result: {} });
        expect(await setEffort(alias)).toMatchObject({ params: { value: alias } });
      } finally {
        await managed.close();
      }
    },
  );

  it.each(["resume", "native", "error", "missing", "direct-resume"])("keeps load/replay response ordering for %s", async (mode) => {
    const home = await mkdtemp(join(tmpdir(), "dsh-bridge-replay-"));
    const transport = memoryTransport();
    const onReplayFailure = vi.fn();
    const { managed, writer, reader } = await handshake(transport,
      mode === "native" ? { loadSession: true } : { sessionCapabilities: { resume: {} } },
      { DSH_HOME: home }, onReplayFailure);
    try {
      if (mode !== "missing") await writeReplayFixture(home);
      await writer.write(frame({ jsonrpc: "2.0", id: "load-1", method: mode === "direct-resume" ? "session/resume" : "session/load", params: {
        sessionId: "synthetic-session", cwd: "/synthetic/workspace", mcpServers: [],
      } }));
      expect(transport.writes.at(-1)).toMatchObject({ method: mode === "native" ? "session/load" : "session/resume" });
      // Unrelated responses must not consume a pending load.
      transport.input.enqueue(frame({ jsonrpc: "2.0", id: 99, result: {} }));
      expect(await readMessage(reader)).toMatchObject({ id: 99 });
      const response = frame(mode === "error"
        ? { jsonrpc: "2.0", id: "load-1", error: { code: -32000, message: "resume failed" } }
        : { jsonrpc: "2.0", id: "load-1", result: { configOptions: [] } });
      transport.input.enqueue(response);
      if (mode === "resume") {
        const history = [];
        for (let i = 0; i < 6; i++) history.push(await readMessage(reader));
        expect(history[0]).toMatchObject({ method: "session/update", params: { update: { sessionUpdate: "user_message_chunk" } } });
        expect(history[5]).toMatchObject({ method: "session/update", params: { update: { content: { text: "The note says violet-4817." } } } });
      }
      expect(await readMessage(reader)).toEqual(response);
      // A repeated response cannot replay the same pending request twice.
      transport.input.enqueue(response);
      expect(await readMessage(reader)).toEqual(response);
      expect(transport.writes).toHaveLength(2);
      expect(onReplayFailure.mock.calls).toEqual(mode === "missing" ? [["missing"]] : []);
    } finally {
      await managed.close();
      await rm(home, { recursive: true, force: true });
    }
  });

  it("maps resume-only persistence and typed tool content without losing frames", async () => {
    const transport = memoryTransport();
    const sessionCapabilities = { resume: {}, list: {} };
    const { managed, writer, reader } = await handshake(transport, {
      promptCapabilities: { image: true },
      sessionCapabilities,
    });

    expect(transport.writes[0]).toEqual(
      frame({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1 },
      }),
    );

    const loadParams = {
      sessionId: "native-1",
      cwd: "/workspace",
      mcpServers: [
        {
          name: "test",
          command: "mcp-test",
          args: ["--full"],
          env: [{ name: "KEEP", value: "yes" }],
        },
      ],
      additionalDirectories: ["/workspace/extra"],
      _meta: { preserve: { nested: true } },
    };
    await writer.write(
      frame({
        jsonrpc: "2.0",
        id: 2,
        method: "session/load",
        params: loadParams,
      }),
    );
    expect(transport.writes[1]).toEqual(
      frame({
        jsonrpc: "2.0",
        id: 2,
        method: "session/resume",
        params: loadParams,
      }),
    );

    const content = [
      {
        type: "content",
        content: {
          type: "text",
          text: "first\n" + "x".repeat(20_000) + "\ntail-marker",
        },
      },
      {
        type: "diff",
        diff: { path: "file.txt", oldText: "a", newText: "b" },
      },
    ];
    const projected = frame({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "native-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-1",
          status: "completed",
          content,
        },
      },
    });
    transport.input.enqueue(projected);
    expect(await readMessage(reader)).toEqual(
      frame({
        ...projected,
        params: {
          sessionId: "native-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool-1",
            status: "completed",
            content,
            rawOutput: { content },
          },
        },
      }),
    );

    const existingOutput = frame({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "native-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-1",
          content,
          rawOutput: null,
        },
      },
    });
    transport.input.enqueue(existingOutput);
    expect(await readMessage(reader)).toBe(existingOutput);

    const error = frame({
      jsonrpc: "2.0",
      id: 3,
      error: {
        code: -32001,
        message: "permission failed",
        data: { full: "payload", tail: "kept" },
      },
    });
    const permission = frame({
      jsonrpc: "2.0",
      id: "permission-1",
      method: "session/request_permission",
      params: {
        sessionId: "native-1",
        toolCall: { rawInput: { path: "full" } },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      },
    });
    const cancel = frame({
      jsonrpc: "2.0",
      method: "$/cancel_request",
      params: { requestId: "prompt-1", reason: "user" },
    });
    transport.input.enqueue(error);
    transport.input.enqueue(frame({
      jsonrpc: "2.0",
      id: 4,
      error: {
        code: -32002,
        message: "request rejected, SESSION_TOKEN=marker-rpc-token",
        data: { headers: { custom: "marker-rpc-header" }, reason: "permission denied" },
      },
    }));
    transport.input.enqueue(permission);
    transport.input.enqueue(cancel);
    expect(await readMessage(reader)).toBe(error);
    expect(await readMessage(reader)).toEqual({
      jsonrpc: "2.0",
      id: 4,
      error: {
        code: -32002,
        message: "request rejected, SESSION_TOKEN=[redacted]",
        data: { headers: "[redacted]", reason: "permission denied" },
      },
    });
    expect(await readMessage(reader)).toBe(permission);
    expect(await readMessage(reader)).toBe(cancel);

    await managed.close();
    expect(transport.close).toHaveBeenCalledOnce();
  });

  it("does not rewrite a peer with native load support", async () => {
    const transport = memoryTransport();
    const { managed, writer } = await handshake(transport, {
      loadSession: true,
      sessionCapabilities: { list: {} },
    });
    const params = {
      sessionId: "native-2",
      cwd: "/workspace",
      mcpServers: [],
    };
    const load = frame({
      jsonrpc: "2.0",
      id: 4,
      method: "session/load",
      params,
    });
    await writer.write(load);
    expect(transport.writes[1]).toBe(load);
    await managed.close();
  });

  it("rejects unknown protocol state and malformed capability guards", async () => {
    const transport = memoryTransport();
    const managed = createAcpCompatibilityStream(
      transport.source,
      transport.owner,
    );
    const writer = managed.writable.getWriter();
    await expect(
      writer.write(
        frame({
          jsonrpc: "2.0",
          id: 5,
          method: "session/new",
          params: {},
        }),
      ),
    ).rejects.toThrow("non-initialize");
    await expect(managed.close()).resolves.toBeUndefined();

    const malformed = memoryTransport();
    const second = await handshakeStart(malformed);
    malformed.input.enqueue(
      frame({
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: true } },
        },
      }),
    );
    await expect(second.reader.read()).rejects.toThrow(
      "invalid session/resume capability",
    );
    await second.managed.close();
  });

  it("rejects session/load when the initialized peer has no compatible lifecycle", async () => {
    const transport = memoryTransport();
    const { managed, writer } = await handshake(transport, {
      sessionCapabilities: { list: {} },
    });
    await expect(
      writer.write(
        frame({
          jsonrpc: "2.0",
          id: 6,
          method: "session/load",
          params: {
            sessionId: "native-3",
            cwd: "/workspace",
            mcpServers: [],
          },
        }),
      ),
    ).rejects.toThrow("did not advertise session/resume");
    await managed.close();
  });
});

async function handshakeStart(transport: MemoryTransport): Promise<{
  managed: ReturnType<typeof createAcpCompatibilityStream>;
  reader: ReadableStreamDefaultReader<AcpStreamMessage>;
}> {
  const managed = createAcpCompatibilityStream(
    transport.source,
    transport.owner,
  );
  const writer = managed.writable.getWriter();
  const reader = managed.readable.getReader();
  await writer.write(
    frame({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    }),
  );
  return { managed, reader };
}

describe("DeepSeek Harness launch guards", () => {
  it.each([
    '{"apiKey":"review-secret","safe":"kept"}',
    '{"DEEPSEEK_API_KEY":"review-secret"}',
    "API key: review-secret",
    "'token': 'review-secret'",
    JSON.stringify({ password: 'escaped " quote: review-secret' }),
  ])("redacts quoted or spaced credential labels: %s", (input) => {
    const diagnostic = redactDiagnostic(input);
    expect(diagnostic).toContain("[redacted]");
    expect(diagnostic).not.toContain("review-secret");
  });

  it("redacts nested private diagnostic fields and truncated credential values", () => {
    const input = JSON.stringify({
      error: "upstream refused the request",
      headers: { arbitrary: "marker-header", nested: { arbitrary: "marker-nested" } },
      reason: "account unavailable",
    }) + '\nSESSION_TOKEN="marker-unclosed';
    const diagnostic = redactDiagnostic(input);
    expect(diagnostic).toContain("upstream refused the request");
    expect(diagnostic).toContain("account unavailable");
    expect(diagnostic).not.toContain("marker-");
  });

  it.each([
    "0.1.5-rc.1", "0.1.5-rc.2", "0.1.5-rc.3", "0.1.5-rc.10", "0.1.5",
    "0.1.6-alpha.1", "0.1.6-alpha.2", "0.1.6",
    "0.1.7-alpha.2", "0.1.7-alpha.2+custom.1", "0.1.7-rc.1", "0.1.7-rc.2",
    "0.1.7-rc.2+custom.1", "0.1.7-rc.3", "0.1.7",
    "0.2.0-rc.1", "0.2.0", "1.0.0-alpha.1", "10.0.0",
  ])("accepts %s at or above the minimum DSH version", (version) => {
    expect(isSupportedDshVersion(version)).toBe(true);
  });

  it.each([
    "0.1.5-rc.0", "0.1.5-rc", "0.1.5-beta.9", "0.1.5-alpha.2", "0.1.4", "0.1.2-rc.1",
    "0.0.1-rc.5", "0.1.5-RC.2", "01.2.3", "0.1", "dsh", "",
  ])("rejects %s below the minimum or unparseable", (version) => {
    expect(isSupportedDshVersion(version)).toBe(false);
  });

  it("extracts DSH versions from command output", () => {
    expect(isSupportedDshVersion(undefined)).toBe(false);
    expect(extractDshVersion("dsh 0.1.6")).toBe("0.1.6");
    expect(extractDshVersion("dsh 0.2.0-rc.1")).toBe("0.2.0-rc.1");
    expect(extractDshVersion("dsh 0.1.5-rc.2+custom.1")).toBe("0.1.5-rc.2+custom.1");
    expect(extractDshVersion("0.1.5-rc.2_not-a-version")).toBeUndefined();
    expect(extractDshVersion("version: 0.1.5-rc.2\n")).toBe("0.1.5-rc.2");
    expect(extractDshVersion("no version here")).toBeUndefined();
  });

  it("enforces the DSH Node requirement and redacts diagnostics", () => {
    expect(() => assertSupportedNodeVersion("22.19.0")).not.toThrow();
    expect(() => assertSupportedNodeVersion("24.0.0")).not.toThrow();
    expect(() => assertSupportedNodeVersion("22.18.9")).toThrow("22.19.0");
    expect(() => assertSupportedNodeVersion("21.9.0")).toThrow("22.19.0");
    const diagnostic = redactDiagnostic(
      "apiKey=secret-value Authorization: Bearer abc123; ordinary detail",
    );
    expect(diagnostic).toContain("apiKey=[redacted]");
    expect(diagnostic).toContain("Authorization: [redacted]");
    expect(diagnostic).not.toContain("secret-value");
    expect(diagnostic).not.toContain("abc123");
  });
});
