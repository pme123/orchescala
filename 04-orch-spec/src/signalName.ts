// The name of a signal as the API has it: the instance it is meant for is written
// `{processInstanceId}` - the one dynamic part the API knows (`SignalEvent.Dynamic_ProcessInstance`).
//
//   C7     `cancel-${execution.processInstanceId}`             → `cancel-{processInstanceId}`
//   C8     `="cancel-" + string(camunda.processInstance.key)`  → `cancel-{processInstanceId}`
//   Scala  `cancel-${SignalEvent.Dynamic_ProcessInstance}`     → `cancel-{processInstanceId}`
//
// Whoever sends the signal puts the instance in the place of `{processInstanceId}`.

/** The instance itself - however the engine or the domain names it. */
const PROCESS_INSTANCE = /^(?:execution\.(?:processInstanceId|getProcessInstanceId\(\))|camunda\.processInstance\.key|SignalEvent\.Dynamic_ProcessInstance|processInstanceId)$/;

/** The dynamic part as `{processInstanceId}` - null if it is anything but the instance. */
function placeholder(expr: string): string | null {
  let e = expr.trim();
  // FEEL: `string(x)` only makes text of the value
  const wrapped = /^string\(\s*(.+?)\s*\)$/.exec(e);
  if (wrapped) e = wrapped[1].trim();
  return PROCESS_INSTANCE.test(e) ? '{processInstanceId}' : null;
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
    else if (ch === ')' || ch === ']' || ch === '}') {
      // a bracket that closes nothing: not an expression we can read
      if (--depth < 0) return null;
    }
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
 * The signal name with the instance as `{processInstanceId}`. A name with another dynamic part
 * (a variable, a FEEL function, a JUEL call) stays as it is - the API does not know it.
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
 * A name without `{processInstanceId}` (fixed text, or already JUEL / FEEL) stays as it is.
 */
export function signalEngineName(name: string, engine: 'c7' | 'c8'): string {
  const t = name.trim();
  const parts = t.split(/(?<![$#])\{processInstanceId\}/);
  if (t.startsWith('=') || parts.length === 1) return t;
  if (engine !== 'c8') return parts.join('${execution.processInstanceId}');
  const text = (p: string) => (p ? [`"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`] : []);
  return `=${parts.flatMap((p, i) => [...(i ? ['string(camunda.processInstance.key)'] : []), ...text(p)]).join(' + ')}`;
}
