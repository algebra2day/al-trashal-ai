const STORAGE_KEY = "al_trashal_thread_v1";
const STORAGE_MODEL = "al_trashal_model_v1";
const OLD_KEYS = ["al_trashal_chats_v1", "al_trashal_active_v1"];

const elements = {
  thread: document.querySelector("#thread"),
  input: document.querySelector("#input"),
  composer: document.querySelector("#composer"),
  sendButton: document.querySelector("#sendButton"),
  stopButton: document.querySelector("#stopButton"),
  modelSelect: document.querySelector("#modelSelect"),
};

const state = {
  messages: [],
  model: "",
  streaming: false,
  controller: null,
  replyTurn: null,
  replyElement: null,
  replyMessage: null,
  frame: 0,
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function formatInline(text) {
  return text
    .split(/(`[^`\n]+`)/g)
    .map((part) => {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
        return `<code>${part.slice(1, -1)}</code>`;
      }
      return part
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/\n/g, "<br>");
    })
    .join("");
}

function renderMarkdown(source) {
  const parts = String(source || "").split(/```/);
  let output = "";
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      let body = part;
      let language = "";
      const firstBreak = body.indexOf("\n");
      if (firstBreak >= 0) {
        const firstLine = body.slice(0, firstBreak).trim();
        if (/^[a-zA-Z0-9_+-]{1,20}$/.test(firstLine)) {
          language = firstLine;
          body = body.slice(firstBreak + 1);
        }
      }
      const languageAttr = language ? ` data-language="${escapeHtml(language)}"` : "";
      output += `<pre><code${languageAttr}>${escapeHtml(body.replace(/\n$/, ""))}</code></pre>`;
      return;
    }
    part
      .split(/\n{2,}/)
      .map((paragraph) => paragraph.trim())
      .filter(Boolean)
      .forEach((paragraph) => {
        output += `<p>${formatInline(escapeHtml(paragraph))}</p>`;
      });
  });
  return output;
}

function saveThread() {
  const messages = state.messages
    .filter((message) => !message.pending && !message.error && message.content)
    .map((message) => ({ role: message.role, content: message.content }))
    .slice(-80);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
  } catch (error) {}
}

function loadThread() {
  try {
    OLD_KEYS.forEach((key) => localStorage.removeItem(key));
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (Array.isArray(stored)) {
      state.messages = stored
        .filter((message) => message && typeof message.content === "string" && message.content && (message.role === "user" || message.role === "assistant"))
        .map((message) => ({ role: message.role === "assistant" ? "assistant" : "user", content: message.content }));
    }
  } catch (error) {
    state.messages = [];
  }
}

function nearBottom() {
  const area = elements.thread;
  return area.scrollHeight - area.scrollTop - area.clientHeight < 140;
}

function scrollToBottom(force) {
  if (force || nearBottom()) {
    elements.thread.scrollTop = elements.thread.scrollHeight;
  }
}

function createTurn(message) {
  const turn = document.createElement("div");
  if (message.role === "user") {
    turn.className = "turn user";
    turn.textContent = message.content;
    return turn;
  }
  turn.className = "turn assistant";
  const reply = document.createElement("div");
  reply.className = "reply";
  if (message.error) {
    reply.classList.add("error");
    reply.textContent = message.error;
  } else {
    reply.innerHTML = renderMarkdown(message.content);
  }
  turn.appendChild(reply);
  return turn;
}

function renderThread() {
  elements.thread.innerHTML = "";
  state.messages.forEach((message) => {
    elements.thread.appendChild(createTurn(message));
  });
  scrollToBottom(true);
}

function resizeInput() {
  elements.input.style.height = "auto";
  elements.input.style.height = `${Math.min(elements.input.scrollHeight, 200)}px`;
}

function updateComposer() {
  const hasText = elements.input.value.trim().length > 0;
  elements.sendButton.disabled = state.streaming || !hasText;
  elements.sendButton.hidden = state.streaming;
  elements.stopButton.hidden = !state.streaming;
  elements.input.disabled = state.streaming;
  elements.modelSelect.disabled = state.streaming;
}

function pump() {
  state.frame = 0;
  const message = state.replyMessage;
  const element = state.replyElement;
  if (!state.streaming || !message || !element) {
    return;
  }

  const total = message.content.length;
  if (message.shown < total) {
    const left = total - message.shown;
    const step = left > 60 ? Math.min(12, Math.ceil(left / 40)) : 1;
    message.shown = Math.min(total, message.shown + step);
    element.textContent = message.content.slice(0, message.shown);
    scrollToBottom(false);
  }

  if (message.finished && message.shown >= message.content.length) {
    finalizeReply();
    return;
  }
  state.frame = requestAnimationFrame(pump);
}

function finalizeReply() {
  const message = state.replyMessage;
  const element = state.replyElement;
  const turn = state.replyTurn;
  if (turn) {
    turn.classList.remove("typing");
  }
  if (element && message) {
    if (message.error && !message.content) {
      element.classList.add("error");
      element.textContent = message.error;
    } else {
      element.innerHTML = renderMarkdown(message.content);
    }
  }
  finishStream();
  scrollToBottom(true);
}

