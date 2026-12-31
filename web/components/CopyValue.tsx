import { useState } from 'react';
import { useRunGuard } from '../useRunGuard.ts';

/** Copy the underlying value without the display label or visual line breaks. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState<{ value: string; ok: boolean }>();
  const begin = useRunGuard();
  async function copy() {
    const current = begin();
    try {
      await navigator.clipboard.writeText(value);
      if (current()) setCopied({ value, ok: true });
    } catch {
      if (current()) setCopied({ value, ok: false });
    }
  }
  return <div className="copy-value no-print">
    <button type="button" className="btn-small" onClick={copy}>复制{label}</button>
    {copied?.value === value && (copied.ok
      ? <span className="small muted" role="status">已复制</span>
      : <label className="small">请手动复制
        <input value={value} readOnly onFocus={e => e.currentTarget.select()} onClick={e => e.currentTarget.select()} />
      </label>)}
  </div>;
}
