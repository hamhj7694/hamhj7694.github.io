// Keep the worker inside the installed V2 scope.
// The bundled Tesseract accepts bytes on loadLanguage but uses the .data
// field as a *language name* on initialize. Pass just the code on that step.
// Both the language bytes and the core are local before recognition begins.
self.addEventListener('message', ({ data }) => {
  if (data?.action === 'initialize' && Array.isArray(data.payload?.langs)) {
    data.payload.langs = data.payload.langs.map((x) => (typeof x === 'string' ? x : x.code));
  }
});
importScripts('../vendor/tesseract/worker.min.js');

