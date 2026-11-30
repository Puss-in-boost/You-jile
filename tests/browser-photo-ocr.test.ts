import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { recognizePaymentScreenshot } from "../src/lib/browser-photo-ocr";

const recognizedText = "微信支付\n支付成功\n支付金额 ¥18.50\n商户名称 瑞幸咖啡\n交易时间 2026-11-18";
const screenshot = new File(["synthetic image bytes"], "payment.png", { type: "image/png" });
type WorkerStub = {
  recognize: () => Promise<{ data: { text: string } }>;
  setParameters: () => Promise<void>;
  terminate: () => Promise<void>;
};

type WorkerOptionsStub = {
  errorHandler?: (cause: unknown) => void;
  logger: (event: { status: string; progress?: number }) => void;
};

function installBrowser(
  context: TestContext,
  createWorker: (lang: string, oem: number, options: WorkerOptionsStub) => Promise<WorkerStub>,
) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { Tesseract: { createWorker } } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {} });
  context.mock.timers.enable({ apis: ["setTimeout"] });
  context.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });
}

for (const cleanup of ["rejects", "never settles", "throws"] as const) {
  for (const recognition of ["succeeds", "fails"] as const) {
    test(`OCR ${recognition} returns its original outcome when worker termination ${cleanup}`, async (context) => {
      let terminationCalls = 0;
      let settled = false;
      const recognitionError = new Error("original recognition error");
      const worker: WorkerStub = {
        recognize: async () => {
          if (recognition === "fails") throw recognitionError;
          return { data: { text: recognizedText } };
        },
        setParameters: async () => {},
        terminate: () => {
          terminationCalls += 1;
          if (cleanup === "throws") throw new Error("synchronous cleanup error");
          if (cleanup === "rejects") return Promise.reject(new Error("cleanup rejected"));
          return new Promise(() => {});
        },
      };
      installBrowser(context, async () => worker);
      const outcome = recognizePaymentScreenshot(screenshot, () => {}).then(
        (text) => { settled = true; return { text, error: undefined }; },
        (error: unknown) => { settled = true; return { text: undefined, error }; },
      );
      await setImmediate();
      assert.equal(terminationCalls, 1);
      if (cleanup === "never settles") {
        context.mock.timers.tick(1_999);
        await setImmediate();
        assert.equal(settled, false);
        context.mock.timers.tick(1);
      }
      const result = await outcome;
      assert.equal(settled, true);
      assert.equal(result.text, recognition === "succeeds" ? recognizedText : undefined);
      assert.equal(result.error, recognition === "fails" ? recognitionError : undefined);
    });
  }
}

test("OCR recognition timeout returns even when worker termination never settles", async (context) => {
  let terminationCalls = 0;
  const worker: WorkerStub = {
    recognize: () => new Promise(() => {}),
    setParameters: async () => {},
    terminate: () => { terminationCalls += 1; return new Promise(() => {}); },
  };
  installBrowser(context, async () => worker);
  const assertion = assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), /OCR 识别超时/);
  await setImmediate();
  context.mock.timers.tick(90_000);
  await setImmediate();
  assert.equal(terminationCalls, 1);
  context.mock.timers.tick(2_000);
  await assertion;
});

test("a worker arriving after model timeout is still terminated without delaying the timeout error", async (context) => {
  let releaseWorker!: (worker: WorkerStub) => void;
  let terminationCalls = 0;
  const pendingWorker = new Promise<WorkerStub>((resolve) => { releaseWorker = resolve; });
  installBrowser(context, () => pendingWorker);
  const assertion = assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), /OCR 模型加载超时/);
  await setImmediate();
  context.mock.timers.tick(120_000);
  await assertion;
  assert.equal(terminationCalls, 0);
  releaseWorker({
    recognize: async () => ({ data: { text: recognizedText } }),
    setParameters: async () => {},
    terminate: () => { terminationCalls += 1; return new Promise(() => {}); },
  });
  await setImmediate();
  assert.equal(terminationCalls, 1);
  context.mock.timers.tick(2_000);
  await setImmediate();
});

test("model initialization rejection permits a subsequent successful OCR attempt", async (context) => {
  const initializationError = new Error("model download failed");
  let creationCalls = 0;
  let terminationCalls = 0;
  installBrowser(context, async () => {
    creationCalls += 1;
    if (creationCalls === 1) throw initializationError;
    return {
      recognize: async () => ({ data: { text: recognizedText } }),
      setParameters: async () => {},
      terminate: async () => { terminationCalls += 1; },
    };
  });
  await assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), (error) => error === initializationError);
  assert.equal(terminationCalls, 0);
  assert.equal(await recognizePaymentScreenshot(screenshot, () => {}), recognizedText);
  assert.equal(creationCalls, 2);
  assert.equal(terminationCalls, 1);
});


// Tesseract 5.1.1 rejects the job first, then throws globally when no errorHandler exists.
function dispatchRejectedMessage(options: WorkerOptionsStub, cause: unknown, rejectJob?: (cause: unknown) => void) {
  rejectJob?.(cause);
  if (options.errorHandler) options.errorHandler(cause);
  else throw new Error(String(cause));
}

