export type PendingActionKind = 'decode-image' | 'encode-image' | 'encode-text';

export interface PendingAction {
  id: string;
  kind: PendingActionKind;
  srcUrl?: string;
  selectionText?: string;
  pageUrl?: string;
  autoDownload?: boolean;
  createdAt: number;
}

export const PENDING_ACTION_KEY = 'ss_tools_pending_action';
export const PENDING_ACTION_MSG = 'SS_TOOLS_PENDING_ACTION';

export function isExtensionContext(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
}

export async function consumePendingAction(): Promise<PendingAction | null> {
  if (!isExtensionContext() || !chrome.storage?.session) return null;
  const data = await chrome.storage.session.get(PENDING_ACTION_KEY);
  const action = data[PENDING_ACTION_KEY] as PendingAction | undefined;
  if (!action) return null;
  await chrome.storage.session.remove(PENDING_ACTION_KEY);
  return action;
}

export function onPendingActionMessage(handler: (action: PendingAction) => void): () => void {
  if (!isExtensionContext() || !chrome.runtime?.onMessage) {
    return () => {};
  }
  const listener = (message: { type?: string; payload?: PendingAction }) => {
    if (message?.type === PENDING_ACTION_MSG && message.payload) {
      chrome.storage?.session?.remove(PENDING_ACTION_KEY).catch(() => {});
      handler(message.payload);
    }
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => {
    chrome.runtime.onMessage.removeListener(listener);
  };
}

export function openInFullTab(): void {
  if (isExtensionContext() && chrome.tabs?.create) {
    chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?view=tab') });
  } else {
    window.open(window.location.href, '_blank');
  }
}

function guessFilenameFromUrl(url: string, mimeType: string, fallbackBase: string): string {
  try {
    if (!url.startsWith('data:')) {
      const parsed = new URL(url);
      const seg = parsed.pathname.split('/').filter(Boolean).pop();
      if (seg && seg.includes('.')) {
        return decodeURIComponent(seg).replace(/[<>:"/\\|?*]+/g, '_');
      }
    }
  } catch {
    // ignore URL parsing errors
  }

  let ext = 'png';
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) ext = 'jpg';
  else if (lower.includes('webp')) ext = 'webp';
  else if (lower.includes('gif')) ext = 'gif';
  else if (lower.includes('bmp')) ext = 'bmp';
  else if (lower.includes('mp4')) ext = 'mp4';
  else if (lower.includes('webm')) ext = 'webm';
  return `${fallbackBase}.${ext}`;
}

export function buildDecodedFilename(sourceFilename: string, decodedExt: string): string {
  const cleanExt = decodedExt.replace(/[^a-zA-Z0-9]+/g, '').toLowerCase() || 'bin';
  const rawBase = sourceFilename
    .replace(/\.[^.]+$/, '')
    .replace(/_duck$/i, '')
    .trim();
  const base =
    rawBase && rawBase !== 'duck_web'
      ? `${rawBase}_decoded`
      : 'duck_recovered';
  return `${base}.${cleanExt}`.replace(/[<>:"/\\|?*]+/g, '_');
}

export async function triggerDownload(url: string, filename: string): Promise<void> {
  const safeName = filename.replace(/[<>:"/\\|?*]+/g, '_') || 'duck_recovered.bin';
  if (isExtensionContext() && chrome.downloads?.download) {
    await chrome.downloads.download({
      url,
      filename: safeName,
      saveAs: false,
    });
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function fetchUrlAsFile(url: string, fallbackBase = 'web_image'): Promise<File> {
  if (url.startsWith('blob:')) {
    throw new Error('该图片为网页临时 Blob 链接，请先右键另存为原图后再拖入插件。');
  }
  const resp = await fetch(url, { credentials: 'include' });
  if (!resp.ok) {
    throw new Error(`无法获取网页图片（HTTP ${resp.status}），请尝试先保存原图后拖入。`);
  }
  const blob = await resp.blob();
  const mimeType = blob.type || 'image/png';
  const filename = guessFilenameFromUrl(url, mimeType, fallbackBase);
  return new File([blob], filename, { type: mimeType });
}
