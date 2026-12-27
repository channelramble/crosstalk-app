// Install only after the top-level, paired-origin bootstrap. A pre-bridge
// page reads the browser's two old keys before it mounts. Keep those keys in
// the document's memory, so even on that hub the profile never stores a token.
(() => {
  if (window !== window.top || !window.crosstalkNative || !window.crosstalkNativeSession) return;
  const one = "crosstalk.conn.v1";
  const many = "crosstalk.machines.v1";
  const proto = Storage.prototype;
  const original = {getItem:proto.getItem, setItem:proto.setItem, removeItem:proto.removeItem, clear:proto.clear};
  const memory = new Map();
  let started = false;
  function use(storage, key) {
    if (storage !== window.localStorage || (key !== one && key !== many)) return false;
    if (started) return true;
    // Newer pages consume this object on startup. Never expose their session
    // through the compatibility keys, even if a caller writes to them.
    const session = window.crosstalkNativeSession;
    if (!session || window.crosstalkNativeReceive) return true;
    const home = session.machines.find(m => m.home && m.url === location.origin);
    if (!home) return true;
    const list = session.machines.map(m => ({baseUrl:m.home ? "" : m.url, deviceName:m.name, token:m.token}));
    memory.set(one,JSON.stringify(list.find(c => !c.baseUrl)));
    memory.set(many,JSON.stringify({list,active:""}));
    started = true;
    delete window.crosstalkNativeSession;
    return true;
  }
  // Old clients write the machines list and its single-machine mirror
  // together. Send a single validated snapshot, never a partially signed-out one.
  let queued = false;
  function save() {
    if (!started || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      try {
        const list = memory.has(many) ? JSON.parse(memory.get(many)).list : memory.has(one) ? [JSON.parse(memory.get(one))] : [];
        const machines = list.map(c => {
          const url = new URL(c.baseUrl || location.origin);
          if (url.origin !== (c.baseUrl || location.origin) || !/^https?:$/.test(url.protocol) || !c.token) throw Error();
          const home = url.origin === location.origin;
          return {key:home ? "" : url.origin,home,url:url.origin,name:c.deviceName,token:c.token};
        });
        window.crosstalkNative.post(JSON.stringify({t:"session",machines}));
      } catch { /* Ignore malformed state. The host independently validates each snapshot. */ }
    });
  }
  proto.getItem = function(key) {
    return use(this,key) ? memory.get(key) ?? null : original.getItem.call(this,key);
  };
  proto.setItem = function(key,value) {
    if (!use(this,key)) return original.setItem.call(this,key,value);
    if (started) { memory.set(key,String(value)); save(); }
  };
  proto.removeItem = function(key) {
    if (!use(this,key)) return original.removeItem.call(this,key);
    memory.delete(key);
    save();
  };
  proto.clear = function() {
    if (this === window.localStorage) { memory.clear(); save(); }
    return original.clear.call(this);
  };
})();
