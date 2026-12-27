import type { AppTarget } from "@crosstalk/shared/native";

export interface AppOffer {
  device: string;
  /** Its installers, the usual one first, with what tells them apart when there are two. */
  files: [target: AppTarget, kind: string][];
  help: string;
}

/** The app for the device this page is open on, by what its browser says it is. */
export function installerFor(ua: string, touch: number): AppOffer | null {
  if (/Android/.test(ua))
    return {
      device: "Android",
      files: [["android", ""]],
      help: "Open the file once it's here. Android asks you to allow this browser to install apps: you can turn that off again afterwards.",
    };
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1))
    return {
      device: "iPhone and iPad",
      files: [["ios-unsigned", ""]],
      help: "Apple lets you install this file only after you sign it yourself with Xcode on a Mac. Without a Mac, open this page in Safari, choose Share → Add to Home Screen and pair from the new icon.",
    };
  if (/Macintosh/.test(ua))
    return {
      device: "Mac",
      files: [["macos", ""]],
      help: "Unzip it and drag Crosstalk to Applications. If macOS doesn't open it the first time, choose Open Anyway in System Settings → Privacy & Security.",
    };
  if (/Windows/.test(ua))
    return {
      device: "Windows",
      files: [["windows-x64", "for Intel or AMD"], ["windows-arm64", "for Arm"]],
      help: "Most PCs have an Intel or AMD processor. If Windows says it protected your PC, choose More info → Run anyway: Windows doesn't know this app yet.",
    };
  if (/Linux/.test(ua))
    return {
      device: "Linux",
      files: [["deb", "for Ubuntu or Debian"], ["flatpak", "as a Flatpak"]],
      help: "Open the file with your software manager. The first needs Ubuntu 24.04 or Debian 13, or newer. The Flatpak is for Intel and AMD processors.",
    };
  return null;
}
