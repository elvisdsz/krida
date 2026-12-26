import type { Scene } from "../scene/Scene";
import { VisionEngine, type VisionEngineOptions } from "../engine/VisionEngine";
import type { FrameResult } from "../engine/results";
import { FrameProcessor, type FrameProcessorOptions } from "../frame/FrameProcessor";
import type { PerformanceMonitor } from "../perf/PerformanceMonitor";
import { SceneManager } from "../scene/SceneManager";

export interface SessionOptions {
  /**
   * Call `destroy()` when the user leaves the page (on `pagehide` or `beforeunload`).
   * Default: `true`.
   */
  autoCleanupOnPageLifecycle?: boolean;
}

export type SessionFrameMode = "looped" | "manual";

export interface SessionStartOptions {
  /** Video element that receives webcam frames. */
  video: HTMLVideoElement;
  /** Scenes that receive per-frame tracker results. Can be omitted, e.g. when using `update()`. */
  scenes?: Scene[];
  /** VisionEngine initialization options. */
  visionEngineOptions: VisionEngineOptions;
  /** `"manual"` leaves scheduling to the host, which calls `update()`. Default: `"looped"`. */
  frameMode?: SessionFrameMode;
  /** FrameProcessor options used to construct FrameProcessor. */
  frameProcessorOptions?: FrameProcessorOptions;
  /** Enable visual debug view. */
  debugView?: boolean;
  /** Media constraints for getUserMedia. Default: { video: true }. */
  mediaStreamConstraints?: MediaStreamConstraints;
  /**
   * Optional performance monitor. Receives session-wide metrics (camera acquire,
   * engine init) as well as per-frame metrics from the underlying FrameProcessor.
   */
  performanceMonitor?: PerformanceMonitor;
}

/**
 * High-level session that manages camera, VisionEngine, and FrameProcessor lifecycles.
 *
 * Usage:
 * ```ts
 * const kridaSession = new Session();
 * await kridaSession.start({
 *   video,
 *   scenes: [scene],
 *   visionEngineOptions: { handLandmarkerEnabled: true, poseLandmarkerEnabled: true },
 * });
 *
 * // Later:
 * kridaSession.destroy();
 * ```
 */
export class Session {
  private readonly _autoCleanupOnPageLifecycle: boolean;
  private readonly _sceneManager = new SceneManager();

  private _visionEngine: VisionEngine | null = null;
  private _frameMode: SessionFrameMode = "looped";
  private _frameProcessor: FrameProcessor | null = null;
  private _video: HTMLVideoElement | null = null;
  private _stream: MediaStream | null = null;
  private _ownedDebugCanvas: HTMLCanvasElement | null = null;
  private _startupAbortController: AbortController | null = null;

  private _isStarted: boolean = false;
  private _lifecycleListenersRegistered: boolean = false;

  private readonly _onPageLifecycle = (): void => {
    this.destroy();
  };

  constructor(options: SessionOptions = {}) {
    this._autoCleanupOnPageLifecycle = options.autoCleanupOnPageLifecycle ?? true;
  }

  /** Returns true if the session is active. */
  get isActive(): boolean {
    return this._isStarted;
  }

  /**
   * Adds given scene(s) to the scene manager.
   *
   * Use this method to add a scene dynamically to an active session.
   * Otherwise, consider adding scenes by passing them to the `scenes` option in `start()`.
   *
   * @throws {Error} If called on a Session that isn't active.
   */
  addScene = (...scenes: Scene[]): void => {
    if (!this.isActive) {
      throw new Error("Session is not active - call `start()` before `addScene`");
    }
    this._sceneManager.addScene(...scenes);
  };

  /**
   * Removes the given scene from the scene manager.
   *
   * Returns `true` if scene was found and removed.
   */
  removeScene = (scene: Scene): boolean => {
    return this._sceneManager.removeScene(scene);
  };

