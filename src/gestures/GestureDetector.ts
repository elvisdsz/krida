import type { TrackerResult } from "../engine/results";

export interface GestureState {
  /** Confidence from 0 to 1 that the gesture is being performed. */
  readonly confidence: number;

  /** Whether the gesture is active, after the thresholds and waits in {@link GestureOptions}. */
  readonly isActive: boolean;

  /**
   * `true` on exactly one result per activation: the one where the gesture activates. If you might
   * skip a result or read one twice, compare `isActive` with the value you last saw instead.
   */
  readonly justActivated: boolean;

  /**
   * `true` on exactly one result per deactivation: the one where the gesture deactivates. If you
   * might skip a result or read one twice, compare `isActive` with the value you last saw instead.
   */
  readonly justDeactivated: boolean;

  /** startTimeMs when last activated; -1 if inactive. */
  readonly activeSince: number;

  /**
   * Optional position associated with the gesture, or null if not applicable. While active, the
   * last position is kept on frames where none is detected.
   */
  readonly position: { x: number; y: number; z: number } | null;
}

/** Options for a gesture detector. Options left unset take the detector's defaults. */
export interface GestureOptions {
  /** Key for this gesture in the result's `gestures` map. Default: the detector's built-in name. */
  name?: string;
  /** Confidence threshold (0 to 1) to enter active state. */
  activateAt?: number;
  /** Confidence threshold (0 to 1) to leave active state. Must not exceed activateAt. */
  deactivateAt?: number;
  /**
   * Milliseconds (of `startTimeMs`) that confidence must stay at or above `activateAt` before
   * activating. `0` activates at once.
   */
  activateAfterMs?: number;
  /**
   * Milliseconds that confidence must stay below `deactivateAt` before deactivating; also bridges
   * brief tracking dropouts. `0` deactivates at once.
   */
  deactivateAfterMs?: number;
}

/** Defaults a detector passes to {@link GestureDetector}. The waits default to `0`. */
export type GestureDefaults = Required<Pick<GestureOptions, "activateAt" | "deactivateAt">> &
  Pick<GestureOptions, "activateAfterMs" | "deactivateAfterMs">;

/** Raw output of a detector's gesture-specific computation, before the state machine is applied. */
export interface GestureReading {
  confidence: number;
  position: { x: number; y: number; z: number } | null;
}

export abstract class GestureDetector<TResult extends TrackerResult> {
  readonly name: string;
  private readonly _activateAt: number;
  private readonly _deactivateAt: number;
  private readonly _activateAfterMs: number;
  private readonly _deactivateAfterMs: number;

  private _isActive = false;
  private _activeSince = -1;
  /** startTimeMs of the first frame of the current run that could flip the state; -1 if none. */
  private _pendingSince = -1;
  private _lastPosition: GestureReading["position"] = null;

  constructor(defaultName: string, defaults: GestureDefaults, options: GestureOptions = {}) {
    this.name = options.name ?? defaultName;
    this._activateAt = options.activateAt ?? defaults.activateAt;
    this._deactivateAt = options.deactivateAt ?? defaults.deactivateAt;
    this._activateAfterMs = options.activateAfterMs ?? defaults.activateAfterMs ?? 0;
    this._deactivateAfterMs = options.deactivateAfterMs ?? defaults.deactivateAfterMs ?? 0;
    checkOptions(this.name, {
      activateAt: this._activateAt,
      deactivateAt: this._deactivateAt,
      activateAfterMs: this._activateAfterMs,
      deactivateAfterMs: this._deactivateAfterMs,
    });
  }

  /** Compute this frame's raw confidence and position. Implemented by each detector. */
  protected abstract detect(trackerResult: TResult): GestureReading;

  update(trackerResult: TResult): GestureState {
    const wasActive = this._isActive;
    const now = trackerResult.startTimeMs;
    const { confidence, position: detectedPosition } = this.detect(trackerResult);

    // Flip once confidence has stayed past the other state's threshold for its wait.
    const wantsFlip = this._isActive
      ? confidence < this._deactivateAt
      : confidence >= this._activateAt;
    if (!wantsFlip) {
      this._pendingSince = -1;
    } else {
      if (this._pendingSince < 0) this._pendingSince = now;
      const waitMs = this._isActive ? this._deactivateAfterMs : this._activateAfterMs;
      if (now - this._pendingSince >= waitMs) {
        this._isActive = !this._isActive;
        this._pendingSince = -1;
      }
    }

    const justActivated = !wasActive && this._isActive;
    const justDeactivated = wasActive && !this._isActive;

    if (justActivated) this._activeSince = now;
    else if (justDeactivated) this._activeSince = -1;

    // While active, keep the last position on frames where nothing is detected.
    const position = detectedPosition ?? (this._isActive ? this._lastPosition : null);
    this._lastPosition = position;

    return {
      confidence,
      isActive: this._isActive,
      justActivated,
      justDeactivated,
      activeSince: this._activeSince,
      position,
    };
  }

  reset(): void {
    this._isActive = false;
    this._activeSince = -1;
    this._pendingSince = -1;
    this._lastPosition = null;
  }
}

/** Throws if a detector's resolved options are invalid. */
function checkOptions(name: string, options: Required<Omit<GestureOptions, "name">>): void {
  for (const [option, value] of [
    ["activateAt", options.activateAt],
    ["deactivateAt", options.deactivateAt],
  ] as const) {
    // Written so NaN fails too.
    if (!(value >= 0 && value <= 1)) {
      throw new RangeError(`Gesture '${name}': ${option} (${value}) must be between 0 and 1`);
    }
  }
  if (options.deactivateAt > options.activateAt) {
    throw new RangeError(
      `Gesture '${name}': deactivateAt (${options.deactivateAt}) must be less than or equal to activateAt (${options.activateAt})`,
    );
  }
  for (const [option, value] of [
    ["activateAfterMs", options.activateAfterMs],
    ["deactivateAfterMs", options.deactivateAfterMs],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(
        `Gesture '${name}': ${option} (${value}) must be a finite number of milliseconds, 0 or more`,
      );
    }
  }
}
