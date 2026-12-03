// Fake Ollama for the e2e tests: node http server on 127.0.0.1:<port> (argv[2]). No model, no GPU, no network.
// Endpoints the backend uses: GET /api/tags, POST /api/show, POST /api/chat (stream false: one JSON; stream true: NDJSON).
// Magic words anywhere in the request messages change the answer:
//   E2E_SLOW    -> waits 12 s before answering (to test Stop on an LLM stage)
//   E2E_EMPTY   -> an empty answer
//   E2E_HTTP500 -> HTTP 500
//   E2E_XSS     -> the answer carries HTML (<img src=x onerror=...>) to prove it is never rendered as HTML
// A model other than e2e-fake:* gets HTTP 404 "model not found", like the real Ollama.
// GET /__calls returns how many /api/chat calls came in (the tests read it); every request is logged to stdout.
import http from 'node:http';

const port = Number(process.argv[2] || 9199);
const MODEL = 'e2e-fake:latest';
let chatCalls = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function answerFor(body) {
  const all = (body.messages || []).map((m) => String(m.content || '')).join('\n');
  const last = String((body.messages || []).at(-1)?.content || '');
  const system = String((body.messages || []).find((m) => m.role === 'system')?.content || '').toLowerCase();
  const xss = all.includes('E2E_XSS') ? ' <img src=x onerror="window.__e2eXss=1"> <script>window.__e2eXss=2</script>' : '';
  let text;
  if (body.stream || system.includes('mind')) {
    text = `# E2E mind map${xss}\n## First branch\n- testing\n- queue\n## Second branch\n- summary\n- safety`;
  } else if (system.includes('summar')) {
    text = `E2E summary.${xss} The video talks about testing a small web application.`;
  } else {
    // cleanup and anything else: give the text back, tidied, so paragraph counts stay sane
    text = (last.split('\n').filter((l) => l.trim()).slice(-20).join('\n') || 'E2E cleaned text.') + xss;
  }
  return { all, text };
}

const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  console.log(new Date().toISOString(), req.method, req.url, raw.length);
  const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

  if (req.method === 'GET' && req.url === '/__calls') return json(200, { chat: chatCalls });
  if (req.method === 'GET' && req.url === '/api/tags') {
    return json(200, { models: [{ name: MODEL, model: MODEL, size: 1, digest: 'e2e', details: { parameter_size: '1B', quantization_level: 'Q4' } }] });
  }
  if (req.method === 'GET' && req.url === '/api/ps') return json(200, { models: [] });
  if (req.method === 'GET' && req.url === '/api/version') return json(200, { version: '0.0.0-e2e' });
  if (req.method === 'POST' && req.url === '/api/show') {
    return json(200, { details: { parameter_size: '1B' }, model_info: { 'general.context_length': 32768 } });
  }
  if (req.method === 'POST' && req.url === '/api/chat') {
    chatCalls += 1;
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { return json(400, { error: 'bad json' }); }
    if (body.model && !String(body.model).startsWith('e2e-fake')) return json(404, { error: `model '${body.model}' not found` });
    const { all, text } = answerFor(body);
    if (all.includes('E2E_HTTP500')) return json(500, { error: 'e2e forced failure' });
    if (all.includes('E2E_SLOW')) await sleep(12000);
    const content = all.includes('E2E_EMPTY') ? '' : text;
    const base = { model: body.model || MODEL, created_at: new Date().toISOString() };
    if (!body.stream) {
      return json(200, { ...base, message: { role: 'assistant', content }, done: true, done_reason: 'stop', eval_count: 10, prompt_eval_count: 10 });
    }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    for (const piece of content.match(/[\s\S]{1,40}/g) || []) {
      res.write(JSON.stringify({ ...base, message: { role: 'assistant', content: piece }, done: false }) + '\n');
    }
    res.end(JSON.stringify({ ...base, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' }) + '\n');
    return;
  }
  json(404, { error: `fake ollama: no route ${req.method} ${req.url}` });
});

server.listen(port, '127.0.0.1', () => console.log(`fake ollama on 127.0.0.1:${port}`));
