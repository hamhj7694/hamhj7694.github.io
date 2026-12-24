// Inference receives verified local files through a private channel. The
// frame and its blob worker cannot fetch HTTP(S), including to this site.
import { Wllama } from '../vendor/wllama/wllama.js';
let channel, model, url;
const silent = () => {};
window.addEventListener('message', async (event) => {
  if (
    channel ||
    parent === window ||
    event.source !== parent ||
    event.origin !== location.origin ||
    event.data !== 'start-local-ai' ||
    !event.ports[0]
  )
    return;
  channel = event.ports[0];
  let busy = false,
    vision = false;
  channel.onmessage = async ({ data }) => {
    if (busy) return;
    busy = true;
    try {
      if (data.files && !model) {
        const [wasm, ...weights] = data.files;
        vision = weights.length === 2;
        url = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
        model = new Wllama(
          { default: url },
          { logger: { debug: silent, warn: silent, log: silent, error: silent }, suppressNativeLog: true }
        );
        await model.loadModel(weights, {
          n_ctx: 1536,
          n_batch: 96,
          n_ubatch: 96,
          n_threads: 1,
          n_parallel: 1,
          n_gpu_layers: 0,
          warmup: false,
          reasoning: false,
          default_template_kwargs: { enable_thinking: false }
        });
        channel.postMessage({ ready: true });
      } else if (data.messages && model) {
        const chunks = await model.createChatCompletion({
          messages: data.messages,
          stream: true,
          max_tokens: vision ? 220 : 144,
          temperature: vision ? 0 : 0.18,
          top_p: 0.8,
          top_k: 20,
          penalty_repeat: vision ? 1 : 1.12,
          seed: 42,
          chat_template_kwargs: { enable_thinking: false }
        });
        let reason = '';
        for await (const chunk of chunks) {
          const choice = chunk.choices[0];
          if (choice?.delta?.content) channel.postMessage({ delta: choice.delta.content });
          if (choice?.finish_reason) reason = choice.finish_reason;
        }
        channel.postMessage({ done: true, limited: reason === 'length' });
      }
    } catch (e) {
      // Do not propagate native logs, which may contain prompt fragments.
      const message = /memory|allocate/i.test(e.message)
        ? '메모리가 부족해요. 다른 앱을 닫고 다시 시도해 주세요.'
        : /context|token limit/i.test(e.message)
          ? '질문이 너무 길어요. 문장 하나를 선택하거나 질문을 줄여 주세요.'
          : '이 기기에서 AI를 실행하지 못했어요. 최신 Chrome에서 다시 시도해 주세요.';
      channel.postMessage({ error: message });
    } finally {
      busy = false;
    }
  };
});
window.addEventListener('pagehide', () => {
  channel?.close();
  model?.exit().catch(silent);
  if (url) URL.revokeObjectURL(url);
});
