/** Local OCR. Screenshots and recognized text stay in the current browser tab. */
import { detectMerchant } from "./purchase-dimensions";

type Recognizable = File | HTMLCanvasElement;
type OCRWorker = {
  recognize(image: Recognizable): Promise<{ data: { text: string } }>;
  setParameters(parameters: Record<string, string>): Promise<unknown>;
  terminate(): Promise<unknown>;
};
type OCRLibrary = {
  createWorker(lang: string, oem: number, options: {
    logger: (message: { status: string; progress?: number }) => void;
    errorHandler: (cause: unknown) => void;
    workerPath: string;
    corePath: string;
    langPath: string;
  }): Promise<OCRWorker>;
};
type OCRWindow = Window & { Tesseract?: OCRLibrary };

const ENGINE = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const WORKER_TIMEOUT = 120_000;
const RECOGNITION_TIMEOUT = 90_000;
const TERMINATION_TIMEOUT = 2_000;
let loader: Promise<OCRLibrary> | null = null;

function withTimeout<T>(operation: Promise<T>, milliseconds: number, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), milliseconds);
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function terminateWorker(worker: OCRWorker) {
  try {
    await withTimeout(
      Promise.resolve().then(() => worker.terminate()),
      TERMINATION_TIMEOUT,
      "OCR 资源清理超时",
    );
  } catch {
    // Cleanup must not hide the recognition result or keep the preview blocked.
  }
}

function workerFailureError(cause: unknown, initializing: boolean) {
  const label = initializing
    ? "OCR 模型加载失败，请检查网络、CDN 或浏览器拦截设置后重试"
    : "OCR 识别失败，请换一张清晰截图或稍后重试";
  const detail = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return new Error(detail.trim() ? `${label}（${detail.trim().slice(0, 240)}）` : label);
}

function loadEngine(): Promise<OCRLibrary> {
  if (typeof window === "undefined") return Promise.reject(new Error("请在浏览器中使用截图识别"));
  const global = window as OCRWindow;
  if (global.Tesseract) return Promise.resolve(global.Tesseract);
  if (loader) return loader;
  loader = new Promise<OCRLibrary>((resolve, reject) => {
    const script = document.createElement("script");
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      script.remove();
      reject(new Error("OCR 引擎加载超时，请检查网络或 CDN 拦截设置后重试"));
    }, 30_000);
    script.async = true;
    script.src = ENGINE;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (global.Tesseract) resolve(global.Tesseract);
      else reject(new Error("OCR 引擎加载失败"));
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      script.remove();
      reject(new Error("OCR 引擎下载失败，请检查网络或浏览器拦截设置"));
    };
    document.head.appendChild(script);
  }).catch((error) => {
    loader = null;
    throw error;
  });
  return loader;
}

