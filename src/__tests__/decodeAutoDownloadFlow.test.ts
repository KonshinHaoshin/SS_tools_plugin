import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodecError, decodeDuckPayload, encodeDuckPayload } from '../core/codec';
import {
  buildDecodedFilename,
  fetchUrlAsFile,
  triggerDownload,
} from '../shared/extensionBridge';

describe('right-click decode & auto-download end-to-end flow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches a duck PNG from URL, decodes payload, and triggers automatic download', async () => {
    const secretText = 'Hello 鸭鸭图自动下载测试 🦆';
    const rawBytes = new TextEncoder().encode(secretText);
    const encoded = encodeDuckPayload(rawBytes, {
      ext: 'txt',
      payloadKind: 'text',
      compress: 2,
      title: 'Test',
    });

    const downloadMock = vi.fn(async () => 101);
    vi.stubGlobal('chrome', {
      runtime: { id: 'ext-e2e' },
      downloads: { download: downloadMock },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(encoded.pngBytes.buffer as ArrayBuffer, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
      )
    );

    // 1. Fetch image from webpage URL
    const fetchedFile = await fetchUrlAsFile('https://example.com/uploads/memo_duck.png');
    expect(fetchedFile.name).toBe('memo_duck.png');

    // 2. Decode duck PNG bytes losslessly
    const decoded = decodeDuckPayload({ pngBytes: new Uint8Array(await fetchedFile.arrayBuffer()) });
    expect(decoded.payloadKind).toBe('text');
    expect(decoded.ext).toBe('txt');
    expect(decoded.textContent).toBe(secretText);

    // 3. Auto-download with derived filename
    const filename = buildDecodedFilename(fetchedFile.name, decoded.ext);
    expect(filename).toBe('memo_decoded.txt');
    await triggerDownload('blob:chrome-extension://ext-e2e/result-1', filename);

    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(downloadMock).toHaveBeenCalledWith({
      url: 'blob:chrome-extension://ext-e2e/result-1',
      filename: 'memo_decoded.txt',
      saveAs: false,
    });
  });

  it('requires password before auto-downloading encrypted duck PNG, then downloads on retry', async () => {
    const fakeMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const encoded = encodeDuckPayload(fakeMp4, {
      ext: 'mp4',
      payloadKind: 'video',
      compress: 8,
      password: 'duck-password-123',
    });

    const downloadMock = vi.fn(async () => 102);
    vi.stubGlobal('chrome', {
      runtime: { id: 'ext-e2e' },
      downloads: { download: downloadMock },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(encoded.pngBytes.buffer as ArrayBuffer, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
      )
    );

    const fetchedFile = await fetchUrlAsFile('https://example.com/clip_duck.png');
    const pngBytes = new Uint8Array(await fetchedFile.arrayBuffer());

    // First attempt without password -> throws PASSWORD_REQUIRED, no download yet
    let caughtCode: string | null = null;
    try {
      decodeDuckPayload({ pngBytes }, { password: '' });
    } catch (err) {
      if (err instanceof CodecError) caughtCode = err.code;
    }
    expect(caughtCode).toBe('PASSWORD_REQUIRED');
    expect(downloadMock).not.toHaveBeenCalled();

    // Retry with password -> decodes and triggers auto-download
    const decoded = decodeDuckPayload({ pngBytes }, { password: 'duck-password-123' });
    expect(decoded.payloadKind).toBe('video');
    expect(decoded.ext).toBe('mp4');
    expect(decoded.data).toEqual(fakeMp4);

    const filename = buildDecodedFilename(fetchedFile.name, decoded.ext);
    await triggerDownload('blob:chrome-extension://ext-e2e/result-2', filename);
    expect(downloadMock).toHaveBeenCalledWith({
      url: 'blob:chrome-extension://ext-e2e/result-2',
      filename: 'clip_decoded.mp4',
      saveAs: false,
    });
  });
});