function finishStream() {
  state.streaming = false;
  state.controller = null;
  state.replyTurn = null;
  state.replyElement = null;
  state.replyMessage = null;
  state.frame = 0;
  saveThread();
  updateComposer();
  elements.input.focus();
}

async function sendMessage() {
  if (state.streaming) {
    return;
  }
  const text = elements.input.value.trim();
  if (!text) {
    return;
  }

  const userMessage = { role: "user", content: text };
  const replyMessage = { role: "assistant", content: "", shown: 0, pending: true, finished: false };
  state.messages.push(userMessage, replyMessage);

  const history = state.messages
    .slice(0, -1)
    .filter((message) => !message.error && !message.pending && message.content)
    .map((message) => ({ role: message.role, content: message.content }))
    .slice(-40);

  elements.input.value = "";
  resizeInput();

  const userTurn = createTurn(userMessage);
  const replyTurn = document.createElement("div");
  replyTurn.className = "turn assistant typing";
  const replyElement = document.createElement("div");
  replyElement.className = "reply";
  replyTurn.appendChild(replyElement);
  elements.thread.append(userTurn, replyTurn);

  state.streaming = true;
  state.replyTurn = replyTurn;
  state.replyElement = replyElement;
  state.replyMessage = replyMessage;
  updateComposer();
  scrollToBottom(true);
  state.frame = requestAnimationFrame(pump);

  const controller = new AbortController();
  state.controller = controller;
  let streamError = null;

  const handleLine = (line) => {
    if (!line) {
      return;
    }
    let event;
    try {
      event = JSON.parse(line);
    } catch (error) {
      return;
    }
    if (event.type === "delta" && typeof event.text === "string") {
      replyMessage.content += event.text;
    } else if (event.type === "error") {
      streamError = typeof event.message === "string" ? event.message : "Obscurify returned an error.";
    } else if (event.type === "done") {
      replyMessage.finished = true;
    }
  };

  try {
    const response = await fetch("api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: state.model, messages: history }),
      signal: controller.signal,
    });

    if (!response.ok) {
      let message = `Request failed (${response.status}).`;
      try {
        const data = await response.json();
        if (data && typeof data.error === "string") {
          message = data.error;
        }
      } catch (error) {}
      throw new Error(message);
    }

    if (!response.body) {
      throw new Error("This browser cannot read the reply stream.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let done = false;

    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line) {
          handleLine(line);
        }
      }
      done = replyMessage.finished;
    }
    if (buffer.trim()) {
      handleLine(buffer.trim());
    }
  } catch (error) {
    if (error && error.name === "AbortError") {
      if (!replyMessage.content) {
        const index = state.messages.indexOf(replyMessage);
        if (index >= 0) {
          state.messages.splice(index, 1);
        }
        replyTurn.remove();
        cancelAnimationFrame(state.frame);
        finishStream();
        return;
      }
    } else {
      const message = error && error.message ? error.message : "Something went wrong.";
      if (!replyMessage.content) {
        replyMessage.error = message;
      } else {
        replyMessage.content += `\n\nError: ${message}`;
      }
    }
  }

  if (streamError) {
    if (!replyMessage.content) {
      replyMessage.error = streamError;
    } else {
      replyMessage.content += `\n\nError: ${streamError}`;
    }
  }
  if (!replyMessage.error && !replyMessage.content) {
    replyMessage.error = "No reply was received.";
  }
  replyMessage.pending = false;
  replyMessage.finished = true;
}

function loadModels() {
  fetch("api/models")
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      const models = data && Array.isArray(data.models) ? data.models : [];
      if (!models.length) {
        return;
      }
      elements.modelSelect.innerHTML = "";
      models.forEach((model) => {
        const option = document.createElement("option");
        option.value = model.id;
        option.textContent = model.name;
        elements.modelSelect.appendChild(option);
      });
      let saved = "";
      try {
        saved = localStorage.getItem(STORAGE_MODEL) || "";
      } catch (error) {}
      const preferred = models.some((model) => model.id === saved) ? saved : data.default || models[0].id;
      state.model = preferred;
      elements.modelSelect.value = preferred;
    })
    .catch(() => {});
}

function bindEvents() {
  elements.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });

  elements.input.addEventListener("input", () => {
    resizeInput();
    updateComposer();
  });

  elements.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });

  elements.stopButton.addEventListener("click", () => {
    if (state.controller) {
      state.controller.abort();
    }
  });

  elements.modelSelect.addEventListener("change", () => {
    state.model = elements.modelSelect.value;
    try {
      localStorage.setItem(STORAGE_MODEL, state.model);
    } catch (error) {}
  });
}

function init() {
  state.model = elements.modelSelect.value;
  loadThread();
  bindEvents();
  renderThread();
  resizeInput();
  updateComposer();
  loadModels();
  elements.input.focus();
}

init();
