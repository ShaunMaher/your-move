/**
 * A short name for a signed-in device (07 §1, 06 §9.9; alpha A34 review P-8): "Safari on iPhone"
 * from its user agent, so the devices list and its buttons read well on a narrow screen and to a
 * screen reader. A rough guess from well-known tokens, never used for anything but this label.
 */

/** Browsers, most specific first: several of them also say "Chrome" or "Safari". */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//u, "Edge"],
  [/\b(?:OPR|Opera)\//u, "Opera"],
  [/\bSamsungBrowser\//u, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\//u, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//u, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//u, "Safari"],
];

/** Devices and systems, most specific first: an iPhone's user agent also says "Mac OS X". */
const DEVICES: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/u, "iPhone"],
  [/\biPad\b/u, "iPad"],
  [/\biPod\b/u, "iPod"],
  [/\bAndroid\b/u, "Android"],
  [/\bCrOS\b/u, "Chromebook"],
  [/\bMacintosh\b/u, "Mac"],
  [/\bWindows\b/u, "Windows"],
  [/\bLinux\b/u, "Linux"],
];

function firstMatch(text: string, table: readonly (readonly [RegExp, string])[]): string | null {
  return table.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** "Safari on iPhone", "Chrome", "iPad", or "Unknown device" when nothing is recognised. */
export function deviceLabel(userAgent: string | null): string {
  if (userAgent === null) return "Unknown device";
  const browser = firstMatch(userAgent, BROWSERS);
  const device = firstMatch(userAgent, DEVICES);
  if (browser !== null && device !== null) return `${browser} on ${device}`;
  return browser ?? device ?? "Unknown device";
}
