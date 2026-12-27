// Drive only normal controls and routes. Never draw, edit or clone the user interface for captures.
(() => {
  let current = "", phase = 0, until = 0;
  const find = (query) => document.querySelector(query);
  function go(hash) {
    if (location.hash !== hash) location.hash = hash;
  }
  window.ctPreview = (scene, scheme) => {
    if (!window.ctGarden || !window.crosstalkNativeReceive || !find(".main .topbar")) return false;
    const key = scene + "-" + scheme;
    if (key !== current) {
      current = key;
      phase = 0;
      until = 0;
    }
    if (phase === 4) return true;
    if (phase === 0) {
      const close = find('.dialog[aria-modal="true"] .dialog-head button, .dialog-head button[aria-label="Close"]');
      if (close) { close.click(); return false; }
      if (["list","custom","console"].includes(scene)) {
        go("#/settings/device");
        phase = 1;
      } else phase = 2;
      return false;
    }
    if (phase === 1) {
      const theme = scene === "console" ? (scheme === "light" ? "wii" : "xbox") : scene === "custom" ? (scheme === "light" ? "paper" : "ocean") : null;
      const choice = theme ? find('[data-theme-tile="' + theme + '"]') : find("[data-native-system]");
      if (!choice) return false;
      choice.click();
      phase = 2;
      return false;
    }
    if (phase === 2) {
      go(scene === "list" ? "#/rooms" : scene === "settings" ? "#/settings" : "#/room/" + window.ctGarden);
      phase = 3;
      return false;
    }
    if (scene === "list") {
      if (!find(".agent-card")) return false;
    } else if (scene === "settings") {
      if (!find(".settings-page-row") || find('[aria-modal="true"]')) return false;
    } else {
      if (!find(".approval") || !find(".msg.agent pre")) return false;
      if (scene === "sheet" && !find(".dialog")) {
        find('button[aria-label="Chat settings"]')?.click();
        return false;
      }
    }
    if (!until) until = Date.now() + 550;
    if (Date.now() < until || document.fonts.status === "loading") return false;
    phase = 4;
    return true;
  };
})();

// Use exactly the same input events and stream checks in Playwright and the
// real WKWebView. Only the disposable preview hub includes this script.
window.ctMeasure = async function (openGarden) {
  const frame = () => new Promise(r => requestAnimationFrame(r));
  await frame();
  const list = Math.round(performance.now());
  if (openGarden) window.crosstalkNativeReceive(JSON.stringify({t:"act",act:openGarden}));
  else Array.from(document.querySelectorAll("button.csb-chat")).find(b => b.textContent.includes("Garden planner")).click();
  while (!document.querySelector(".composer textarea") || !document.querySelector(".messages")?.textContent.includes("planting notes")) {
    if (performance.now()-list > 12000) throw Error("Timed out opening seeded chat");
    await frame();
  }
  const chat = Math.round(performance.now()-list);
  const input = document.querySelector(".composer textarea");
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;
  const length = () => document.querySelector(".messages").textContent.length;
  const before = length();
  const times = [];
  for (let i = 0; i < 80; i++) {
    const start = performance.now();
    set.call(input,input.value+"a");
    input.dispatchEvent(new InputEvent("input",{bubbles:true,data:"a",inputType:"insertText"}));
    times.push(performance.now()-start);
    await frame();
  }
  if (input.value.length !== 80 || length() <= before) throw Error("Input loss or inactive stream");
  return {navigationToListMs:list, chatMs:chat, inputP95Ms:times.sort((a,b)=>a-b)[75], listChars:window.bytes};
};
