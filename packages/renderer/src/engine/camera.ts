// Camera: a pure transform from the shot's progress. UI (captions, lower thirds) never moves with the camera; only the
// background, props and actors do. Origin is the frame centre, so a zoom of 0.03 grows the picture 3% around the middle.

export interface CameraMove {
  /** total scale change across the shot (0.03 = 3% push-in) */
  zoom: number;
  /** horizontal pan across the shot as a fraction of the frame width */
  pan: number;
}

export interface CameraTransform {
  scale: number;
  translateX: number;
}

/** easeInOut cubic so a drift starts and ends softly instead of at constant speed. */
export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export function cameraAt(move: CameraMove, progress: number, frameWidth: number): CameraTransform {
  const p = easeInOut(Math.min(1, Math.max(0, progress)));
  return { scale: 1 + move.zoom * p, translateX: -move.pan * frameWidth * p };
}
