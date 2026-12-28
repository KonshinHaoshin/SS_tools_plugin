<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ExternalLink, Loader2 } from 'lucide-vue-next';
import DropZone, { type EncodeInputType } from './components/DropZone.vue';
import ModeTabs from './components/ModeTabs.vue';
import ParamPanel from './components/ParamPanel.vue';
import PreviewCompare, { type ResultPreview } from './components/PreviewCompare.vue';
import { useDuckWorker, WorkerCodecError } from './composables/useDuckWorker';
import { classifyPayloadKind } from './core/codec';
import type { CodecMode, CompressLevel, PayloadKind } from './core/types';
import {
  consumePendingAction,
  fetchUrlAsFile,
  isExtensionContext,
  onPendingActionMessage,
  openInFullTab,
  triggerDownload,
  type PendingAction,
} from './shared/extensionBridge';

const { isProcessing, progress, stage, encodePayload, decodeDuckPng } = useDuckWorker();

const isFullTab = new URLSearchParams(window.location.search).get('view') === 'tab';
const inExtension = isExtensionContext();

const paramPanelRef = ref<InstanceType<typeof ParamPanel> | null>(null);

const mode = ref<CodecMode>('encode');
const encodeInputType = ref<EncodeInputType>('media');
const selectedFile = ref<File | null>(null);
const textInput = ref('');
const password = ref('');
const compress = ref<CompressLevel>(2);
const title = ref('');
const carrierFile = ref<File | null>(null);
const errorMessage = ref('');
const noticeMessage = ref('');
const needPasswordPrompt = ref(false);
const pendingAutoDownload = ref(false);
const isFetchingRemote = ref(false);
const elapsedMs = ref<number | null>(null);

const sourceUrl = ref<string | null>(null);
const resultPreview = ref<ResultPreview | null>(null);
const lastEncodedBlob = ref<Blob | null>(null);
let lastHandledActionId = '';

function revokeUrl(url: string | null) {
  if (url) URL.revokeObjectURL(url);
}

const sourceKind = computed<PayloadKind | null>(() => {
  if (mode.value === 'encode' && encodeInputType.value === 'text') {
    return textInput.value.trim() ? 'text' : null;
  }
  if (!selectedFile.value) return null;
  if (selectedFile.value.type.startsWith('video/')) return 'video';
  if (selectedFile.value.type.startsWith('image/')) return 'image';
  const ext = selectedFile.value.name.split('.').pop() ?? '';
  return classifyPayloadKind(ext);
});

const isBusy = computed(() => isProcessing.value || isFetchingRemote.value);

const canRun = computed(() => {
  if (isBusy.value) return false;
  if (mode.value === 'encode' && encodeInputType.value === 'text') {
    return textInput.value.trim().length > 0;
  }
  return selectedFile.value !== null;
});

watch(selectedFile, (file) => {
  revokeUrl(sourceUrl.value);
  sourceUrl.value = file ? URL.createObjectURL(file) : null;
  errorMessage.value = '';
  needPasswordPrompt.value = false;
  if (file && mode.value === 'encode') {
    const ext = file.name.split('.').pop() ?? '';
    if (file.type.startsWith('video/') || classifyPayloadKind(ext) === 'video') {
      compress.value = 8;
    }
  }
});

watch(mode, () => {
  errorMessage.value = '';
  noticeMessage.value = '';
  needPasswordPrompt.value = false;
  if (mode.value === 'encode') {
    pendingAutoDownload.value = false;
  }
  elapsedMs.value = null;
});

watch(password, () => {
  if (needPasswordPrompt.value && password.value) {
    needPasswordPrompt.value = false;
  }
});

function getMimeType(ext: string, kind: PayloadKind): string {
  const e = ext.toLowerCase();
  if (kind === 'video') {
    if (e === 'webm') return 'video/webm';
    if (e === 'mov') return 'video/quicktime';
    if (e === 'ogv') return 'video/ogg';
    return 'video/mp4';
  }
  if (kind === 'image') {
    if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
    if (e === 'webp') return 'image/webp';
    if (e === 'gif') return 'image/gif';
    if (e === 'bmp') return 'image/bmp';
    if (e === 'svg') return 'image/svg+xml';
    return 'image/png';
  }
  if (kind === 'text') return 'text/plain;charset=utf-8';
  return 'application/octet-stream';
}

