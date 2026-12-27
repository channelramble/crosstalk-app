// Portable baseline for native/test_hub.py speed. Compare DOM sidebar vs.
// a bridge consumer, before adding platform startup and native paint costs.
import { readFileSync } from "node:fs";
import { chromium, webkit } from "@playwright/test";

const token = readFileSync(0, "utf8");
for (const browserType of [chromium,webkit]) {
  for (const native of [false,true]) {
    const browser = await browserType.launch();
    try {
      const page = await browser.newPage({viewport:{width:1280,height:820},reducedMotion:"reduce"});
      await page.addInitScript(({native,token}) => {
        if (!native) {
          localStorage.setItem("crosstalk.conn.v1",JSON.stringify({baseUrl:"",token,deviceName:"Studio"}));
          return;
        }
        window.crosstalkNative = {
          protocol:1, platform:"macos", app:{version:"1",build:1}, device:{name:"Studio",os:"Test"},
          draws:["bar","tabs","list","menus","alerts"],can:["badge","listOutlines"],
          look:{scheme:"light",textScale:1,reduceMotion:true,contrast:false,reduceTransparency:false},
          post(json) {
            const message = JSON.parse(json);
            if (message.t !== "list") return;
            const rows = message.sections.flatMap(s => s.rows);
            if (rows.length === 300) {
              window.openGarden = rows.find(r => r.title === "Garden planner")?.act;
              window.bytes = json.length;
            }
          }
        };
        window.crosstalkNativeSession = {t:"session",machines:[{key:"",url:location.origin,home:true,name:"Studio",token}]};
      },{native,token});
      await page.goto("http://127.0.0.1:8451/", {waitUntil:"domcontentloaded"});
      await page.waitForFunction(() => window.openGarden || Array.from(document.querySelectorAll("button.csb-chat")).some(b => b.textContent.includes("Garden planner")), null, {timeout:10000});
      const result = await page.evaluate(() => window.ctMeasure(window.openGarden));
      console.log(browserType.name(),native ? "bridge" : "browser",JSON.stringify(result));
    } finally { await browser.close(); }
  }
}
