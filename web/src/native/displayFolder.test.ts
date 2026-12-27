import { expect, test } from "bun:test";
import { displayFolderPath } from "../nativeHost";
import { folderName, folderRepeatsName } from "../chatList";

test("native labels use the remote folder without displaying a Windows account or a share path", () => {
  const drive = displayFolderPath("D:\\Projects\\Garden-planner\\");
  expect(folderName(drive)).toBe("Garden-planner");
  expect(folderRepeatsName("Garden planner", drive)).toBe(true);
  expect(folderName(displayFolderPath("\\\\studio\\Projects\\Notes"))).toBe("Notes");
  expect(displayFolderPath("/srv/June\\July")).toBe("/srv/June\\July");
});
