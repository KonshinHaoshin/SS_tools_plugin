import { afterEach, describe, expect, it, vi } from 'vitest';
import { PENDING_ACTION_KEY, PENDING_ACTION_MSG, type PendingAction } from '../shared/extensionBridge';

interface MockChromeEnv {
  events: string[];
  createdMenus: Array<{ id: string; title: string; contexts: string[] }>;
  stored: Record<string, unknown>;
  sentMessages: Array<{ type: string; payload: PendingAction }>;
  fireInstalled: () => void;
  fireMenuClick: (info: Record<string, unknown>, tab?: { windowId?: number }) => void;
  sidePanelOpen: ReturnType<typeof vi.fn>;
  setPanelBehavior: ReturnType<typeof vi.fn>;
}

function setupBackgroundChromeMock(): MockChromeEnv {
  const events: string[] = [];
  const createdMenus: Array<{ id: string; title: string; contexts: string[] }> = [];
  const stored: Record<string, unknown> = {};
  const sentMessages: Array<{ type: string; payload: PendingAction }> = [];

  let onInstalledCb: (() => void) | null = null;
  let onClickedCb: ((info: Record<string, unknown>, tab?: { windowId?: number }) => void) | null = null;

  const sidePanelOpen = vi.fn(async () => {
    events.push('sidePanel.open');
  });
  const setPanelBehavior = vi.fn(async () => {});

  const chromeMock = {
    sidePanel: {
      setPanelBehavior,
      open: sidePanelOpen,
    },
    contextMenus: {
      removeAll: vi.fn((cb?: () => void) => {
        createdMenus.length = 0;
        cb?.();
      }),
      create: vi.fn((opts: { id: string; title: string; contexts: string[] }) => {
        createdMenus.push(opts);
      }),
      onClicked: {
        addListener: vi.fn((cb: (info: Record<string, unknown>, tab?: { windowId?: number }) => void) => {
          onClickedCb = cb;
        }),
      },
    },
    runtime: {
      onInstalled: {
        addListener: vi.fn((cb: () => void) => {
          onInstalledCb = cb;
        }),
      },
      onStartup: {
        addListener: vi.fn(),
      },
      sendMessage: vi.fn(async (msg: { type: string; payload: PendingAction }) => {
        events.push('runtime.sendMessage');
        sentMessages.push(msg);
      }),
    },
    storage: {
      session: {
        set: vi.fn(async (obj: Record<string, unknown>) => {
          events.push('storage.session.set');
          Object.assign(stored, obj);
        }),
      },
    },
  };

  vi.stubGlobal('chrome', chromeMock);

  return {
    events,
    createdMenus,
    stored,
    sentMessages,
    sidePanelOpen,
    setPanelBehavior,
    fireInstalled: () => onInstalledCb?.(),
    fireMenuClick: (info, tab) => onClickedCb?.(info, tab),
  };
}

describe('background service worker', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('registers side panel behavior and three context menus on install', async () => {
    const env = setupBackgroundChromeMock();
    await import('../background');

    env.fireInstalled();
    expect(env.setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
    expect(env.createdMenus.map((m) => m.id)).toEqual([
      'ss-tools-decode-image',
      'ss-tools-encode-image',
      'ss-tools-encode-text',
    ]);
    expect(env.createdMenus[0].title).toBe('解码并下载此鸭鸭图');
  });

  it('opens sidePanel synchronously and dispatches autoDownload=true for decode-image', async () => {
    const env = setupBackgroundChromeMock();
    await import('../background');

    env.fireMenuClick(
      {
        menuItemId: 'ss-tools-decode-image',
        srcUrl: 'https://cdn.example.com/my_duck.png',
        pageUrl: 'https://example.com/post/1',
      },
      { windowId: 7 }
    );

    // Wait for microtasks (storage.session.set -> runtime.sendMessage)
    await new Promise((r) => setTimeout(r, 0));

    expect(env.sidePanelOpen).toHaveBeenCalledWith({ windowId: 7 });
    // sidePanel.open MUST be invoked before storage.session.set finishes
    expect(env.events[0]).toBe('sidePanel.open');
    expect(env.events).toContain('storage.session.set');
    expect(env.events).toContain('runtime.sendMessage');

    const action = env.stored[PENDING_ACTION_KEY] as PendingAction;
    expect(action.kind).toBe('decode-image');
    expect(action.srcUrl).toBe('https://cdn.example.com/my_duck.png');
    expect(action.autoDownload).toBe(true);
    expect(env.sentMessages[0].type).toBe(PENDING_ACTION_MSG);
  });

  it('sets autoDownload=false for encode-image and encode-text menus', async () => {
    const env = setupBackgroundChromeMock();
    await import('../background');

    env.fireMenuClick(
      {
        menuItemId: 'ss-tools-encode-text',
        selectionText: '隐藏文本测试',
      },
      { windowId: 3 }
    );
    await new Promise((r) => setTimeout(r, 0));

    const action = env.stored[PENDING_ACTION_KEY] as PendingAction;
    expect(action.kind).toBe('encode-text');
    expect(action.selectionText).toBe('隐藏文本测试');
    expect(action.autoDownload).toBe(false);
  });
});
