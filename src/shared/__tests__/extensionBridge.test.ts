import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDecodedFilename,
  consumePendingAction,
  fetchUrlAsFile,
  onPendingActionMessage,
  PENDING_ACTION_KEY,
  PENDING_ACTION_MSG,
  triggerDownload,
  type PendingAction,
} from '../extensionBridge';

function installChromeMock() {
  const sessionStore = new Map<string, unknown>();
  const messageListeners = new Set<(msg: unknown) => void>();

  const chromeMock = {
    runtime: {
      id: 'test-extension-id',
      onMessage: {
        addListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.add(fn)),
        removeListener: vi.fn((fn: (msg: unknown) => void) => messageListeners.delete(fn)),
      },
      getURL: vi.fn((p: string) => `chrome-extension://test-extension-id/${p}`),
    },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionStore.get(key) })),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
        }),
        remove: vi.fn(async (key: string) => {
          sessionStore.delete(key);
        }),
      },
    },
    downloads: {
      download: vi.fn(async () => 42),
    },
  };

  vi.stubGlobal('chrome', chromeMock);
  return { chromeMock, sessionStore, messageListeners };
}

describe('extensionBridge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('derives clean decoded filenames from source name and extension', () => {
    expect(buildDecodedFilename('cat_duck.png', 'mp4')).toBe('cat_decoded.mp4');
    expect(buildDecodedFilename('photo.png', 'JPG')).toBe('photo_decoded.jpg');
    expect(buildDecodedFilename('duck_web.png', 'png')).toBe('duck_recovered.png');
    expect(buildDecodedFilename('bad:name?.png', 'txt')).toBe('bad_name__decoded.txt');
  });

  it('fetches remote PNG image as File with sanitized filename', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchMock = vi.fn(async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchMock);

    const file = await fetchUrlAsFile('https://example.com/images/%E9%B8%AD%E9%B8%AD_duck.png');
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/images/%E9%B8%AD%E9%B8%AD_duck.png', {
      credentials: 'include',
    });
    expect(file.name).toBe('鸭鸭_duck.png');
    expect(file.type).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pngBytes);
  });

  it('rejects blob: URLs and HTTP error statuses with clear messages', async () => {
    await expect(fetchUrlAsFile('blob:https://example.com/1234')).rejects.toThrow(/Blob/);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
    await expect(fetchUrlAsFile('https://example.com/secret.png')).rejects.toThrow(/HTTP 403/);
  });

  it('triggers chrome.downloads.download with sanitized filename in extension context', async () => {
    const { chromeMock } = installChromeMock();

    await triggerDownload('blob:chrome-extension://test/abc', 'a:b*c?.mp4');
    expect(chromeMock.downloads.download).toHaveBeenCalledWith({
      url: 'blob:chrome-extension://test/abc',
      filename: 'a_b_c_.mp4',
      saveAs: false,
    });
  });

  it('consumes pending action from chrome.storage.session and removes it', async () => {
    const { sessionStore } = installChromeMock();
    const action: PendingAction = {
      id: 'act-1',
      kind: 'decode-image',
      srcUrl: 'https://example.com/duck.png',
      autoDownload: true,
      createdAt: Date.now(),
    };
    sessionStore.set(PENDING_ACTION_KEY, action);

    const consumed = await consumePendingAction();
    expect(consumed).toEqual(action);
    expect(sessionStore.has(PENDING_ACTION_KEY)).toBe(false);
    expect(await consumePendingAction()).toBeNull();
  });

  it('receives pending action messages and clears session storage', () => {
    const { chromeMock, messageListeners } = installChromeMock();
    const received: PendingAction[] = [];

    const stop = onPendingActionMessage((a) => received.push(a));
    const payload: PendingAction = {
      id: 'act-2',
      kind: 'decode-image',
      srcUrl: 'https://example.com/duck2.png',
      autoDownload: true,
      createdAt: Date.now(),
    };

    messageListeners.forEach((fn) => fn({ type: PENDING_ACTION_MSG, payload }));
    expect(received).toEqual([payload]);
    expect(chromeMock.storage.session.remove).toHaveBeenCalledWith(PENDING_ACTION_KEY);

    stop();
    expect(chromeMock.runtime.onMessage.removeListener).toHaveBeenCalledTimes(1);
  });
});
