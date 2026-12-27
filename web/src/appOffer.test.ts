import { expect, test } from "bun:test";
import { appFiles } from "@crosstalk/shared/native";
import { installerFor } from "./appOffer";

const uas = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
};

test("each device is offered its own installers, the usual one first", () => {
  const targets = (ua: string, touch = 0) => installerFor(ua, touch)?.files.map(([target]) => target);
  expect(targets(uas.iphone, 5)).toEqual(["ios-unsigned"]);
  // An iPad says it's a Mac: only its touch screen gives it away.
  expect(targets(uas.mac, 5)).toEqual(["ios-unsigned"]);
  expect(targets(uas.mac)).toEqual(["macos"]);
  // Android says Linux too.
  expect(targets(uas.android, 5)).toEqual(["android"]);
  expect(targets(uas.windows)).toEqual(["windows-x64", "windows-arm64"]);
  expect(targets(uas.linux)).toEqual(["deb", "flatpak"]);
  expect(installerFor("Something else", 0)).toBeNull();
});

test("every published kind of app is offered somewhere, and two on one device are told apart", () => {
  const offers = [[uas.iphone, 5], [uas.mac, 0], [uas.android, 5], [uas.windows, 0], [uas.linux, 0]].map(([ua, touch]) => installerFor(ua as string, touch as number)!);
  expect(offers.flatMap((o) => o.files.map(([target]) => target)).sort()).toEqual(Object.keys(appFiles("1.0.0")).sort() as never);
  for (const o of offers) if (o.files.length > 1) expect(new Set(o.files.map(([, kind]) => kind).filter(Boolean)).size).toBe(o.files.length);
});
