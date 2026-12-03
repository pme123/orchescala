// The name of a signal as the API has it: the dynamic part is written `{variable}`.
//
//   C7     `cancel-${execution.processInstanceId}`             → `cancel-{processInstanceId}`
//   C8     `="cancel-" + string(camunda.processInstance.key)`  → `cancel-{processInstanceId}`
//   C7     `doc-entry-${fileId}`                               → `doc-entry-{fileId}`
//   C8     `="doc-entry-" + fileId`                            → `doc-entry-{fileId}`
//   Scala  `cancel-${SignalEvent.Dynamic_ProcessInstance}`     → `cancel-{processInstanceId}`
//
// Whoever sends the signal puts the value in the place of `{variable}`.

/** The instance itself - however the engine or the domain names it. */
const PROCESS_INSTANCE = /^(?:execution\.(?:processInstanceId|getProcessInstanceId\(\))|camunda\.processInstance\.key|SignalEvent\.Dynamic_ProcessInstance|processInstanceId)$/;

/** A variable or a path to one (`fileId`, `order.id`) */
const PATH = /^[A-Za-z_][\w.]*$/;

/** One dynamic part as `{variable}` - null if it is more than a variable (a call, a calculation). */
function placeholder(expr: string): string | null {
  let e = expr.trim();
  // FEEL: `string(x)` only makes text of the value
  const wrapped = /^string\(\s*(.+?)\s*\)$/.exec(e);
  if (wrapped) e = wrapped[1].trim();
  if (PROCESS_INSTANCE.test(e)) return '{processInstanceId}';
  return PATH.test(e) ? `{${e}}` : null;
}

/** The parts of a FEEL concatenation (`"a-" + b + "-c"`) - split at every `+` outside of texts and brackets. */
function feelParts(expr: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let inText = false;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inText) {
      if (ch === '\\') i++;
      else if (ch === '"') inText = false;
    } else if (ch === '"') inText = true;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '+' && depth === 0) {
      parts.push(expr.slice(from, i));
      from = i + 1;
    }
  }
  if (inText || depth !== 0) return null;
  parts.push(expr.slice(from));
  return parts.map(p => p.trim());
}

/**
 * The signal name with its dynamic parts as `{variable}`. A name that is more than fixed text
 * and variables (a FEEL function, a JUEL call) stays as it is.
 */
export function signalApiName(name: string): string {
  const t = name.trim();
  if (t.startsWith('=')) {
    const parts = feelParts(t.slice(1));
    if (!parts || parts.some(p => !p)) return t;
    let out = '';
    for (const p of parts) {
      const text = /^"((?:[^"\\]|\\.)*)"$/.exec(p);
      const part = text ? text[1].replace(/\\(.)/g, '$1') : placeholder(p);
      if (part === null) return t;
      out += part;
    }
    return out;
  }
  let plain = true;
  const out = t.replace(/[$#]\{([^}]*)\}/g, (all, expr: string) => {
    const p = placeholder(expr);
    if (p === null) plain = false;
    return p ?? all;
  });
  return plain ? out : t;
}

/**
 * The name as the engine needs it - for one written `cancel-{processInstanceId}`:
 * C7 `cancel-${execution.processInstanceId}`, C8 `="cancel-" + string(camunda.processInstance.key)`.
 * A name without `{variable}` (fixed text, or already JUEL / FEEL) stays as it is.
 */
export function signalEngineName(name: string, engine: 'c7' | 'c8'): string {
  const t = name.trim();
  const parts = t.split(/(?<![$#])\{([A-Za-z_][\w.]*)\}/);
  if (t.startsWith('=') || parts.length === 1) return t;
  // (odd places are the variables)
  if (engine !== 'c8') {
    return parts.map((p, i) => (i % 2 ? `\${${p === 'processInstanceId' ? 'execution.processInstanceId' : p}}` : p)).join('');
  }
  const feel = parts
    .map((p, i) => (i % 2
      ? `string(${p === 'processInstanceId' ? 'camunda.processInstance.key' : p})`
      : p ? `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : ''))
    .filter(Boolean);
  return `=${feel.join(' + ')}`;
}