test("a model download error callback rejects immediately even if createWorker remains pending", async (context) => {
  let options!: WorkerOptionsStub;
  let releaseWorker!: (worker: WorkerStub) => void;
  let terminationCalls = 0;
  let recognitionCalls = 0;
  const pendingWorker = new Promise<WorkerStub>((resolve) => { releaseWorker = resolve; });
  installBrowser(context, async (_lang, _oem, providedOptions) => {
    options = providedOptions;
    return pendingWorker;
  });
  const assertion = assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), /OCR 模型加载失败.*网络.*CDN.*Failed to fetch/);
  await setImmediate();
  assert.equal(typeof options.errorHandler, "function");
  assert.doesNotThrow(() => dispatchRejectedMessage(options, "TypeError: Failed to fetch"));
  await assertion;
  assert.equal(terminationCalls, 0);
  releaseWorker({
    recognize: async () => { recognitionCalls++; return { data: { text: recognizedText } }; },
    setParameters: async () => {},
    terminate: () => { terminationCalls++; return new Promise(() => {}); },
  });
  await setImmediate();
  assert.equal(terminationCalls, 1);
  assert.equal(recognitionCalls, 0);
  context.mock.timers.tick(2_000);
  await setImmediate();
});

test("a synchronous model error callback is caught without an unhandled rejection", async (context) => {
  installBrowser(context, async (_lang, _oem, options) => {
    dispatchRejectedMessage(options, new TypeError("Failed to fetch"));
    return new Promise(() => {});
  });
  await assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), /OCR 模型加载失败.*Failed to fetch/);
});

for (const rejectJob of [false, true]) {
  test(`recognition worker errors remain catchable when the job ${rejectJob ? "also rejects" : "stays pending"}`, async (context) => {
    let options!: WorkerOptionsStub;
    let rejectRecognition!: (cause: unknown) => void;
    let terminationCalls = 0;
    const worker: WorkerStub = {
      recognize: () => new Promise((_resolve, reject) => { rejectRecognition = reject; }),
      setParameters: async () => {},
      terminate: async () => { terminationCalls++; },
    };
    installBrowser(context, async (_lang, _oem, providedOptions) => { options = providedOptions; return worker; });
    const assertion = assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), (cause) =>
      cause instanceof Error && /OCR 识别失败.*synthetic worker failure/.test(cause.message));
    await setImmediate();
    assert.doesNotThrow(() => dispatchRejectedMessage(options, "synthetic worker failure", rejectJob ? rejectRecognition : undefined));
    await assertion;
    assert.equal(terminationCalls, 1);
  });
}

test("fatal worker errors in optional crop setup cannot be swallowed as a successful preview", async (context) => {
  let options!: WorkerOptionsStub;
  let parameterCalls = 0;
  let terminationCalls = 0;
  const worker: WorkerStub = {
    recognize: async () => ({ data: { text: "支付成功 ¥18.50" } }),
    setParameters: () => { parameterCalls++; return new Promise(() => {}); },
    terminate: async () => { terminationCalls++; },
  };
  installBrowser(context, async (_lang, _oem, providedOptions) => { options = providedOptions; return worker; });
  const assertion = assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), /OCR 识别失败.*synthetic parameter failure/);
  await setImmediate();
  assert.equal(parameterCalls, 1);
  assert.doesNotThrow(() => dispatchRejectedMessage(options, "synthetic parameter failure"));
  await assertion;
  assert.equal(terminationCalls, 1);
});

test("a model callback failure permits a fresh successful attempt", async (context) => {
  let firstOptions!: WorkerOptionsStub;
  let creations = 0;
  let terminations = 0;
  installBrowser(context, async (_lang, _oem, options) => {
    creations++;
    if (creations === 1) {
      firstOptions = options;
      return new Promise(() => {});
    }
    return {
      recognize: async () => ({ data: { text: recognizedText } }),
      setParameters: async () => {},
      terminate: async () => { terminations++; },
    };
  });
  const firstAttempt = assert.rejects(recognizePaymentScreenshot(screenshot, () => {}), /OCR 模型加载失败/);
  await setImmediate();
  dispatchRejectedMessage(firstOptions, "Failed to fetch");
  await firstAttempt;
  assert.equal(await recognizePaymentScreenshot(screenshot, () => {}), recognizedText);
  assert.equal(creations, 2);
  assert.equal(terminations, 1);
});

test("late worker error and progress callbacks cannot affect a completed attempt", async (context) => {
  let options!: WorkerOptionsStub;
  const progress: string[] = [];
  installBrowser(context, async (_lang, _oem, providedOptions) => {
    options = providedOptions;
    return {
      recognize: async () => ({ data: { text: recognizedText } }),
      setParameters: async () => {},
      terminate: async () => {},
    };
  });
  assert.equal(await recognizePaymentScreenshot(screenshot, (message) => progress.push(message)), recognizedText);
  const completedProgress = progress.length;
  assert.doesNotThrow(() => dispatchRejectedMessage(options, "late synthetic worker failure"));
  options.logger({ status: "recognizing text", progress: 0.5 });
  await setImmediate();
  assert.equal(progress.length, completedProgress);
});
