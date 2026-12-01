// The colour of a step in the diagram: that of the project its worker or subprocess belongs to
// (see `projectColor`). The modeler sets it when the worker is chosen at the step; where the
// diagram gets its worker another way (a pattern brings the called process), it is written
// into the XML here - in the form bpmn-js and the Camunda Modeler write it.

const BIOC_NS = 'http://bpmn.io/schema/bpmn/biocolor/1.0';
const COLOR_NS = 'http://www.omg.org/spec/BPMN/non-normative/color/1.0';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The fill of the shapes of the given elements (`id` → colour) - only where the shape has no
 * colour yet: one the diagram already has is the modeller's. Returns the XML unchanged if there
 * is nothing to set.
 */
export function withShapeFills(xml: string, fills: Record<string, string | undefined>): string {
  let out = xml;
  let changed = false;
  for (const [id, fill] of Object.entries(fills)) {
    if (!fill) continue;
    const shape = new RegExp(`<((?:\\w+:)?BPMNShape)\\b([^>]*\\bbpmnElement="${escapeRegExp(id)}"[^>]*?)(\\s*/?>)`);
    out = out.replace(shape, (all, tag: string, attrs: string, end: string) => {
      if (/\b(?:bioc|color):[\w-]+=/.test(attrs)) return all;
      changed = true;
      return `<${tag}${attrs} bioc:fill="${attr(fill)}" color:background-color="${attr(fill)}"${end}`;
    });
  }
  if (!changed) return xml;
  // the namespaces of the colour attributes, declared on the root
  return out.replace(/<((?:\w+:)?definitions)\b([^>]*)>/, (all, tag: string, attrs: string) => {
    const bioc = /\bxmlns:bioc=/.test(attrs) ? '' : ` xmlns:bioc="${BIOC_NS}"`;
    const color = /\bxmlns:color=/.test(attrs) ? '' : ` xmlns:color="${COLOR_NS}"`;
    return bioc || color ? `<${tag}${attrs}${bioc}${color}>` : all;
  });
}

/** What a step calls - the subprocess of a call activity, the worker of a service */
export const calledRef = (s: { kind?: string; calledProcess?: string; topic?: string; serviceId?: string }): string | undefined =>
  s.kind === 'call' ? s.calledProcess ?? s.topic : s.kind === 'service' ? s.topic ?? s.serviceId : undefined;
