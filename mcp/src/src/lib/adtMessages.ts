/**
 * ADT response-message classification and real-outcome evaluation.
 *
 * WHY THIS EXISTS — the "silent false success" family of bugs:
 * ADT frequently REFUSES an operation while still answering HTTP 200; the
 * refusal lives only in the response messages. Handlers that reported success
 * from the HTTP status (or, worse, by echoing the caller's own `activate: true`
 * request flag) therefore announced success for operations SAP had rejected.
 * The failure then resurfaced much later as an unrelated-looking dependency
 * error on the object that was never really created/activated/deleted.
 *
 * Every Create/Update/Delete/Activate handler funnels its raw ADT result
 * through this module so the reported outcome is SAP's, never the request's.
 *
 * Concretely observed on a live system (SAP_BASIS 7.56):
 *   - group activation returned `activationExecuted="true"` (= the activation
 *     RUN completed) together with `<msg type="E">… was not activated</msg>`
 *     for the individual objects, so `activated && checked` was a true-ish
 *     value for a failed activation;
 *   - `UpdateStructure(activate:true)` reported success for 9 of 9 DDL variants
 *     while only 2 actually activated.
 */

/** A single ADT response message, as parsed from `<msg>` / `<del:message>`. */
export interface AdtResponseMessage {
  type?: string;
  text: string;
  line?: number | string;
  column?: number | string;
}

/**
 * SAP message-type codes that mean "the operation did not succeed".
 * `A` = abort, `X` = exit/short dump, `E` = error. The long spellings appear in
 * some ADT payloads and in our own synthesized messages.
 */
const ERROR_TYPES = new Set(['e', 'a', 'x', 'error', 'abort', 'fatal']);
const WARNING_TYPES = new Set(['w', 'warning']);

function normalizeType(type: unknown): string {
  return String(type ?? '')
    .trim()
    .toLowerCase();
}

/** True when a message means the operation failed (error/abort/dump). */
export function isErrorMessage(msg: AdtResponseMessage): boolean {
  return ERROR_TYPES.has(normalizeType(msg?.type));
}

/** True when a message is a warning (operation may still have succeeded). */
export function isWarningMessage(msg: AdtResponseMessage): boolean {
  return WARNING_TYPES.has(normalizeType(msg?.type));
}

/** Split messages by severity. Anything not error/warning counts as info. */
export function classifyAdtMessages(
  messages: readonly AdtResponseMessage[] | undefined | null,
): {
  errors: AdtResponseMessage[];
  warnings: AdtResponseMessage[];
  infos: AdtResponseMessage[];
} {
  const errors: AdtResponseMessage[] = [];
  const warnings: AdtResponseMessage[] = [];
  const infos: AdtResponseMessage[] = [];
  for (const msg of messages ?? []) {
    if (!msg) continue;
    if (isErrorMessage(msg)) errors.push(msg);
    else if (isWarningMessage(msg)) warnings.push(msg);
    else infos.push(msg);
  }
  return { errors, warnings, infos };
}

/** Render messages as `[E] text; [W] text` for a single-line error string. */
export function formatAdtMessages(
  messages: readonly AdtResponseMessage[],
): string {
  return messages
    .map((m) => {
      const t = String(m?.type ?? '').trim();
      return t ? `[${t}] ${m.text}` : m.text;
    })
    .filter(Boolean)
    .join('; ');
}

/** Raw shape returned by `parseActivationResponse` / `activateAdtObjects`. */
export interface RawActivationResult {
  activated: boolean;
  checked: boolean;
  generated: boolean;
  messages: AdtResponseMessage[];
}

/** SAP's activation outcome, with `success` derived from the messages. */
export interface ActivationOutcome extends RawActivationResult {
  /**
   * TRUE only when SAP raised no error-level message. Note this is deliberately
   * NOT `activated && checked`: those flags describe whether the activation RUN
   * and CHECK were executed, not whether each object survived them — a rejected
   * object still comes back with `activationExecuted="true"`.
   */
  success: boolean;
  errors: AdtResponseMessage[];
  warnings: AdtResponseMessage[];
}

/**
 * Evaluate a raw activation result: any error-level message ⇒ not successful.
 *
 * The raw `activated` / `checked` / `generated` flags are passed through
 * unchanged so callers still see exactly what SAP reported (a no-op activation
 * of an already-active object legitimately answers `activated: false` with no
 * messages, and must not be mistaken for a failure).
 */
export function evaluateActivation(
  raw: RawActivationResult,
): ActivationOutcome {
  const { errors, warnings } = classifyAdtMessages(raw?.messages);
  return {
    activated: !!raw?.activated,
    checked: !!raw?.checked,
    generated: !!raw?.generated,
    messages: raw?.messages ?? [],
    errors,
    warnings,
    success: errors.length === 0,
  };
}

/**
 * One-line summary of an activation outcome, suitable for a tool `message`.
 * Failures lead with "FAILED" plus the reasons, so a caller skimming the
 * response cannot mistake a rejected activation for a successful one.
 */
export function describeActivation(
  outcome: ActivationOutcome,
  subject: string,
): string {
  if (!outcome.success) {
    return `Activation FAILED for ${subject}: ${outcome.errors.length} error(s) — ${formatAdtMessages(outcome.errors)}`;
  }
  if (!outcome.activated && outcome.messages.length === 0) {
    return `${subject} was already active — SAP reported nothing to activate (no-op)`;
  }
  const warn = outcome.warnings.length
    ? ` (${outcome.warnings.length} warning(s): ${formatAdtMessages(outcome.warnings)})`
    : '';
  return `${subject} activated successfully${warn}`;
}
