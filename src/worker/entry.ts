/** Worker entry, built as `dist/worker.js` and started as a module worker. */
import { InferenceCore } from "../engine/InferenceCore";
import type { MetricName, MetricsRecorder } from "../perf/metrics";
import {
  KRIDA_VERSION,
  toError,
  type MainToWorkerMessage,
  type MetricSample,
  type WorkerToMainMessage,
} from "./protocol";

/** Batches samples so they travel with the next result message. */
class MonitorProxy implements MetricsRecorder {
  private _samples: MetricSample[] = [];

  record(name: MetricName, ms: number): void {
    this._samples.push([name, ms]);
  }

  take(): MetricSample[] {
    const samples = this._samples;
    this._samples = [];
    return samples;
  }
}

// The project compiles against the DOM lib, so type the worker global by hand.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<MainToWorkerMessage>) => void) | null;
  postMessage(message: WorkerToMainMessage): void;
};

let core: InferenceCore | null = null;
let monitor: MonitorProxy | null = null;

scope.onmessage = ({ data: message }) => {
  switch (message.type) {
    case "init":
      void init(message);
      break;
    case "frame":
      detect(message);
      break;
  }
};

async function init(message: Extract<MainToWorkerMessage, { type: "init" }>): Promise<void> {
  try {
    if (message.version !== KRIDA_VERSION) {
      throw new Error(
        `VisionEngine: worker.js is Krida ${KRIDA_VERSION} but the main bundle is Krida ${message.version}. Serve worker.js from the same Krida version.`,
      );
    }
    const created = await InferenceCore.create(message.options, "module");
    core = created.core;
    monitor = message.monitoring ? new MonitorProxy() : null;
    scope.postMessage({ type: "ready", initMetrics: created.initMetrics });
  } catch (error) {
    postError({ type: "initError", error: toError(error) });
  }
}

function detect({ id, frame, startTimeMs }: Extract<MainToWorkerMessage, { type: "frame" }>): void {
  try {
    if (core === null) {
      throw new Error("VisionEngine: worker received a frame before init.");
    }
    const result = core.detect(frame, startTimeMs, monitor);
    scope.postMessage({ type: "result", id, result, metrics: monitor?.take() ?? [] });
  } catch (error) {
    postError({ type: "error", id, error: toError(error) });
  } finally {
    frame.close();
  }
}

/**
 * Posts an error, dropping its `cause` if that can't be cloned. Otherwise a failed init
 * would never reach the main thread and `create()` would never settle, and a failed frame
 * would surface as a `DataCloneError` instead of the original error.
 */
function postError(message: Extract<WorkerToMainMessage, { error: Error }>): void {
  try {
    scope.postMessage(message);
  } catch {
    const { name, message: text, stack } = message.error;
    scope.postMessage({ ...message, error: Object.assign(new Error(text), { name, stack }) });
  }
}
