// Run against the disposable production build with python3 native/test_hub.py looks.
import { chromium, webkit } from "@playwright/test";
import { readFileSync } from "node:fs";

const token = readFileSync(0, "utf8");
const engines = { chromium, webkit };
const engine = process.env.CT_ENGINE || "chromium";
const browser = await engines[engine].launch();
let failures = 0;
try {
  for (const platform of (process.env.CT_PLATFORM || "ios android macos windows linux").split(" ")) {
    const phone = platform === "ios" || platform === "android";
    const page = await browser.newPage({ viewport: phone ? {width:394, height:844} : {width:866, height:800} });
    await page.addInitScript(({ token, platform }) => {
      window.crosstalkNative = Object.freeze({
        platform, protocol: 1, draws: ["bar","tabs","list","menus","alerts"], can: ["share","badge"],
        app: {version:"1", build:1, settings:[]}, device: {name:"Studio",os:"Test"},
        look: {scheme:"light",textScale:1,contrast:false,reduceMotion:true,reduceTransparency:false},
        post(json) {
          const m = JSON.parse(json);
          if (m.t === "look") window.mode = m.mode;
          if (m.t === "list") window.rowCount = m.sections.reduce((n,s) => n+s.rows.length, 0);
        }
      });
      window.crosstalkNativeSession = {t:"session",machines:[{key:"",home:true,url:location.origin,name:"Studio",token}]};
    }, { token, platform });
    await page.goto("http://127.0.0.1:8451/");
    await page.waitForFunction(() => window.rowCount === 10);
    console.log(platform, "navigation to list (ms)", await page.evaluate(() => Math.round(performance.now())));
    for (const scheme of ["light","dark"]) {
      await page.evaluate(scheme => window.crosstalkNativeReceive(JSON.stringify({t:"look",scheme})),scheme);
      for (const scene of ["list","chat","sheet","settings","custom","console"]) {
        const id = [platform,scheme,scene].join("-");
        try {
          await page.waitForFunction(([s,l]) => window.ctPreview(s,l), [scene,scheme], {polling:100,timeout:6000});
        } catch (err) {
          console.error("Waiting for",id, await page.evaluate(() => [location.hash.split("/")[1],document.documentElement.dataset.platformLook,window.mode,
            ...[".main .topbar","[data-native-system]",".agent-card",".approval",".msg.agent pre",".dialog",".settings-page-row"].map(x => document.querySelectorAll(x).length)]));
          throw err;
        }
        if (process.env.CT_SHOTS) await page.screenshot({path:process.env.CT_SHOTS+"/"+id+".png"});
        const actual = await page.evaluate(() => [document.documentElement.dataset.scheme,window.mode,document.documentElement.dataset.platformLook]);
        const mode = scene === "console" ? "web" : scene === "custom" ? "theme" : "platform";
        if (mode !== actual[1] || mode === "platform" && (actual[0] !== scheme || actual[2] !== (platform === "linux" ? "gnome" : platform))) {
          throw Error(id+" wrong appearance "+JSON.stringify(actual));
        }
        if (["chat","sheet","settings"].includes(scene)) await check(page,id);
      }
    }
    await page.close();
  }
} finally { await browser.close(); }
if (failures) throw Error(failures + " contrast failures");

// Read actual composited backgrounds under each visible line (including
// placeholders). Do not infer text contrast from a preset or a parent color.
async function check(page,id) {
  const samples = await page.evaluate(() => {
    const ctx = document.createElement("canvas").getContext("2d", {willReadFrequently:true});
    const samples = [];
    function add(el, rects, pseudo) {
      const style = getComputedStyle(el, pseudo);
      if (style.visibility !== "visible" || style.display === "none") return;
      let opacity = pseudo ? Number(style.opacity) : 1;
      for (let up = el; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
      if (opacity === 0) return;
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || size >= 18.66 && parseFloat(style.fontWeight) >= 700;
      ctx.clearRect(0,0,1,1);
      ctx.fillStyle = style.webkitTextFillColor || style.color;
      ctx.fillRect(0,0,1,1);
      const rgba = Array.from(ctx.getImageData(0,0,1,1).data);
      rgba[3] = rgba[3]/255*opacity;
      for (const r of rects) {
        const start = Math.max(0, Math.ceil(r.left)+1), end = Math.min(innerWidth-1, Math.floor(r.right)-1);
        const y = Math.round((Math.max(0,r.top)+Math.min(r.bottom,innerHeight-1))/2);
        if (end <= start || y < 0 || y >= innerHeight || r.bottom < 0 || r.top >= innerHeight) continue;
        const xs = [];
        for (const f of [.1,.25,.5,.75,.9]) {
          const x = Math.round(start+(end-start)*f);
          const at = document.elementFromPoint(x,y);
          if (at && (el.contains(at) || at.contains(el))) xs.push(x);
        }
        if (xs.length) samples.push({name: el.closest("[class]")?.classList[0] || el.localName, rgba, xs, y, min:large ? 3 : 4.5});
      }
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim() || node.parentElement.closest("textarea,script,style,option")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      add(node.parentElement,range.getClientRects());
    }
    for (const el of document.querySelectorAll("input,textarea,select")) {
      if (!["checkbox","radio","hidden","file","range"].includes(el.type) && (el.value || el.placeholder))
        add(el,el.getClientRects(),el.value ? null : "::placeholder");
    }
    return samples;
  });
  if (samples.length < 4) throw Error(id + " too few visible text samples");
  const hide = await page.addStyleTag({content: `*,*::before,*::after,::placeholder {
    -webkit-text-fill-color:transparent!important; text-shadow:none!important; caret-color:transparent!important; transition:none!important;
  } svg,img {visibility:hidden!important}`});
  const png = (await page.screenshot({animations:"disabled"})).toString("base64");
  await hide.evaluate(el => el.remove());
  const readings = await page.evaluate(async ({png,samples}) => {
    const img = new Image();
    img.src = "data:image/png;base64,"+png;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(img,0,0);
    const L = rgb => rgb.slice(0,3).reduce((sum,channel,i) => {
      const f = channel / 255;
      return sum + [.2126,.7152,.0722][i]*(f <= .04045 ? f/12.92 : ((f+.055)/1.055)**2.4);
    },0);
    return samples.map(({name,rgba,xs,y,min}) => {
      const ratio = Math.min(...xs.map(x => {
        const bg = Array.from(ctx.getImageData(x,y,1,1).data);
        const a = L(bg), b = L(rgba.map((v,k) => bg[k] + (v-bg[k])*rgba[3]));
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      }));
      return {name,y,min,ratio};
    });
  },{png,samples});
  const bad = readings.filter(r => r.ratio < r.min);
  failures += bad.length;
  console.log(id, readings.length, "lines, minimum",Math.min(...readings.map(r => r.ratio)).toFixed(2),
    bad.map(r => r.name+"@"+r.y+"="+r.ratio.toFixed(2)).join(", "));
}
