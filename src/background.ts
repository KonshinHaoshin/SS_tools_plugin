import {
  PENDING_ACTION_KEY,
  PENDING_ACTION_MSG,
  type PendingAction,
  type PendingActionKind,
} from './shared/extensionBridge';

const MENU_DECODE_IMAGE = 'ss-tools-decode-image';
const MENU_ENCODE_IMAGE = 'ss-tools-encode-image';
const MENU_ENCODE_TEXT = 'ss-tools-encode-text';

function setupExtension() {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.warn('setPanelBehavior failed:', err));

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_DECODE_IMAGE,
      title: '解码并下载此鸭鸭图',
      contexts: ['image'],
    });
    chrome.contextMenus.create({
      id: MENU_ENCODE_IMAGE,
      title: '将此图片隐藏为鸭鸭图',
      contexts: ['image'],
    });
    chrome.contextMenus.create({
      id: MENU_ENCODE_TEXT,
      title: '将选中文本隐藏为鸭鸭图',
      contexts: ['selection'],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupExtension();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.warn('setPanelBehavior failed:', err));
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  let kind: PendingActionKind | null = null;
  if (info.menuItemId === MENU_DECODE_IMAGE && info.srcUrl) {
    kind = 'decode-image';
  } else if (info.menuItemId === MENU_ENCODE_IMAGE && info.srcUrl) {
    kind = 'encode-image';
  } else if (info.menuItemId === MENU_ENCODE_TEXT && info.selectionText) {
    kind = 'encode-text';
  }

  if (!kind) return;

  // Must be called synchronously inside the user gesture callback
  if (tab?.windowId !== undefined) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch((err) => {
      console.warn('sidePanel.open failed:', err);
    });
  }

  const payload: PendingAction = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    srcUrl: info.srcUrl,
    selectionText: info.selectionText,
    pageUrl: info.pageUrl,
    autoDownload: kind === 'decode-image',
    createdAt: Date.now(),
  };

  chrome.storage.session
    .set({ [PENDING_ACTION_KEY]: payload })
    .then(() => {
      chrome.runtime.sendMessage({ type: PENDING_ACTION_MSG, payload }).catch(() => {
        // Side panel may still be initializing; it will read from storage.session on mount
      });
    })
    .catch((err) => console.warn('Failed to store pending action:', err));
});
