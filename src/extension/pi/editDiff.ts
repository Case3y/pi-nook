/**
 * Pure helpers for building before/after contents for the diff editor from
 * Pi's `edit` / `write` tool call arguments. No vscode imports (unit testable).
 */

export interface EditOperation {
  oldText: string;
  newText: string;
}

/**
 * Extract replacements from edit tool arguments. Handles the current schema
 * (`edits: [{oldText,newText}]`), legacy top-level `oldText`/`newText`, a
 * single edit object, and `edits` serialized as a JSON string.
 */
export function getEditOperations(args: Record<string, unknown>): EditOperation[] {
  let raw: unknown = args.edits;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = undefined;
    }
  }
  if (
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).oldText === "string" &&
    typeof (raw as Record<string, unknown>).newText === "string"
  ) {
    raw = [raw];
  }

  const edits: EditOperation[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") {
        const oldText = (item as Record<string, unknown>).oldText;
        const newText = (item as Record<string, unknown>).newText;
        if (typeof oldText === "string" && typeof newText === "string") {
          edits.push({ oldText, newText });
        }
      }
    }
  }
  if (typeof args.oldText === "string" && typeof args.newText === "string") {
    edits.push({ oldText: args.oldText, newText: args.newText });
  }
  return edits;
}

function reverseApply(candidateAfter: string, edits: EditOperation[]): string | undefined {
  let result = candidateAfter;
  for (let index = edits.length - 1; index >= 0; index--) {
    const { oldText, newText } = edits[index];
    if (!newText) return undefined;
    const position = result.indexOf(newText);
    if (position < 0) return undefined;
    result = result.slice(0, position) + oldText + result.slice(position + newText.length);
  }
  return result;
}

export interface BeforeAfter {
  before: string;
  after: string;
}

/**
 * Compute the "before" and "after" file contents for a tool call.
 *
 * - Uses the snapshot captured before the tool ran when available.
 * - For `edit` without a snapshot, reconstructs "before" by reverse-applying
 *   the replacements to the current file content (tries raw content first,
 *   then LF-normalized content).
 * - For `write` without a snapshot, treats it as a new file (empty before).
 */
export function computeBeforeAfter(
  toolName: string,
  args: Record<string, unknown>,
  after: string,
  snapshot: string | undefined,
): BeforeAfter {
  if (snapshot !== undefined) {
    return { before: snapshot, after };
  }
  if (toolName !== "edit") {
    return { before: "", after };
  }

  const edits = getEditOperations(args);
  if (edits.length > 0) {
    const rawResult = reverseApply(after, edits);
    if (rawResult !== undefined) return { before: rawResult, after };

    const normalizedAfter = after.replace(/\r\n/g, "\n");
    const normalizedResult = reverseApply(normalizedAfter, edits);
    if (normalizedResult !== undefined) return { before: normalizedResult, after: normalizedAfter };
  }

  // Could not reconstruct: open a diff with identical sides rather than fail.
  return { before: after, after };
}
