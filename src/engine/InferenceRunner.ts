import type { CoreResult } from "./InferenceCore";

/** Receives the result of each frame passed to {@link InferenceRunner.submit}. */
export type SubmitResultHandler = (result: CoreResult) => void;

/**
 * Runs {@link InferenceCore} on some thread. Each result is delivered exactly once: results of
 * {@link submit} go to the {@link SubmitResultHandler}, and results of {@link submitAndWait}
 * resolve its promise.
 */
export interface InferenceRunner {
  /** The error that made this runner unusable, or `null`. */
  readonly error: Error | null;
  /** Submit the video's current frame, unless busy. Returns `false` if the frame was skipped. */
  submit(video: HTMLVideoElement, startTimeMs: number): boolean;
  /** Submit the video's current frame, waiting for the frame the runner is busy with. */
  submitAndWait(video: HTMLVideoElement, startTimeMs: number): Promise<CoreResult>;
  destroy(): void;
}
