import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT) || 3000;
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const OBSCURIFY_URL = "https://obscurify.ai/anon/chat/completions";
const OBSCURIFY_REFERER = "https://obscurify.ai/";

const FALCON_BASE = "https://chat.falconllm.tii.ae";
const FALCON_PAGE = `${FALCON_BASE}/anonymous-chat`;
const FALCON_SIGNUP_URL =
  "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=AIzaSyAtl1fmlZD2zZ7tl__gnGn1tuVDSIv4wm0";
const FALCON_SIGNIN_URL = `${FALCON_BASE}/api/v1/auths/firebase-signin`;
const FALCON_CHAT_URL = `${FALCON_BASE}/api/chat/completions`;
const FALCON_TOKEN_AGE = 5 * 60 * 60 * 1000;

const MODELS = [
  {
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    provider: "obscurify",
    upstream: "deepseek/deepseek-v4-flash",
    description: "Obscurify.ai guest model (free, 30 messages per hour)",
  },
  {
    id: "falcon-7b",
    name: "Falcon 7B",
    provider: "falcon",
    upstream: "falcon-h1-7b-instruct",
    description: "Falcon-H1 7B Instruct on Falcon Chat (TII)",
  },
  {
    id: "falcon-reasoning-7b",
    name: "Falcon Reasoning 7B",
    provider: "falcon",
    upstream: "falcon-h1r-7b",
    description: "Falcon-H1R 7B reasoning model on Falcon Chat (TII)",
  },
  {
    id: "falcon-intelligent-qa",
    name: "Falcon Intelligent QA",
    provider: "falcon",
    upstream: "falcon-intelligent-qa",
    description: "Falcon Intelligent QA on Falcon Chat (TII)",
  },
  {
    id: "falcon-emirati-7b",
    name: "Falcon Emirati 7B",
    provider: "falcon",
    upstream: "falcon-h1-7b-emirati",
    description: "Falcon-Emirati 7B on Falcon Chat (TII)",
  },
  {
    id: "falcon-vision-7b",
    name: "Falcon 3 Vision 7B",
    provider: "falcon",
    upstream: "falcon3-vision-7b-instruct",
    description: "Falcon 3 Vision 7B on Falcon Chat (TII)",
  },
  {
    id: "falcon-arabic-3b",
    name: "Falcon Arabic 3B",
    provider: "falcon",
    upstream: "falcon-h1-arabic-3b-instruct",
    description: "Falcon-H1 Arabic 3B on Falcon Chat (TII)",
  },
  {
    id: "falcon-arabic-7b",
    name: "Falcon Arabic 7B",
    provider: "falcon",
    upstream: "falcon-h1-arabic-7b-instruct",
    description: "Falcon-H1 Arabic 7B on Falcon Chat (TII)",
  },
  {
    id: "falcon-arabic-34b",
    name: "Falcon Arabic 34B",
    provider: "falcon",
    upstream: "falcon-h1-arabic-34b-instruct",
    description: "Falcon-H1 Arabic 34B on Falcon Chat (TII)",
  },
];

const DEFAULT_MODEL = "deepseek-v4-flash";

const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/script.js": ["script.js", "text/javascript; charset=utf-8"],
};

const falcon = {
  token: "",
  tokenTime: 0,
  pending: null,
};

if (typeof fetch !== "function") {
  console.error("Node.js 18 or newer is required.");
  process.exit(1);
}

function sendJson(response, status, payload) {
  if (response.headersSent || response.destroyed) {
    return;
  }
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function sendNdjson(response, payload) {
  if (response.destroyed || response.writableEnded) {
    return;
  }
  try {
    response.write(`${JSON.stringify(payload)}\n`);
  } catch (error) {}
}

function startStream(response) {
  response.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-cache, no-store, no-transform",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
  });
  if (typeof response.flushHeaders === "function") {
    response.flushHeaders();
  }
}

