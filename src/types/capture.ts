export type DeviceType = 'desktop' | 'phone';

export interface CaptureRequest {
  url: string;
  device: DeviceType;
}

export interface ViewportConfig {
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
}

export const MAX_CAPTURE_HEIGHT_PX = 10_000;

export const VIEWPORT_CONFIGS: Record<DeviceType, ViewportConfig> = {
  desktop: {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
  },
  phone: {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
};

export interface CaptureResult {
  buffer: Buffer;
  contentType: 'image/png';
  width: number;
  height: number;
  truncated: boolean;
  finalUrl: string;
}
