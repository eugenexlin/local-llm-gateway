export type GestureMode = "none" | "pending" | "horizontal" | "vertical" | "pan" | "pinch";

export interface GestureState {
  mode: GestureMode;
  startX: number;
  startY: number;
  startTime: number;
  startPanX: number;
  startPanY: number;
  deltaY: number;
  startInfoScroll: number;
  infoScroll: number;
  infoGesture: boolean;
  openedInfo: boolean;
  pinchStartDist: number;
  pinchStartZoom: number;
  pinchStartMidX: number;
  pinchStartMidY: number;
  pinchStartPanX: number;
  pinchStartPanY: number;
  lastPanSampleX: number;
  lastPanSampleY: number;
  lastPanSampleTime: number;
  panVelocityX: number;
  panVelocityY: number;
  currentPanX: number;
  currentPanY: number;
  lastTapAt: number;
  tapTarget: "image" | "info" | "other";
  moved: boolean;
}

export const initialGestureState = (): GestureState => ({
  mode: "none",
  startX: 0,
  startY: 0,
  startTime: 0,
  startPanX: 0,
  startPanY: 0,
  deltaY: 0,
  startInfoScroll: 0,
  infoScroll: 0,
  infoGesture: false,
  openedInfo: false,
  pinchStartDist: 0,
  pinchStartZoom: 1,
  pinchStartMidX: 0,
  pinchStartMidY: 0,
  pinchStartPanX: 0,
  pinchStartPanY: 0,
  lastPanSampleX: 0,
  lastPanSampleY: 0,
  lastPanSampleTime: 0,
  panVelocityX: 0,
  panVelocityY: 0,
  currentPanX: 0,
  currentPanY: 0,
  lastTapAt: 0,
  tapTarget: "other",
  moved: false,
});
