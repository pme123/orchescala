// A short description in a row: one line as an input. A description with
// several lines (from the catalog, e.g. «Required Fields: …») shows at most
// three lines with «…» — a click opens it whole, to read and edit.
import { useEffect, useRef, useState } from 'react';

/** true when the text has more than one line */
export const isMultiline = (text: string | undefined): boolean => !!text && /\r?\n/.test(text.trim());

interface Props {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  title?: string;
  /** the classes of the field (border, colours, padding) — the same in all three states */
  className: string;
}

export default function DescriptionField({ value, onChange, disabled, placeholder, title, className }: Props) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // the whole text without a scroll bar: the area grows with its content
  useEffect(() => {
    const el = area.current;
    if (!open || !el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [open, value]);

  if (!isMultiline(value) && !open) {
    return <input value={value} disabled={disabled} onChange={e => onChange(e.target.value)}
      placeholder={placeholder} title={title} className={className} />;
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} title={`${title ? `${title}\n\n` : ''}Klicken: ganze Beschreibung`}
        className={`${className} block text-left cursor-pointer`}>
        <span className="line-clamp-3 whitespace-pre-line break-words">{value}</span>
      </button>
    );
  }
  return (
    <textarea ref={area} value={value} disabled={disabled} autoFocus
      onChange={e => onChange(e.target.value)} onBlur={() => setOpen(false)}
      onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
      placeholder={placeholder} title={title}
      className={`${className} block resize-none overflow-hidden whitespace-pre-wrap`} />
  );
}
