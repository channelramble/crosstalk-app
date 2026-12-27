import { expect, test } from "bun:test";
import { fileRequest } from "./files";

const home = "https://garden.invalid";
const path = "/api/rooms/garden/uploads/guide.pdf";
const display = (name: string) => fileRequest(path, name, home, [home])?.name;

test("native display names remain usable on every host after UTF-8 truncation", () => {
  const labels = ["花".repeat(100) + ".pdf", "a." + "b".repeat(215) + ".pdf", "🌱".repeat(91) + "abc" + ".pdf"];
  for (const label of labels) {
    const name = display(label)!;
    expect(name).toEndWith(".pdf");
    expect(name).not.toStartWith(".");
    expect(new TextEncoder().encode(name).length).toBeLessThan(240);
    expect(decodeURIComponent(encodeURIComponent(name))).toBe(name);
  }
});

test("file suggestions avoid reserved device names, launcher names and invisible format characters", () => {
  for (const name of ["NUL.txt", "CON", "Lpt1.pdf", "guide.lnk", "Garden.Desktop", "notes.command", "spring\u200f.pdf"]) {
    const result = display(name);
    if (result !== undefined) {
      expect(result).not.toMatch(/^(con|nul|lpt1)(\.|$)|\.(lnk|desktop|command)$|\p{Cf}/iu);
    }
  }
});

test("the page only forwards paths that decode cleanly and stay on the selected hub", () => {
  for (const suffix of ["uploads/%00guide", "uploads/%ZZ", "uploads/%FF", "files?path=%00", "folders/x/y?file=%7f"]) {
    expect(fileRequest("/api/rooms/garden/" + suffix, "guide", home, [home])).toBeUndefined();
  }
  expect(fileRequest(path, "guide", home, ["https://garden.invalid:8443"])).toBeUndefined();
  expect(fileRequest("/api/rooms/garden/files?path=herbs%2Fspring.txt", "spring.txt", home, [home])?.name).toBe("spring.txt");
});
