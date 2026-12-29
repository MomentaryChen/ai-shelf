const MAX_NAME_LENGTH = 60;

// Order matters: Edge, Samsung Internet and Chrome on iOS all mention Chrome or Safari too.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bFirefox\/|\bFxiOS\//, "Firefox"],
  [/\bOPR\//, "Opera"],
  [/\bChrome\/|\bCriOS\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];

const PLATFORMS: readonly (readonly [RegExp, string])[] = [
  [/\bAndroid\b/, "Android"],
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bWindows\b/, "Windows"],
  [/\bMac OS X\b|\bMacintosh\b/, "Mac"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bLinux\b/, "Linux"],
];

/**
 * Short label for the desktop's device list, e.g. "Chrome on Android".
 * Android no longer exposes the handset model in the User-Agent, so the label
 * stops at browser and platform. Empty when nothing is recognised; the server
 * then falls back to the raw User-Agent.
 */
export function deviceNameFromUserAgent(userAgent: string): string {
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const platform = PLATFORMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const name = browser && platform ? `${browser} on ${platform}` : (browser ?? platform ?? "");
  return name.slice(0, MAX_NAME_LENGTH);
}