function readBody(request, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const error = new Error("Request too large");
        error.status = 413;
        reject(error);
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function upstreamErrorMessage(status, text, headers) {
  const raw = String(text || "").trim();
  let detail = "";
  try {
    const data = JSON.parse(raw);
    if (typeof data.error === "string") {
      detail = data.error;
    } else if (data.error && typeof data.error === "object") {
      detail = data.error.message || JSON.stringify(data.error);
    } else if (typeof data.message === "string") {
      detail = data.message;
    } else if (typeof data.detail === "string") {
      detail = data.detail;
    }
  } catch (error) {}

  if (status === 429) {
    let hint = " Wait a few minutes and try again.";
    const retryAfter = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      const minutes = Math.max(1, Math.ceil(seconds / 60));
      hint = ` Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    }
    return `Obscurify guest limit reached (30 messages per hour).${hint}`;
  }
  if (status === 401 || status === 403) {
    return `Obscurify refused this request.${detail ? ` ${detail.slice(0, 160)}` : ""}`;
  }
  if (detail) {
    return `Obscurify error: ${detail.slice(0, 240)}`;
  }
  return `Obscurify request failed (HTTP ${status}).`;
}

function falconErrorMessage(status, text) {
  let detail = "";
  try {
    const data = JSON.parse(String(text || "").trim());
    const raw = data.error !== undefined ? data.error : data.detail !== undefined ? data.detail : data.message;
    if (typeof raw === "string") {
      detail = raw;
    } else if (Array.isArray(raw)) {
      detail = raw
        .map((item) => (item && item.msg ? item.msg : ""))
        .filter(Boolean)
        .join(", ");
    } else if (raw && typeof raw === "object") {
      detail = raw.message || JSON.stringify(raw);
    }
  } catch (error) {}

  if (status === 429) {
    return "Falcon Chat free limit reached. Wait a few minutes and try again.";
  }
  if (status === 401 || status === 403) {
    return "Falcon Chat refused this request.";
  }
  if (detail) {
    return `Falcon Chat error: ${String(detail).slice(0, 240)}`;
  }
  return `Falcon Chat request failed (HTTP ${status}).`;
}

function normalizeMessages(raw) {
  const list = Array.isArray(raw) ? raw : [];
  let messages = [];
  for (const item of list) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const role = item.role === "assistant" || item.role === "system" ? item.role : "user";
    let content = typeof item.content === "string" ? item.content.replace(/\u0000/g, "").trim() : "";
    if (!content) {
      continue;
    }
    if (content.length > 24000) {
      content = content.slice(-24000);
    }
    messages.push({ role, content });
  }
  while (messages.length > 0 && messages[0].role !== "user") {
    messages.shift();
  }
  messages = messages.slice(-40);
  let total = messages.reduce((sum, message) => sum + message.content.length, 0);
  while (total > 48000 && messages.length > 1) {
    total -= messages[0].content.length;
    messages.shift();
    while (messages.length > 0 && messages[0].role !== "user") {
      total -= messages[0].content.length;
      messages.shift();
    }
  }
  if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
    return null;
  }
  return messages;
}

async function serveStatic(request, response, fileInfo) {
  try {
    const file = await readFile(path.join(ROOT, fileInfo[0]));
    response.writeHead(200, {
      "Content-Type": fileInfo[1],
      "Cache-Control": "no-cache",
      "Content-Length": file.length,
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : file);
  } catch (error) {
    sendJson(response, 404, { error: "Not found." });
  }
}

async function relayStream(upstream, onEvent) {
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleLine = (line) => {
    if (!line.startsWith("data:")) {
      return;
    }
    const payload = line.slice(5).trim();
    if (!payload) {
      return;
    }
    if (payload === "[DONE]") {
      onEvent({ type: "done" });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch (error) {
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      return;
    }
    if (parsed.error) {
      const message =
        typeof parsed.error === "string"
          ? parsed.error
          : (parsed.error && parsed.error.message) || "The model returned an error.";
      onEvent({ type: "error", message });
      return;
    }
    if (typeof parsed.model === "string" && parsed.model) {
      onEvent({ type: "model", name: parsed.model });
    }
    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
    const delta = choice && choice.delta;
    if (delta && typeof delta.content === "string" && delta.content) {
      onEvent({ type: "delta", text: delta.content });
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline).replace(/\r$/, ""));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    handleLine(buffer.trim());
  }
}

function falconHeaders() {
  return {
    "Content-Type": "application/json",
    Origin: FALCON_BASE,
    Referer: FALCON_PAGE,
    "User-Agent": USER_AGENT,
  };
}

async function createFalconToken() {
  const signUp = await fetch(FALCON_SIGNUP_URL, {
    method: "POST",
    headers: falconHeaders(),
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const anonymous = await signUp.json().catch(() => null);
  if (!signUp.ok || !anonymous || !anonymous.idToken) {
    throw new Error("Falcon guest sign-up failed.");
  }
  const signIn = await fetch(FALCON_SIGNIN_URL, {
    method: "POST",
    headers: falconHeaders(),
    body: JSON.stringify({ id_token: anonymous.idToken }),
  });
  const account = await signIn.json().catch(() => null);
  if (!signIn.ok || !account || !account.token) {
    throw new Error("Falcon guest sign-in failed.");
  }
  falcon.token = account.token;
  falcon.tokenTime = Date.now();
  return falcon.token;
}

async function getFalconToken(fresh = false) {
  if (!fresh && falcon.token && Date.now() - falcon.tokenTime < FALCON_TOKEN_AGE) {
    return falcon.token;
  }
  if (!falcon.pending) {
    falcon.pending = createFalconToken().finally(() => {
      falcon.pending = null;
    });
  }
  return falcon.pending;
}

async function requestFalcon(upstreamModel, messages, token, signal) {
  return fetch(FALCON_CHAT_URL, {
    method: "POST",
    headers: {
      ...falconHeaders(),
      Accept: "text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ model: upstreamModel, messages, stream: true }),
    signal,
  });
}

async function handleObscurifyChat(response, model, messages) {
  const controller = new AbortController();
  let clientClosed = false;
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch (error) {}
  }, 180000);
  if (timer.unref) {
    timer.unref();
  }
  response.on("close", () => {
    if (!response.writableEnded) {
      clientClosed = true;
      try {
        controller.abort();
      } catch (error) {}
    }
  });

  let upstream;
  try {
    upstream = await fetch(OBSCURIFY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Origin: "https://obscurify.ai",
        Referer: OBSCURIFY_REFERER,
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify({ messages, model: model.upstream, stream: true }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (clientClosed) {
      return;
    }
    console.error("[al-trashal] request failed:", error && error.message);
    sendJson(response, 502, { error: "Could not reach Obscurify.ai. Try again." });
    return;
  }

  if (!upstream.ok) {
    let text = "";
    try {
      text = await upstream.text();
    } catch (error) {}
    clearTimeout(timer);
    if (clientClosed) {
      return;
    }
    const message = upstreamErrorMessage(upstream.status, text, upstream.headers);
    console.log(`[al-trashal] chat failed provider=obscurify status=${upstream.status} message=${message.slice(0, 120)}`);
    sendJson(response, upstream.status === 429 ? 429 : 502, { error: message });
    return;
  }

  startStream(response);
  let contentChars = 0;
  let upstreamModel = "";
  let streamError = null;
  let sawDone = false;

  try {
    await relayStream(upstream, (event) => {
      if (event.type === "delta") {
        contentChars += event.text.length;
        sendNdjson(response, { type: "delta", text: event.text });
      } else if (event.type === "error") {
        streamError = event.message;
      } else if (event.type === "model") {
        upstreamModel = event.name;
      } else if (event.type === "done") {
        sawDone = true;
      }
    });
  } catch (error) {
    if (!clientClosed) {
      console.error("[al-trashal] stream error:", error && error.message);
      if (!streamError) {
        streamError = "The connection to Obscurify stopped.";
      }
    }
  }
  clearTimeout(timer);

  if (clientClosed) {
    return;
  }
  if (streamError) {
    sendNdjson(response, { type: "error", message: String(streamError).slice(0, 240) });
  }
  const doneName = upstreamModel && upstreamModel !== model.upstream ? upstreamModel : model.name;
  sendNdjson(response, { type: "done", model: doneName });
  if (!response.writableEnded) {
    response.end();
  }
  console.log(`[al-trashal] chat ok provider=obscurify model=${model.id} chars=${contentChars} done=${sawDone}`);
}

async function handleFalconChat(response, model, messages) {
  const controller = new AbortController();
  let clientClosed = false;
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch (error) {}
  }, 180000);
  if (timer.unref) {
    timer.unref();
  }
  response.on("close", () => {
    if (!response.writableEnded) {
      clientClosed = true;
      try {
        controller.abort();
      } catch (error) {}
    }
  });

  let upstream;
  try {
    let token = await getFalconToken();
    upstream = await requestFalcon(model.upstream, messages, token, controller.signal);
    if (upstream.status === 401 || upstream.status === 403) {
      token = await getFalconToken(true);
      upstream = await requestFalcon(model.upstream, messages, token, controller.signal);
    }
  } catch (error) {
    clearTimeout(timer);
    if (clientClosed) {
      return;
    }
    console.error("[al-trashal] falcon request failed:", error && error.message);
    sendJson(response, 502, { error: "Could not reach Falcon Chat. Try again." });
    return;
  }

  if (!upstream.ok) {
    let text = "";
    try {
      text = await upstream.text();
    } catch (error) {}
    clearTimeout(timer);
    if (clientClosed) {
      return;
    }
    const message = falconErrorMessage(upstream.status, text);
    console.log(`[al-trashal] chat failed provider=falcon status=${upstream.status} message=${message.slice(0, 120)}`);
    sendJson(response, upstream.status === 429 ? 429 : 502, { error: message });
    return;
  }

  startStream(response);
  let contentChars = 0;
  let streamError = null;
  let sawDone = false;

  try {
    await relayStream(upstream, (event) => {
      if (event.type === "delta") {
        contentChars += event.text.length;
        sendNdjson(response, { type: "delta", text: event.text });
      } else if (event.type === "error") {
        streamError = event.message;
      } else if (event.type === "done") {
        sawDone = true;
      }
    });
  } catch (error) {
    if (!clientClosed) {
      console.error("[al-trashal] falcon stream error:", error && error.message);
      if (!streamError) {
        streamError = "The connection to Falcon Chat stopped.";
      }
    }
  }
  clearTimeout(timer);

  if (clientClosed) {
    return;
  }
  if (streamError) {
    sendNdjson(response, { type: "error", message: String(streamError).slice(0, 240) });
  }
  sendNdjson(response, { type: "done", model: model.name });
  if (!response.writableEnded) {
    response.end();
  }
  console.log(`[al-trashal] chat ok provider=falcon model=${model.id} chars=${contentChars} done=${sawDone}`);
}

async function handleChat(request, response) {
  let body;
  try {
    body = JSON.parse(await readBody(request));
  } catch (error) {
    sendJson(response, error.status || 400, { error: "Bad request." });
    return;
  }
  if (!body || typeof body !== "object") {
    sendJson(response, 400, { error: "Bad request." });
    return;
  }

  const messages = normalizeMessages(body.messages);
  if (!messages) {
    sendJson(response, 400, { error: "Send a message first." });
    return;
  }

  const requested = typeof body.model === "string" && body.model.trim() ? body.model.trim() : DEFAULT_MODEL;
  const model = MODELS.find((item) => item.id === requested);
  if (!model) {
    sendJson(response, 400, { error: "Unknown model." });
    return;
  }

  if (model.provider === "falcon") {
    await handleFalconChat(response, model, messages);
    return;
  }
  await handleObscurifyChat(response, model, messages);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://localhost");
    const pathname = url.pathname;

    if ((request.method === "GET" || request.method === "HEAD") && STATIC_FILES[pathname]) {
      await serveStatic(request, response, STATIC_FILES[pathname]);
      return;
    }
    if (request.method === "GET" && pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method === "GET" && pathname === "/api/models") {
      sendJson(response, 200, {
        models: MODELS.map((model) => ({
          id: model.id,
          name: model.name,
          provider: model.provider,
          description: model.description,
        })),
        default: DEFAULT_MODEL,
      });
      return;
    }
    if (request.method === "POST" && pathname === "/api/chat") {
      await handleChat(request, response);
      return;
    }
    sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    console.error("[al-trashal] server error:", error && error.message);
    if (!response.headersSent) {
      sendJson(response, 500, { error: "Server error." });
      return;
    }
    if (!response.writableEnded) {
      response.end();
    }
  }
});

server.requestTimeout = 0;
server.headersTimeout = 30000;
server.listen(PORT, HOST, () => {
  console.log(`[al-trashal] listening on http://${HOST}:${PORT}`);
});