async function croppedCanvas(file: File, rect: { x: number; y: number; w: number; h: number }, binary = true) {
  if (typeof createImageBitmap !== "function") throw new Error("当前浏览器不支持图片本地处理");
  const bitmap = await createImageBitmap(file);
  try {
    const sx = Math.floor(bitmap.width * rect.x);
    const sy = Math.floor(bitmap.height * rect.y);
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.floor(bitmap.width * rect.w)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.floor(bitmap.height * rect.h)));
    const scale = Math.min(3, 1800 / sw, 1350 / sh);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("无法创建图片处理画布");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    if (!binary) return canvas;

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const data = pixels.data;
    let total = 0;
    for (let index = 0; index < data.length; index += 4)
      total += data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
    const dark = total / (data.length / 4) < 110;
    for (let index = 0; index < data.length; index += 4) {
      const luminosity = data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
      const value = (dark ? 255 - luminosity : luminosity) > 170 ? 255 : 0;
      data[index] = data[index + 1] = data[index + 2] = value;
      data[index + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
}

function hasAmount(text: string) {
  return /[¥￥]\s*\d+(?:[.,]\d+)?|\d{1,9}\.\d{2}(?!\d)/.test(text);
}

export async function recognizePaymentScreenshot(file: File, onProgress: (message: string) => void) {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) throw new Error("只支持 PNG、JPG 或 WebP 图片");
  if (file.size > 10 * 1024 * 1024) throw new Error("截图不能超过 10MB");
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function")
    throw new Error("当前环境不支持浏览器本地截图识别");
  const engine = await loadEngine();
  let worker: OCRWorker | undefined;
  let initializing = true;
  let finished = false;
  let failure: Error | undefined;
  let rejectFailure!: (error: Error) => void;
  const workerFailure = new Promise<never>((_, reject) => { rejectFailure = reject; });
  // Tesseract 5 can report a language-loading failure without settling createWorker.
  // Keep a handled rejection channel for every stage, including errors arriving late.
  void workerFailure.catch(() => {});
  const observeWorker = async <T>(operation: Promise<T>): Promise<T> => {
    try {
      return await Promise.race([operation, workerFailure]);
    } catch (cause) {
      throw cause instanceof Error ? cause : workerFailureError(cause, initializing);
    }
  };
  try {
    onProgress("正在加载中英文识别模型，首次使用需要联网等待…");
    const pendingWorker = engine.createWorker("chi_sim+eng", 1, {
      workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
      corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.0.0",
      langPath: "https://tessdata.projectnaptha.com/4.0.0",
      logger: (event) => {
        if (!finished && event.status === "recognizing text")
          onProgress(`正在本机识别文字：${Math.round((event.progress ?? 0) * 100)}%`);
      },
      errorHandler: (cause) => {
        // Supplying this callback prevents Tesseract 5's message handler from throwing globally.
        if (finished || failure) return;
        failure = workerFailureError(cause, initializing);
        rejectFailure(failure);
      },
    });
    try {
      worker = await withTimeout(observeWorker(pendingWorker), WORKER_TIMEOUT, "OCR 模型加载超时，请检查网络、CDN 或浏览器存储权限后重试");
    } catch (cause) {
      void pendingWorker.then(terminateWorker).catch(() => {});
      throw cause;
    }
    initializing = false;

    const recognize = (image: Recognizable) => withTimeout(
      observeWorker(worker!.recognize(image)),
      RECOGNITION_TIMEOUT,
      "OCR 识别超时，请换一张分辨率较低的清晰截图后重试",
    );
    const fullText = (await recognize(file)).data.text;
    const results = [fullText];

    if (!detectMerchant(fullText)) {
      const trials = [
        { region: { x: 0.03, y: 0.015, w: 0.62, h: 0.18 }, binary: false, psm: "6" },
        { region: { x: 0.03, y: 0.015, w: 0.62, h: 0.18 }, binary: true, psm: "6" },
        { region: { x: 0, y: 0, w: 1, h: 0.25 }, binary: false, psm: "11" },
      ];
      for (const [index, trial] of trials.entries()) {
        if (detectMerchant(results.join("\n"))) break;
        try {
          onProgress(`正在单独识别商家信息（${index + 1}/${trials.length}）…`);
          await withTimeout(observeWorker(worker.setParameters({ tessedit_pageseg_mode: trial.psm })), 15_000, "OCR 设置超时");
          const header = await observeWorker(croppedCanvas(file, trial.region, trial.binary));
          const recognized = (await recognize(header)).data.text.trim();
          if (recognized) results.push(recognized);
        } catch {
          if (failure) throw failure;
          // Full-page OCR remains available for manual review.
        }
      }
    }
    if (!hasAmount(results.join("\n"))) {
      try {
        onProgress("正在放大识别支付金额…");
        await withTimeout(observeWorker(worker.setParameters({ tessedit_pageseg_mode: "6" })), 15_000, "OCR 设置超时");
        results.push((await recognize(await observeWorker(croppedCanvas(file, { x: 0.08, y: 0.22, w: 0.84, h: 0.58 })))).data.text);
      } catch {
        if (failure) throw failure;
        // The preview requires the user to fill any missing amount.
      }
    }
    if (failure) throw failure;
    return results.filter(Boolean).join("\n");
  } finally {
    finished = true;
    if (worker) await terminateWorker(worker);
  }
}