async function readCarrierRgba(
  file: File
): Promise<{ buffer: ArrayBuffer; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法初始化 Canvas 上下文');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {
    buffer: imgData.data.slice().buffer,
    width: imgData.width,
    height: imgData.height,
  };
}

async function handleRun() {
  if (!canRun.value) return;
  errorMessage.value = '';
  noticeMessage.value = '';
  needPasswordPrompt.value = false;
  elapsedMs.value = null;
  const t0 = performance.now();

  try {
    if (mode.value === 'encode') {
      let rawBuffer: ArrayBuffer;
      let ext: string;
      let payloadKind: PayloadKind;

      if (encodeInputType.value === 'text') {
        const bytes = new TextEncoder().encode(textInput.value);
        rawBuffer = bytes.buffer as ArrayBuffer;
        ext = 'txt';
        payloadKind = 'text';
      } else {
        const f = selectedFile.value!;
        rawBuffer = await f.arrayBuffer();
        const dotIdx = f.name.lastIndexOf('.');
        ext = dotIdx >= 0 ? f.name.slice(dotIdx + 1).toLowerCase() : 'png';
        payloadKind = sourceKind.value ?? classifyPayloadKind(ext);
      }

      let carrierOpts: {
        carrierBuffer?: ArrayBuffer;
        carrierWidth?: number;
        carrierHeight?: number;
      } = {};
      if (carrierFile.value) {
        const c = await readCarrierRgba(carrierFile.value);
        carrierOpts = {
          carrierBuffer: c.buffer,
          carrierWidth: c.width,
          carrierHeight: c.height,
        };
      }

      const res = await encodePayload(rawBuffer, {
        password: password.value,
        compress: compress.value,
        title: title.value,
        ext,
        payloadKind,
        ...carrierOpts,
      });

      const blob = new Blob([res.pngBytes.buffer as ArrayBuffer], { type: 'image/png' });
      lastEncodedBlob.value = blob;
      revokeUrl(resultPreview.value?.url ?? null);

      const baseName =
        encodeInputType.value === 'text'
          ? 'duck_text'
          : selectedFile.value?.name.replace(/\.[^.]+$/, '') || 'duck_payload';

      resultPreview.value = {
        mode: 'encode',
        url: URL.createObjectURL(blob),
        filename: `${baseName}_duck.png`,
        size: blob.size,
        kind: 'image',
        ext: 'png',
        lsbBits: res.lsbBits,
        width: res.width,
        height: res.height,
      };
    } else {
      const f = selectedFile.value!;
      const pngBuffer = await f.arrayBuffer();
      const res = await decodeDuckPng(pngBuffer, { password: password.value });

      const mime = getMimeType(res.ext, res.payloadKind);
      const blob = new Blob([res.data.buffer as ArrayBuffer], { type: mime });
      revokeUrl(resultPreview.value?.url ?? null);

      const url = URL.createObjectURL(blob);
      const rawBase = f.name
        .replace(/\.[^.]+$/, '')
        .replace(/_duck$/i, '')
        .trim();
      const filename =
        rawBase && rawBase !== 'duck_web'
          ? `${rawBase}_decoded.${res.ext}`
          : `duck_recovered.${res.ext}`;

      resultPreview.value = {
        mode: 'decode',
        url,
        filename,
        size: blob.size,
        kind: res.payloadKind,
        ext: res.ext,
        lsbBits: res.lsbBits,
        hasPassword: res.hasPassword,
        textContent: res.textContent,
      };

      if (pendingAutoDownload.value) {
        pendingAutoDownload.value = false;
        try {
          await triggerDownload(url, filename);
          noticeMessage.value = `解码完成，已自动下载：${filename}`;
        } catch (dlErr) {
          errorMessage.value =
            dlErr instanceof Error ? `解码成功，但自动下载失败：${dlErr.message}` : '解码成功，请手动点击下载';
        }
      }
    }

    elapsedMs.value = Math.round(performance.now() - t0);
  } catch (err) {
    if (err instanceof WorkerCodecError && err.code === 'PASSWORD_REQUIRED') {
      needPasswordPrompt.value = true;
      noticeMessage.value = '检测到此鸭鸭图已加密，请输入解压密码后点击「开始解码」。';
      await nextTick();
      paramPanelRef.value?.focusPassword();
    } else {
      errorMessage.value = err instanceof Error ? err.message : '处理失败，请重试';
    }
  }
}

