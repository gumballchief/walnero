// Lets the wallet page call the Android app the way it calls the iPhone app (window.webkit.messageHandlers.kv/secure/app),
// on top of Android's WebMessageListener object window.walneroNative. Runs at document start, before the page's scripts.
// Written by the swarm (swarm/jobs/walnero-android), reviewed by the lead.
(() => {
  if (!window.walneroNative || window.webkit !== undefined) {
    return;
  }

  const PromiseCtor = Promise;
  const ErrorCtor = Error;

  window.__walneroPlatform = 'android';

  const native = window.walneroNative;
  const pending = Object.create(null);
  let nextId = 1;

  const makeHandler = (handler) => Object.freeze({
    postMessage(body) {
      const id = nextId++;
      let text;
      try {
        text = JSON.stringify({ id, handler, body });
      } catch (e) {
        return PromiseCtor.reject(new ErrorCtor('That message could not be sent'));
      }
      const promise = new PromiseCtor((resolve, reject) => {
        pending[id] = { resolve, reject };
      });
      native.postMessage(text);
      return promise;
    }
  });

  window.webkit = Object.freeze({
    messageHandlers: Object.freeze({
      kv: makeHandler('kv'),
      secure: makeHandler('secure'),
      app: makeHandler('app')
    })
  });

  native.onmessage = (event) => {
    let parsed;
    try {
      parsed = JSON.parse(event.data);
    } catch (e) {
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(pending, parsed.id)) {
      return;
    }
    const entry = pending[parsed.id];
    delete pending[parsed.id];
    if ('error' in parsed) {
      entry.reject(new ErrorCtor(parsed.error));
    } else {
      entry.resolve('result' in parsed ? parsed.result : null);
    }
  };
})();
