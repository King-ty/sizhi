interface SavePicker {
  showSaveFilePicker?(options: { suggestedName: string }): Promise<{ createWritable(): Promise<{
    write(data: Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void>;
  }> }>;
}

export async function saveBytes(name: string, data: Uint8Array, check?: () => Promise<void>) {
  const picker = window as SavePicker;
  const file = new Blob([new Uint8Array(data)], { type: 'application/octet-stream' });
  if (typeof picker.showSaveFilePicker === 'function') {
    const handle = await picker.showSaveFilePicker({ suggestedName: name });
    await check?.();
    const writer = await handle.createWritable();
    try { await writer.write(file); await writer.close(); }
    catch (e) { await writer.abort().catch(() => {}); throw e; }
    return '已保存';
  }
  await check?.();
  const link = document.createElement('a');
  const url = URL.createObjectURL(file);
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return '已请求浏览器下载，请核对实际保存位置';
}