  /**
   * Acquire the camera, initialize the {@link VisionEngine}, bind the {@link FrameProcessor}
   * (starting it when `frameMode` is `"looped"`), and invoke every managed scene's `onStart` hook.
   * If the session is active it is destroyed first.
   */
  start = async (options: SessionStartOptions): Promise<void> => {
    this.destroy();

    const startupAbortController = new AbortController();
    this._startupAbortController = startupAbortController;
    const { signal } = startupAbortController;

    this._video = options.video;

    if (this._autoCleanupOnPageLifecycle) {
      this.registerLifecycleListeners();
    }

    const monitor = options.performanceMonitor ?? null;
    this._frameMode = options.frameMode ?? "looped";

    let stream: MediaStream | null = null;
    let visionEngine: VisionEngine | null = null;
    try {
      const includedPermissionPrompt =
        monitor !== null ? await this.cameraPermissionWillPrompt() : false;
      this.throwIfAborted(signal);
      const cameraStart = performance.now();

      stream = await navigator.mediaDevices.getUserMedia(
        options.mediaStreamConstraints ?? { video: true },
      );
      this.throwIfAborted(signal);

      this._video.srcObject = stream;
      await this.waitForVideoData(this._video, signal);

      monitor?.recordCameraAcquire(performance.now() - cameraStart, includedPermissionPrompt);

      this.throwIfAborted(signal);
      visionEngine = await VisionEngine.create(options.visionEngineOptions, monitor, signal);
      this.throwIfAborted(signal);

      // Commit all acquired resources — only reached if this call won the race.
      this._stream = stream;
      stream = null;
      this._visionEngine = visionEngine;
      visionEngine = null;

      let frameProcessorOptions: FrameProcessorOptions | undefined = options.frameProcessorOptions;

      // Create a debugCanvas if needed and none was provided via frameProcessorOptions.
      if (options.debugView && !frameProcessorOptions?.debugCanvas) {
        const debugCanvas: HTMLCanvasElement = document.createElement("canvas");
        Object.assign(debugCanvas.style, {
          position: "absolute",
          top: "0",
          left: "0",
          width: "100%",
          height: "100%",
          pointerEvents: "none",
        });
        this._video.parentElement?.appendChild(debugCanvas);
        // Don't mutate the caller's options: a restart would reuse the removed canvas.
        frameProcessorOptions = { ...frameProcessorOptions, debugCanvas };
        this._ownedDebugCanvas = debugCanvas;
      }

      this._frameProcessor = new FrameProcessor(this._visionEngine, frameProcessorOptions, monitor);

      this._sceneManager.addScene(...(options.scenes ?? []));

      this._frameProcessor.bind(this._video, this._sceneManager.onFrameAll);
      if (this._frameMode === "looped") {
        this._frameProcessor.startLoop();
      }

      this._isStarted = true;
      this._sceneManager.onStartAll();
    } catch (error) {
      visionEngine?.destroy();
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      }
      if (this._startupAbortController === startupAbortController) {
        this.destroy();
      }
      throw error;
    } finally {
      if (this._startupAbortController === startupAbortController) {
        this._startupAbortController = null;
      }
    }
  };

  /**
   * Update managed scenes with a new result and return it, or `null` if the session isn't active
   * or there is no new result.
   *
   * @param timestampMs  See {@link FrameProcessor.update}.
   * @throws If the session is active but `frameMode` is not `"manual"`.
   */
  update = (timestampMs = performance.now()): FrameResult | null => {
    return this.manualFrameProcessor()?.update(timestampMs) ?? null;
  };

  /**
   * Update managed scenes with the result for exactly the current video frame and resolve with it,
   * or `null` if the session isn't active. Await each call before starting the next.
   *
   * @param timestampMs  See {@link FrameProcessor.update}.
   * @throws If the session is active but `frameMode` is not `"manual"`.
   */
  updateAsync = async (timestampMs = performance.now()): Promise<FrameResult | null> => {
    try {
      return (await this.manualFrameProcessor()?.updateAsync(timestampMs)) ?? null;
    } catch (error) {
      // Destroyed while waiting, e.g. on pagehide.
      if (!this.isActive) {
        return null;
      }
      throw error;
    }
  };

  /**
   * Stop rendering and release all session-owned resources.
   * Safe to call multiple times.
   */
  destroy = (): void => {
    this._startupAbortController?.abort(new Error("Session start aborted"));
    this._startupAbortController = null;

    this._isStarted = false;
    this._sceneManager.removeAllScenes(); // calls `onStop()` for all active scenes

    this._frameProcessor?.destroy();
    this._frameProcessor = null;

    this._visionEngine?.destroy();
    this._visionEngine = null;

    this._ownedDebugCanvas?.remove();
    this._ownedDebugCanvas = null;

    if (this._stream) {
      for (const track of this._stream.getTracks()) {
        track.stop();
      }
      this._stream = null;
    }

    if (this._video && this._video.srcObject) {
      this._video.srcObject = null;
    }

    this._video = null;

    this.unregisterLifecycleListeners();
  };

  private manualFrameProcessor(): FrameProcessor | null {
    if (!this.isActive) {
      return null;
    }
    if (this._frameMode !== "manual") {
      throw new Error("Session.update() and updateAsync() are only available in manual frame mode");
    }
    return this._frameProcessor;
  }

  private waitForVideoData = async (
    video: HTMLVideoElement,
    signal: AbortSignal,
  ): Promise<void> => {
    if (video.readyState >= 2) {
      return;
    }

    this.throwIfAborted(signal);

    await new Promise<void>((resolve, reject) => {
      const onLoadedData = (): void => {
        cleanup();
        resolve();
      };
      const onError = (): void => {
        cleanup();
        reject(new Error("Video element failed to load stream data"));
      };
      const onAbort = (): void => {
        cleanup();
        reject(new Error("Session start aborted"));
      };

      const cleanup = (): void => {
        video.removeEventListener("loadeddata", onLoadedData);
        video.removeEventListener("error", onError);
        signal.removeEventListener("abort", onAbort);
      };

      video.addEventListener("loadeddata", onLoadedData, { once: true });
      video.addEventListener("error", onError, { once: true });
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };

  private async cameraPermissionWillPrompt(): Promise<boolean> {
    // Conservative default: if we cannot determine state, assume the call
    // may prompt so consumers do not treat the number as pure machine time.
    if (!navigator.permissions?.query) {
      return true;
    }
    try {
      const status = await navigator.permissions.query({
        name: "camera" as PermissionName,
      });
      return status.state !== "granted";
    } catch {
      return true;
    }
  }

  private throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) {
      throw new Error("Session start aborted");
    }
  }

  private registerLifecycleListeners(): void {
    if (this._lifecycleListenersRegistered) {
      return;
    }

    window.addEventListener("pagehide", this._onPageLifecycle);
    window.addEventListener("beforeunload", this._onPageLifecycle);
    this._lifecycleListenersRegistered = true;
  }

  private unregisterLifecycleListeners(): void {
    if (!this._lifecycleListenersRegistered) {
      return;
    }

    window.removeEventListener("pagehide", this._onPageLifecycle);
    window.removeEventListener("beforeunload", this._onPageLifecycle);
    this._lifecycleListenersRegistered = false;
  }
}
