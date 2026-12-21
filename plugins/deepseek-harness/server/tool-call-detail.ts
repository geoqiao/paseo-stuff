import type {
  AcpToolCallSnapshot,
  AcpTransformer,
} from "@getpaseo/plugin/server/acp";
import type { ProviderToolCallDetail } from "@getpaseo/plugin/server/provider";

type Fields = Readonly<Record<string, unknown>>;

// Paseo accepts detail from 0.17.0 and exposes content from 0.17.4.
// The minimum SDK predates both fields. Older row builders ignore detail.
export type DshToolCallSnapshot = AcpToolCallSnapshot & {
  content?: unknown;
  detail?: ProviderToolCallDetail;
};

// dsh-acp reports every tool call with ACP kind "other" and the tool name as its title,
// so Paseo's kind-based rows fall back to raw JSON. dsh's argument names (file_path,
// workdir) also differ from the ones Paseo's standard rows read, so a kind
// alone is not enough: the row is built here from the dsh arguments.
//
// Leave write, edit and read_image on the standard row from the start. Paseo
// keeps an earlier typed detail when merging a later raw result, which would
// hide the file confirmation or the image and its description.
const DETAIL_BUILDERS: Readonly<
  Record<string, (input: Fields, text: string | undefined) => ProviderToolCallDetail | undefined>
> = {
  bash: shellDetail,
  pwsh: shellDetail,
  read: (input, text) =>
    withString(input.file_path, (filePath) => ({
      type: "read",
      filePath,
      content: text,
      offset: optionalNumber(input.offset),
      limit: optionalNumber(input.limit),
    })),
  grep: (input, text) => searchDetail("grep", input, text),
  glob: (input, text) => searchDetail("glob", input, text),
  web_search: (input, text) => {
    const queries = input.queries;
    if (!Array.isArray(queries) || !queries.every(query => typeof query === "string" && query.length > 0)) {
      return undefined;
    }
    return withString(queries.join(" | "), (query) => ({
      type: "search",
      query,
      toolName: "web_search",
      content: text,
    }));
  },
  web_fetch: (input, text) =>
    withString(input.url, (url) => ({
      type: "fetch",
      url,
      prompt: optionalString(input.prompt),
      result: text,
    })),
};

/** Builds Paseo's typed row for a dsh built-in tool call; other calls keep Paseo's standard row. */
export function dshToolCallDetail(
  call: DshToolCallSnapshot,
): ProviderToolCallDetail | undefined {
  // A typed running row would survive a later raw update on clients that
  // merge tool rows. Wait for the result so a mixed completion stays raw.
  if (call.detail !== undefined || (call.kind !== undefined && call.kind !== "other") ||
      (call.status !== "completed" && call.status !== "failed")) {
    return undefined;
  }
  const name = call.name ?? call.title;
  if (!Object.hasOwn(DETAIL_BUILDERS, name)) return undefined;
  const input = asFields(call.input);
  if (!input) return undefined;

  // Both the live adapter and v4 replay put the blocks in rawOutput.content.
  // Only map plain text. Keep mixed blocks and vendor data intact.
  const output = asFields(call.output);
  if (call.output !== null && (!output || !Array.isArray(output.content) ||
      Object.keys(output).length !== 1)) return undefined;
  const blocks = output?.content ?? call.content;
  const text = contentText(blocks);
  if (blocks !== undefined && text === undefined) return undefined;
  return DETAIL_BUILDERS[name](input, text);
}

export const dshToolCallTransformer: AcpTransformer = {
  toolCall(call: DshToolCallSnapshot) {
    const detail = dshToolCallDetail(call);
    return detail === undefined ? call : { ...call, detail };
  },
};

function searchDetail(
  toolName: "grep" | "glob",
  input: Fields,
  text: string | undefined,
): ProviderToolCallDetail | undefined {
  return withString(input.pattern, (query) => ({
    type: "search",
    query,
    toolName,
    content: text,
    filePaths: typeof input.path === "string" ? [input.path] : undefined,
  }));
}

function shellDetail(input: Fields, text: string | undefined): ProviderToolCallDetail | undefined {
  return withString(input.command, (command) => ({
    type: "shell",
    command,
    cwd: optionalString(input.workdir),
    output: text,
  }));
}

function contentText(content: unknown): string | undefined {
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const outer = asFields(block);
    const inner = asFields(outer?.content);
    if (outer?.type !== "content" || inner?.type !== "text" || typeof inner.text !== "string" ||
        Object.keys(outer).length !== 2 || Object.keys(inner).length !== 2) {
      return undefined;
    }
    parts.push(inner.text);
  }
  return parts.join("\n");
}

function asFields(value: unknown): Fields | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

function withString<T>(value: unknown, build: (text: string) => T): T | undefined {
  return typeof value === "string" && value.length > 0 ? build(value) : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