async function loadImageFromUrl(url: string, autoDecode: boolean) {
  errorMessage.value = '';
  noticeMessage.value = '正在获取网页图片…';
  isFetchingRemote.value = true;
  try {
    const file = await fetchUrlAsFile(url, autoDecode ? 'duck_web' : 'web_image');
    revokeUrl(resultPreview.value?.url ?? null);
    resultPreview.value = null;
    selectedFile.value = file;
    noticeMessage.value = '';
    if (autoDecode) {
      await nextTick();
      await handleRun();
    }
  } catch (err) {
    noticeMessage.value = '';
    errorMessage.value = err instanceof Error ? err.message : '获取网页图片失败';
  } finally {
    isFetchingRemote.value = false;
  }
}

async function handleSelectUrl(url: string) {
  if (mode.value === 'encode' && encodeInputType.value === 'text') {
    encodeInputType.value = 'media';
  }
  await loadImageFromUrl(url, mode.value === 'decode');
}

async function applyPendingAction(action: PendingAction) {
  if (!action || action.id === lastHandledActionId) return;
  lastHandledActionId = action.id;

  if (action.kind === 'decode-image' && action.srcUrl) {
    mode.value = 'decode';
    pendingAutoDownload.value = action.autoDownload !== false;
    await nextTick();
    await loadImageFromUrl(action.srcUrl, true);
  } else if (action.kind === 'encode-image' && action.srcUrl) {
    mode.value = 'encode';
    encodeInputType.value = 'media';
    await nextTick();
    await loadImageFromUrl(action.srcUrl, false);
  } else if (action.kind === 'encode-text' && action.selectionText) {
    mode.value = 'encode';
    encodeInputType.value = 'text';
    textInput.value = action.selectionText;
    revokeUrl(resultPreview.value?.url ?? null);
    resultPreview.value = null;
    noticeMessage.value = '已导入网页选中文本，点击「生成鸭鸭图」即可隐藏。';
  }
}

function handleSendToDecode() {
  if (!lastEncodedBlob.value || !resultPreview.value) return;
  const duckFile = new File([lastEncodedBlob.value], resultPreview.value.filename, {
    type: 'image/png',
  });
  mode.value = 'decode';
  selectedFile.value = duckFile;
  revokeUrl(resultPreview.value.url);
  resultPreview.value = null;
}

let stopListening: (() => void) | null = null;

onMounted(async () => {
  stopListening = onPendingActionMessage((action) => {
    void applyPendingAction(action);
  });
  const pending = await consumePendingAction();
  if (pending) {
    await applyPendingAction(pending);
  }
});

onUnmounted(() => {
  stopListening?.();
  revokeUrl(sourceUrl.value);
  revokeUrl(resultPreview.value?.url ?? null);
});
</script>

<template>
  <div class="min-h-screen bg-[#f5f6f8] text-gray-900">
    <!-- 简洁顶部栏 -->
    <header class="sticky top-0 z-10 border-b border-gray-200 bg-white">
      <div class="mx-auto flex h-12 max-w-6xl items-center justify-between px-3.5 sm:px-5">
        <div class="flex items-center gap-2 min-w-0">
          <img src="/favicon.svg" alt="" class="h-6 w-6 shrink-0 rounded" />
          <h1 class="truncate text-sm font-semibold text-gray-900">鸭鸭图工具</h1>
          <span class="hidden text-xs text-gray-400 sm:inline">
            兼容 SS_tools V1.2 · 纯本地离线
          </span>
        </div>

        <button
          v-if="inExtension && !isFullTab"
          type="button"
          title="在独立大标签页中打开"
          class="inline-flex shrink-0 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 hover:text-gray-900 cursor-pointer"
          @click="openInFullTab"
        >
          <ExternalLink class="h-3.5 w-3.5" />
          <span>全屏页</span>
        </button>
      </div>
    </header>

    <!-- 主体：侧边栏自动单列，大屏/全屏页自动双列 -->
    <main class="mx-auto max-w-6xl px-3.5 py-4 sm:px-5 sm:py-5">
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <!-- 控制区 -->
        <section class="lg:col-span-5">
          <div class="rounded-xl border border-gray-200 bg-white">
            <div class="px-3.5 pt-1.5">
              <ModeTabs v-model="mode" :disabled="isBusy" />
            </div>

            <div class="space-y-4 p-4">
              <DropZone
                :mode="mode"
                :file="selectedFile"
                :encode-input-type="encodeInputType"
                :text-input="textInput"
                :disabled="isBusy"
                @select-file="selectedFile = $event"
                @select-url="handleSelectUrl"
                @update:encode-input-type="encodeInputType = $event"
                @update:text-input="textInput = $event"
              />

              <ParamPanel
                ref="paramPanelRef"
                :mode="mode"
                :password="password"
                :compress="compress"
                :title="title"
                :carrier-file="carrierFile"
                :highlight-password="needPasswordPrompt"
                :disabled="isBusy"
                @update:password="password = $event"
                @update:compress="compress = $event"
                @update:title="title = $event"
                @select-carrier="carrierFile = $event"
                @submit="handleRun"
              />

              <div class="space-y-2 pt-0.5">
                <button
                  type="button"
                  :disabled="!canRun"
                  class="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 text-sm font-medium text-white transition hover:bg-blue-700 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-300"
                  @click="handleRun"
                >
                  <Loader2 v-if="isBusy" class="h-4 w-4 animate-spin" />
                  <span>
                    {{
                      isFetchingRemote
                        ? '正在获取网页图片…'
                        : isProcessing
                          ? stage || '处理中…'
                          : mode === 'encode'
                            ? '生成鸭鸭图'
                            : '开始解码'
                    }}
                  </span>
                </button>

                <!-- 进度条 -->
                <div v-if="isProcessing" class="space-y-1">
                  <div class="flex justify-between text-xs text-gray-500">
                    <span>{{ stage }}</span>
                    <span>{{ progress }}%</span>
                  </div>
                  <div class="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
                    <div
                      class="h-full rounded-full bg-blue-600 transition-all duration-150"
                      :style="{ width: `${progress}%` }"
                    />
                  </div>
                </div>

                <!-- 耗时提示 -->
                <div v-else-if="elapsedMs !== null" class="text-right text-xs text-gray-400">
                  耗时 {{ elapsedMs }} ms
                </div>

                <!-- 提示信息 -->
                <div
                  v-if="noticeMessage"
                  class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
                >
                  {{ noticeMessage }}
                </div>

                <!-- 错误提示 -->
                <div
                  v-if="errorMessage"
                  role="alert"
                  class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                  {{ errorMessage }}
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- 预览区 -->
        <section class="lg:col-span-7">
          <PreviewCompare
            :mode="mode"
            :source-url="sourceUrl"
            :source-kind="sourceKind"
            :source-name="selectedFile?.name ?? null"
            :source-text="textInput"
            :result="resultPreview"
            @send-to-decode="handleSendToDecode"
          />
        </section>
      </div>

      <p class="mt-3 text-center text-[11px] text-gray-400">
        提示：在任意网页右键图片可「解码并下载此鸭鸭图」或「将此图片隐藏为鸭鸭图」，也支持直接拖拽网页图片
      </p>
    </main>
  </div>
</template>
