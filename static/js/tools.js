(() => {
  const { $, escapeHtml, toast } = window.TinyTools || {};
  if (!$) return;
  const formatBytes = (bytes) => `${(bytes / 1024).toFixed(bytes < 1024 ? 2 : 1)} KB`;
  const setNotice = (target, message, type = "error") => {
    target.innerHTML = `<div class="notice ${type}">${escapeHtml(message)}</div>`;
  };
  const copyText = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      toast("Copied to clipboard.");
    } catch {
      const field = document.createElement("textarea");
      field.value = value;
      document.body.append(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      if (copied) toast("Copied to clipboard.");
      else toast("Clipboard access is unavailable in this browser.", "error");
    }
  };
  const toolCard = (tool) => `<a class="tool-card" href="${escapeHtml(tool.route)}" data-tool-name="${escapeHtml(tool.name)}">
    <div class="tool-card-top"><span class="tool-icon">${escapeHtml(tool.icon)}</span><span class="tool-category">${escapeHtml(tool.category)}</span></div>
    <h3>${escapeHtml(tool.name)}</h3><p>${escapeHtml(tool.description)}</p><span class="card-arrow">↗</span></a>`;

  const initDirectory = async () => {
    const directory = $("#toolDirectory");
    if (!directory) return;
    const filters = $("#categoryFilters");
    const count = $("#toolCount");
    const noTools = $("#noTools");
    let activeCategory = new URLSearchParams(window.location.search).get("category") || "";
    let allTools = [];
    try {
      const [toolsRes, categoriesRes] = await Promise.all([fetch("/api/tools"), fetch("/api/tools/categories")]);
      if (!toolsRes.ok || !categoriesRes.ok) throw new Error("Unable to load the tool directory.");
      allTools = (await toolsRes.json()).tools;
      const categories = (await categoriesRes.json()).categories;
      filters.innerHTML = `<button class="filter-chip" data-category="">All tools</button>${categories.map((item) => `<button class="filter-chip" data-category="${escapeHtml(item.category)}">${escapeHtml(item.category.replace(" Tools", ""))}</button>`).join("")}`;
      const applyFilter = () => {
        filters.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.category === activeCategory));
        const tools = activeCategory ? allTools.filter((tool) => tool.category === activeCategory) : allTools;
        directory.innerHTML = tools.map(toolCard).join("");
        count.textContent = `${tools.length} ${tools.length === 1 ? "tool" : "tools"}`;
        noTools.classList.toggle("hidden", tools.length > 0);
      };
      filters.addEventListener("click", (event) => {
        const button = event.target.closest(".filter-chip");
        if (!button) return;
        activeCategory = button.dataset.category;
        const url = new URL(window.location);
        if (activeCategory) url.searchParams.set("category", activeCategory);
        else url.searchParams.delete("category");
        history.replaceState({}, "", url);
        applyFilter();
      });
      applyFilter();
    } catch (error) {
      directory.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    }
  };
  initDirectory();

  const workspace = $("#toolWorkspace");
  if (!workspace) return;
  const slug = workspace.dataset.tool;
  const panel = $("#toolPanel");
  const toolIntro = $(".tool-intro");
  const toolName = toolIntro.dataset.toolName;
  const toolId = Number(toolIntro.dataset.toolId);
  fetch("/api/usage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool_name: toolName })
  }).catch(() => {});
  const userIdKey = "tinytools-browser-id";
  const newBrowserId = () => {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    return [...bytes].map((byte, index) => {
      if (index === 6) byte = (byte & 0x0f) | 0x40;
      if (index === 8) byte = (byte & 0x3f) | 0x80;
      return byte.toString(16).padStart(2, "0");
    }).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  };
  let browserUserId = "";
  try { browserUserId = localStorage.getItem(userIdKey) || ""; } catch (error) {
    console.warn("Browser storage is unavailable; favorites may not persist.", error);
  }
  if (!browserUserId || !/^[0-9a-f-]{36}$/i.test(browserUserId)) {
    browserUserId = newBrowserId();
    try { localStorage.setItem(userIdKey, browserUserId); } catch (error) {
      console.warn("Browser storage is unavailable; favorites may not persist.", error);
    }
  }

  const loadRelated = async () => {
    try {
      const [toolsResponse, favResponse] = await Promise.all([
        fetch("/api/tools"), fetch(`/api/favorites?browser_user_id=${encodeURIComponent(browserUserId)}`)
      ]);
      if (toolsResponse.ok) {
        const { tools } = await toolsResponse.json();
        const category = toolIntro.querySelector(".eyebrow").textContent.toLowerCase();
        const related = tools.filter((item) => item.category.toLowerCase() === category && item.id !== toolId).slice(0, 3);
        $("#relatedTools").innerHTML = related.map((item) => `<a class="related-link" href="${escapeHtml(item.route)}">${escapeHtml(item.name)}<span>→</span></a>`).join("") || '<div class="tool-help">You are exploring this category.</div>';
      }
      if (favResponse.ok) {
        const { favorites } = await favResponse.json();
        const saved = favorites.some((item) => item.id === toolId);
        $("#favoriteToggle").classList.toggle("saved", saved);
        $("#favoriteToggle").innerHTML = `${saved ? "★" : "☆"} <span>${saved ? "Saved" : "Save"}</span>`;
      }
    } catch (error) {
      console.warn("Could not load related tools or favorites.", error);
    }
  };
  loadRelated();
  $("#favoriteToggle").addEventListener("click", async () => {
    const saved = $("#favoriteToggle").classList.contains("saved");
    try {
      const response = await fetch("/api/favorites", {
        method: saved ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browser_user_id: browserUserId, tool_id: toolId })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Favorite could not be updated.");
      $("#favoriteToggle").classList.toggle("saved", !saved);
      $("#favoriteToggle").innerHTML = `${saved ? "☆" : "★"} <span>${saved ? "Save" : "Saved"}</span>`;
      toast(result.message);
    } catch (error) {
      toast(error.message, "error");
    }
  });

  const textTool = (title, help, buttonText, process) => {
    panel.innerHTML = `<h2 class="tool-title">${title}</h2><p class="tool-help">${help}</p>
      <label for="toolText">Your text</label><textarea id="toolText" placeholder="Type or paste your text here..."></textarea>
      <div class="tool-actions"><button class="button button-primary" id="processText">${buttonText}</button><button class="button button-muted" id="clearText">Clear</button><button class="button button-muted" id="copyResult">Copy result</button></div>
      <div class="stats-strip" id="textStats"></div><div class="result-box" id="textResult"></div>`;
    const input = $("#toolText");
    const result = $("#textResult");
    const stats = $("#textStats");
    let activeCase = 0;
    const update = () => {
      const value = input.value;
      if (slug === "word-counter" || slug === "character-counter") {
        const words = value.trim() ? value.trim().split(/\s+/u).length : 0;
        const charsNoSpaces = [...value.replace(/\s/g, "")].length;
        const sentences = value.trim() ? (value.match(/[.!?]+(?=\s|$)/g) || []).length || 1 : 0;
        stats.innerHTML = `<span class="mini-stat"><strong>${words}</strong> words</span><span class="mini-stat"><strong>${[...value].length}</strong> characters</span><span class="mini-stat"><strong>${charsNoSpaces}</strong> without spaces</span>${slug === "word-counter" ? `<span class="mini-stat"><strong>${sentences}</strong> sentences</span><span class="mini-stat"><strong>${Math.ceil(words / 200)}</strong> min read</span>` : ""}`;
      }
      if (slug === "case-converter") {
        result.textContent = activeCase === 0 ? value.toUpperCase() : activeCase === 1 ? value.toLowerCase() : value.toLowerCase().replace(/\b\p{L}/gu, (char) => char.toUpperCase());
      } else if (slug === "duplicate-line-remover") {
        result.textContent = [...new Set(value.split(/\r?\n/))].join("\n");
      } else if (slug === "text-cleaner") {
        result.textContent = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\r\n?/g, "\n");
      } else if (slug === "extra-spaces") {
        result.textContent = value.split(/\r?\n/).map((line) => line.trim().replace(/[ \t]+/g, " ")).join("\n").replace(/\n{3,}/g, "\n\n");
      } else if (slug === "word-counter" || slug === "character-counter") {
        result.textContent = `Words: ${value.trim() ? value.trim().split(/\s+/u).length : 0}\nCharacters: ${[...value].length}\nCharacters without spaces: ${[...value.replace(/\s/g, "")].length}`;
      }
    };
    $("#processText").addEventListener("click", () => {
      const value = input.value;
      update();
    });
    input.addEventListener("input", update);
    $("#clearText").addEventListener("click", () => { input.value = ""; result.textContent = ""; stats.innerHTML = ""; input.focus(); });
    $("#copyResult").addEventListener("click", () => copyText(result.textContent || input.value));
    if (slug === "case-converter") {
      const buttons = ["Uppercase", "lowercase", "Title Case"].map((label, index) => `<button class="button button-muted case-option" data-case="${index}">${label}</button>`).join("");
      $("#processText").insertAdjacentHTML("beforebegin", buttons);
      panel.querySelectorAll(".case-option").forEach((button) => button.addEventListener("click", () => {
        activeCase = Number(button.dataset.case);
        update();
      }));
      $("#processText").classList.add("hidden");
    }
    update();
  };

  const renderTool = () => {
    const labels = {
      "word-counter": ["Count your words", "Live counts for words, characters, sentences and estimated reading time.", "Update counts"],
      "character-counter": ["Character count", "See character totals, including a count that excludes whitespace.", "Update counts"],
      "case-converter": ["Change text case", "Convert text to uppercase, lowercase or title case.", "Convert text"],
      "duplicate-line-remover": ["Remove duplicate lines", "Keep the first occurrence of each line and preserve the original order.", "Remove duplicates"],
      "text-cleaner": ["Clean up text", "Remove control characters and normalize line endings.", "Clean text"],
      "extra-spaces": ["Tidy whitespace", "Trim each line and collapse repeated spaces and tabs.", "Remove extra spaces"]
    };
    if (labels[slug]) { textTool(...labels[slug]); return; }
    if (["image-resizer", "image-compressor", "image-info"].includes(slug)) { renderImageTool(); return; }
    if (slug === "json-formatter") { renderJsonTool(); return; }
    if (slug === "base64-encoder" || slug === "base64-decoder") { renderBase64Tool(); return; }
    if (slug === "url-encoder") { renderUrlCodec(); return; }
    if (slug === "uuid-generator") { renderUuidGenerator(); return; }
    if (slug === "password-generator") { renderPasswordGenerator(); return; }
    if (slug === "pomodoro-timer") { renderPomodoro(); return; }
    if (slug === "task-planner") { renderTaskPlanner(); return; }
    if (slug === "percentage-calculator") { renderPercentage(); return; }
    if (slug === "unit-converter") { renderUnitConverter(); return; }
    if (slug === "colour-palette") { renderPalette(); return; }
    if (slug === "css-gradient") { renderGradient(); return; }
  };

  function renderImageTool() {
    const isInfo = slug === "image-info";
    const isResize = slug === "image-resizer";
    panel.innerHTML = `<h2 class="tool-title">${isInfo ? "Inspect an image" : isResize ? "Resize an image" : "Compress an image"}</h2>
      <p class="tool-help">JPG, PNG and WebP · maximum 10 MB · processed securely for download.</p>
      <div class="upload-zone"><label for="imageFile">Choose an image</label><p>Your image is processed in memory and is never saved to disk.</p><input id="imageFile" type="file" accept="image/jpeg,image/png,image/webp"></div>
      <div class="image-controls ${isInfo ? "hidden" : ""}">${isResize ? `<div class="field-row"><label>Width (px)<input id="imageWidth" type="number" min="1" max="6000" placeholder="Width"></label><label>Height (px)<input id="imageHeight" type="number" min="1" max="6000" placeholder="Height"></label></div>` : `<label>Quality <span id="qualityValue">75</span>%<input id="imageQuality" type="range" min="20" max="95" value="75"></label>`}</div>
      <div class="tool-actions"><button class="button button-primary" id="imageAction" disabled>${isInfo ? "Get image details" : isResize ? "Resize image" : "Compress image"}</button></div>
      <div id="imagePreview"></div><div class="result-box" id="imageResult"></div><div id="imageDownload"></div>`;
    const fileInput = $("#imageFile");
    const action = $("#imageAction");
    const file = () => fileInput.files[0];
    let selectedPreviewUrl = null;
    let processedPreviewUrl = null;
    const clearProcessedPreview = () => {
      if (processedPreviewUrl) URL.revokeObjectURL(processedPreviewUrl);
      processedPreviewUrl = null;
      $("#imagePreview").querySelector(".processed-preview")?.remove();
      $("#imageDownload").replaceChildren();
    };
    const showSelectedImage = () => {
      if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
      clearProcessedPreview();
      $("#imageResult").textContent = "";
      if (!file()) {
        selectedPreviewUrl = null;
        $("#imagePreview").replaceChildren();
        return;
      }
      selectedPreviewUrl = URL.createObjectURL(file());
      $("#imagePreview").innerHTML = `<img class="image-preview" src="${selectedPreviewUrl}" alt="Selected image preview">`;
    };
    if (isResize) {
      fileInput.addEventListener("change", () => {
        action.disabled = !file();
        showSelectedImage();
        if (!file()) return;
        const image = new Image();
        const previewUrl = selectedPreviewUrl;
        image.onload = () => {
          if (previewUrl !== selectedPreviewUrl) return;
          $("#imageWidth").value = image.naturalWidth;
          $("#imageHeight").value = image.naturalHeight;
        };
        image.src = previewUrl;
      });
    } else {
      fileInput.addEventListener("change", () => {
        action.disabled = !file();
        showSelectedImage();
      });
    }
    $("#imageQuality")?.addEventListener("input", (event) => { $("#qualityValue").textContent = event.target.value; });
    action.addEventListener("click", async () => {
      const selected = file();
      if (!selected) return;
      action.disabled = true;
      const oldLabel = action.textContent;
      action.textContent = "Processing...";
      clearProcessedPreview();
      try {
        const formData = new FormData();
        formData.append("image", selected);
        let endpoint = "/api/images/info";
        if (isResize) {
          endpoint = "/api/images/resize";
          formData.append("width", $("#imageWidth").value);
          formData.append("height", $("#imageHeight").value);
        } else if (!isInfo) {
          endpoint = "/api/images/compress";
          formData.append("quality", $("#imageQuality").value);
        }
        const response = await fetch(endpoint, { method: "POST", body: formData });
        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || "Image processing failed.");
        }
        $("#imageDownload").innerHTML = "";
        if (isInfo) {
          const info = await response.json();
          $("#imageResult").textContent = `${info.format} · ${info.width} × ${info.height} px · ${formatBytes(info.original_size)}`;
        } else {
          const blob = await response.blob();
          processedPreviewUrl = URL.createObjectURL(blob);
          const before = Number(response.headers.get("X-Original-Size"));
          const after = Number(response.headers.get("X-Processed-Size"));
          const change = before ? Math.round((1 - after / before) * 100) : 0;
          const sizeChange = change >= 0 ? `${change}% smaller` : `${Math.abs(change)}% larger`;
          $("#imageResult").textContent = `Original: ${formatBytes(before)} · Processed: ${formatBytes(after)} · ${sizeChange}`;
          const download = document.createElement("a");
          download.className = "button button-primary";
          download.href = processedPreviewUrl;
          download.download = `tinytools-${Date.now()}.${blob.type.split("/")[1]}`;
          download.textContent = "Download processed image ↓";
          $("#imageDownload").append(download);
          const preview = document.createElement("img");
          preview.className = "image-preview processed-preview";
          preview.src = processedPreviewUrl;
          preview.alt = "Processed image preview";
          $("#imagePreview").append(preview);
        }
      } catch (error) {
        setNotice($("#imageResult"), error.message);
      } finally {
        action.disabled = false;
        action.textContent = oldLabel;
      }
    });
  }

  function renderJsonTool() {
    panel.innerHTML = `<h2 class="tool-title">JSON formatter & validator</h2><p class="tool-help">Format JSON for readability or validate that it parses correctly.</p><label for="jsonInput">JSON input</label><textarea id="jsonInput" placeholder='{"hello":"world"}'></textarea><div class="tool-actions"><button class="button button-primary" id="formatJson">Format JSON</button><button class="button button-muted" id="validateJson">Validate</button><button class="button button-muted" id="clearJson">Clear</button><button class="button button-muted" id="copyJson">Copy result</button></div><div class="result-box" id="jsonResult"></div>`;
    const input = $("#jsonInput");
    const output = $("#jsonResult");
    const parse = () => JSON.parse(input.value);
    $("#formatJson").addEventListener("click", () => {
      try { const formatted = JSON.stringify(parse(), null, 2); input.value = formatted; output.textContent = "Valid JSON — formatted with 2-space indentation."; output.className = "result-box notice success"; }
      catch (error) { setNotice(output, `${error.message} Check the JSON syntax and try again.`); }
    });
    $("#validateJson").addEventListener("click", () => {
      try { parse(); setNotice(output, "Valid JSON.", "success"); }
      catch (error) { setNotice(output, `${error.message} Check the JSON syntax and try again.`); }
    });
    $("#clearJson").addEventListener("click", () => { input.value = ""; output.textContent = ""; });
    $("#copyJson").addEventListener("click", () => copyText(input.value));
  }

  function renderBase64Tool() {
    const encode = slug === "base64-encoder";
    panel.innerHTML = `<h2 class="tool-title">Base64 ${encode ? "encoder" : "decoder"}</h2><p class="tool-help">${encode ? "Convert UTF-8 text into a Base64 string." : "Decode a Base64 string into readable UTF-8 text."}</p><label for="base64Input">${encode ? "Text to encode" : "Base64 input"}</label><textarea id="base64Input" placeholder="${encode ? "Type or paste text..." : "Paste Base64 here..."}"></textarea><div class="tool-actions"><button class="button button-primary" id="runBase64">${encode ? "Encode" : "Decode"}</button><button class="button button-muted" id="clearBase64">Clear</button><button class="button button-muted" id="copyBase64">Copy result</button></div><div class="result-box" id="base64Result"></div>`;
    const input = $("#base64Input");
    const output = $("#base64Result");
    $("#runBase64").addEventListener("click", () => {
      try {
        if (encode) {
          const bytes = new TextEncoder().encode(input.value);
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
          }
          output.textContent = btoa(binary);
        }
        else {
          const normalized = input.value.replace(/\s/g, "");
          if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) throw new Error("Input is not valid Base64.");
          const unpadded = normalized.replace(/=+$/, "");
          const padded = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, "=");
          const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
          output.textContent = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        }
        output.className = "result-box notice success";
      } catch (error) { setNotice(output, encode ? error.message : `${error.message} Check that the input contains valid UTF-8 text.`); }
    });
    $("#clearBase64").addEventListener("click", () => { input.value = ""; output.textContent = ""; });
    $("#copyBase64").addEventListener("click", () => copyText(output.textContent));
  }

  function renderUrlCodec() {
    panel.innerHTML = `<h2 class="tool-title">URL encoder & decoder</h2><p class="tool-help">Encode or decode a URL component in your browser. This is useful for query parameter values and URL-safe text.</p><label for="urlInput">Text or encoded component</label><textarea id="urlInput" placeholder="Type or paste text..."></textarea><div class="tool-actions"><button class="button button-primary" id="encodeUrl">Encode</button><button class="button button-muted" id="decodeUrl">Decode</button><button class="button button-muted" id="clearUrl">Clear</button><button class="button button-muted" id="copyUrl">Copy result</button></div><div class="result-box" id="urlResult"></div>`;
    const input = $("#urlInput");
    const output = $("#urlResult");
    const run = (operation) => {
      try {
        output.textContent = operation === "encode" ? encodeURIComponent(input.value) : decodeURIComponent(input.value);
        output.className = "result-box notice success";
      } catch {
        setNotice(output, "That input contains malformed percent-encoding. Check the % followed by two hexadecimal digits.");
      }
    };
    $("#encodeUrl").addEventListener("click", () => run("encode"));
    $("#decodeUrl").addEventListener("click", () => run("decode"));
    $("#clearUrl").addEventListener("click", () => { input.value = ""; output.textContent = ""; input.focus(); });
    $("#copyUrl").addEventListener("click", () => copyText(output.textContent));
  }

  function renderUuidGenerator() {
    panel.innerHTML = `<h2 class="tool-title">UUID v4 generator</h2><p class="tool-help">Generate random identifiers locally with the browser's cryptographically secure random-number generator.</p><label for="uuidCount">How many UUIDs? (1–100)<input id="uuidCount" type="number" min="1" max="100" value="5"></label><div class="tool-actions"><button class="button button-primary" id="generateUuids">Generate UUIDs</button><button class="button button-muted" id="copyUuids">Copy all</button><button class="button button-muted" id="clearUuids">Clear</button></div><label for="uuidResult">Generated UUIDs</label><textarea id="uuidResult" readonly aria-live="polite"></textarea><div class="result-box" id="uuidMessage"></div>`;
    const output = $("#uuidResult");
    const secureUuid = () => {
      if (typeof window.crypto?.randomUUID === "function") return window.crypto.randomUUID();
      if (typeof window.crypto?.getRandomValues !== "function") throw new Error("Secure random generation is unavailable in this browser.");
      const bytes = window.crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    };
    $("#generateUuids").addEventListener("click", () => {
      const count = Number($("#uuidCount").value);
      if (!Number.isInteger(count) || count < 1 || count > 100) return setNotice($("#uuidMessage"), "Choose a whole number between 1 and 100.");
      try {
        output.value = Array.from({ length: count }, secureUuid).join("\n");
        setNotice($("#uuidMessage"), `${count} UUID${count === 1 ? "" : "s"} generated on this device.`, "success");
      } catch (error) {
        setNotice($("#uuidMessage"), error.message);
      }
    });
    $("#copyUuids").addEventListener("click", () => copyText(output.value));
    $("#clearUuids").addEventListener("click", () => { output.value = ""; $("#uuidMessage").textContent = ""; });
    $("#generateUuids").click();
  }

  function renderPasswordGenerator() {
    panel.innerHTML = `<h2 class="tool-title">Secure password generator</h2><p class="tool-help">Passwords are generated only in this browser using Web Crypto and are never sent to the server.</p><label for="passwordLength">Password length <span id="passwordLengthValue">20</span><input id="passwordLength" type="range" min="8" max="128" value="20"></label><div class="field-row"><label><input id="passwordLower" type="checkbox" checked> Lowercase letters</label><label><input id="passwordUpper" type="checkbox" checked> Uppercase letters</label></div><div class="field-row"><label><input id="passwordNumbers" type="checkbox" checked> Numbers</label><label><input id="passwordSymbols" type="checkbox" checked> Symbols</label></div><div class="tool-actions"><button class="button button-primary" id="generatePassword">Generate password</button><button class="button button-muted" id="copyPassword">Copy password</button></div><label for="passwordResult">Your password</label><input id="passwordResult" type="text" readonly autocomplete="off" spellcheck="false"><div class="result-box" id="passwordMessage"></div>`;
    const categories = [
      { selector: "#passwordLower", characters: "abcdefghijklmnopqrstuvwxyz" },
      { selector: "#passwordUpper", characters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
      { selector: "#passwordNumbers", characters: "0123456789" },
      { selector: "#passwordSymbols", characters: "!@#$%^&*()-_=+[]{};:,.?/|~" }
    ];
    const randomIndex = (maximum) => {
      if (typeof window.crypto?.getRandomValues !== "function") throw new Error("Secure random generation is unavailable in this browser.");
      const limit = Math.floor(256 / maximum) * maximum;
      const byte = new Uint8Array(1);
      do { window.crypto.getRandomValues(byte); } while (byte[0] >= limit);
      return byte[0] % maximum;
    };
    const generate = () => {
      const output = $("#passwordResult");
      const length = Number($("#passwordLength").value);
      const selected = categories.filter((item) => $(item.selector).checked);
      if (!selected.length) {
        output.value = "";
        return setNotice($("#passwordMessage"), "Select at least one character type.");
      }
      try {
        const allCharacters = selected.map((item) => item.characters).join("");
        const password = selected.map((item) => item.characters[randomIndex(item.characters.length)]);
        while (password.length < length) password.push(allCharacters[randomIndex(allCharacters.length)]);
        for (let index = password.length - 1; index > 0; index -= 1) {
          const swapIndex = randomIndex(index + 1);
          [password[index], password[swapIndex]] = [password[swapIndex], password[index]];
        }
        output.value = password.join("");
        const entropy = Math.floor(length * Math.log2(allCharacters.length));
        setNotice($("#passwordMessage"), `${length} characters · approximately ${entropy} bits of entropy. Generated locally; it is not saved.`, "success");
      } catch (error) {
        output.value = "";
        setNotice($("#passwordMessage"), error.message);
      }
    };
    $("#passwordLength").addEventListener("input", (event) => {
      $("#passwordLengthValue").textContent = event.target.value;
    });
    $("#generatePassword").addEventListener("click", generate);
    $("#copyPassword").addEventListener("click", () => copyText($("#passwordResult").value));
    generate();
  }

  function renderPomodoro() {
    panel.innerHTML = `<h2 class="tool-title">Focus timer</h2><p class="tool-help">Set your own work and break durations. The timer stays in this tab.</p><div class="field-row"><label>Work (minutes)<input id="workDuration" type="number" min="1" max="180" value="25"></label><label>Break (minutes)<input id="breakDuration" type="number" min="1" max="60" value="5"></label></div><div class="timer-state" id="timerState">READY TO FOCUS</div><div class="timer-display" id="timerDisplay">25:00</div><div class="tool-actions" style="justify-content:center"><button class="button button-primary" id="timerStart">Start focus</button><button class="button button-muted" id="timerReset">Reset</button></div><div class="result-box" id="timerMessage"></div>`;
    let mode = "work", secondsLeft = 1500, interval = null;
    const display = $("#timerDisplay");
    const state = $("#timerState");
    const start = $("#timerStart");
    const update = () => { display.textContent = `${String(Math.floor(secondsLeft / 60)).padStart(2, "0")}:${String(secondsLeft % 60).padStart(2, "0")}`; };
    const duration = (field) => {
      const value = Number($(field).value);
      if (!Number.isInteger(value) || value < 1 || value > (field === "#workDuration" ? 180 : 60)) throw new Error("Choose a valid duration.");
      return value * 60;
    };
    const reset = () => { clearInterval(interval); interval = null; mode = "work"; secondsLeft = duration("#workDuration"); state.textContent = "READY TO FOCUS"; start.textContent = "Start focus"; update(); };
    start.addEventListener("click", () => {
      if (interval) { clearInterval(interval); interval = null; start.textContent = "Resume"; return; }
      try {
        duration("#breakDuration");
        if (state.textContent === "READY TO FOCUS") secondsLeft = duration("#workDuration");
      }
      catch (error) { setNotice($("#timerMessage"), error.message); return; }
      start.textContent = "Pause";
      state.textContent = mode === "work" ? "FOCUS SESSION" : "BREAK TIME";
      interval = setInterval(() => {
        secondsLeft -= 1;
        update();
        if (secondsLeft <= 0) {
          clearInterval(interval); interval = null;
          mode = mode === "work" ? "break" : "work";
          try { secondsLeft = duration(mode === "work" ? "#workDuration" : "#breakDuration"); }
          catch (error) {
            mode = "work";
            state.textContent = "READY TO FOCUS";
            secondsLeft = 0;
            setNotice($("#timerMessage"), error.message);
            start.textContent = "Start focus";
            update();
            return;
          }
          state.textContent = mode === "work" ? "FOCUS SESSION COMPLETE" : "BREAK COMPLETE";
          start.textContent = mode === "work" ? "Start next focus" : "Start break";
          $("#timerMessage").textContent = mode === "break" ? "Nice work. Take a short break." : "Break complete. Ready for another round?";
          update();
        }
      }, 1000);
    });
    $("#timerReset").addEventListener("click", () => { try { reset(); $("#timerMessage").textContent = ""; } catch (error) { setNotice($("#timerMessage"), error.message); } });
    $("#workDuration").addEventListener("change", () => { if (!interval && mode === "work") try { secondsLeft = duration("#workDuration"); update(); } catch { /* Leave the last valid display until reset. */ } });
    update();
  }

  function renderTaskPlanner() {
    panel.innerHTML = `<h2 class="tool-title">Your task list</h2><p class="tool-help">Tasks are saved locally in this browser and never sent to the server.</p><form id="taskForm"><label for="taskInput">Add a task</label><div class="field-row"><input id="taskInput" type="text" maxlength="160" placeholder="What needs doing?" required><button class="button button-primary" type="submit">Add task</button></div></form><div class="task-list" id="taskList"></div><div class="tool-actions"><button class="button button-muted" id="clearCompleted">Clear completed</button></div>`;
    const storageKey = "tinytools-tasks";
    let tasks = [];
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) || "[]");
      if (Array.isArray(stored)) {
        tasks = stored
          .filter((task) => task && typeof task.id === "string" && typeof task.text === "string" && typeof task.done === "boolean")
          .map((task) => ({ id: task.id, text: task.text.slice(0, 160), done: task.done }));
      }
    } catch (error) {
      console.warn("Could not read locally saved tasks.", error);
    }
    const save = () => {
      try { localStorage.setItem(storageKey, JSON.stringify(tasks)); }
      catch (error) { toast("Browser storage is unavailable. Tasks will not persist after closing this page.", "error"); }
      render();
    };
    const render = () => {
      $("#taskList").innerHTML = tasks.length ? tasks.map((task) => `<div class="task-row ${task.done ? "completed" : ""}" data-id="${escapeHtml(task.id)}"><input type="checkbox" ${task.done ? "checked" : ""} aria-label="Mark task complete"><span>${escapeHtml(task.text)}</span><button type="button" class="edit-task" aria-label="Edit task">Edit</button><button type="button" class="delete-task" aria-label="Delete task">×</button></div>`).join("") : '<div class="empty-state">Your task list is clear. Add your first task above.</div>';
    };
    $("#taskForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("#taskInput");
      const text = input.value.trim();
      if (!text) return;
      tasks.unshift({ id: newBrowserId(), text, done: false });
      input.value = "";
      save();
    });
    $("#taskList").addEventListener("change", (event) => {
      if (event.target.type !== "checkbox") return;
      const task = tasks.find((item) => item.id === event.target.closest(".task-row").dataset.id);
      if (task) { task.done = event.target.checked; save(); }
    });
    $("#taskList").addEventListener("click", (event) => {
      const row = event.target.closest(".task-row");
      if (!row) return;
      const task = tasks.find((item) => item.id === row.dataset.id);
      if (event.target.closest(".delete-task")) tasks = tasks.filter((item) => item.id !== row.dataset.id);
      if (event.target.closest(".edit-task") && task) {
        const revised = prompt("Edit task", task.text);
        if (revised === null) return;
        if (!revised.trim()) { toast("A task cannot be empty.", "error"); return; }
        task.text = revised.trim().slice(0, 160);
      }
      save();
    });
    $("#clearCompleted").addEventListener("click", () => { tasks = tasks.filter((item) => !item.done); save(); });
    render();
  }

  function renderPercentage() {
    panel.innerHTML = `<h2 class="tool-title">Percentage calculator</h2><p class="tool-help">Calculate a percentage of a value, or compare the change between two values.</p><form id="percentOfForm"><div class="field-row"><label>Percentage (%)<input id="percentValue" type="number" step="any" placeholder="15"></label><label>Value<input id="percentBase" type="number" step="any" placeholder="200"></label></div><div class="tool-actions"><button class="button button-primary" type="submit">Calculate percentage</button></div></form><div class="result-box" id="percentResult"></div><form id="percentChangeForm"><div class="field-row"><label>Starting value<input id="startValue" type="number" step="any" placeholder="80"></label><label>New value<input id="newValue" type="number" step="any" placeholder="100"></label></div><div class="tool-actions"><button class="button button-muted" type="submit">Calculate change</button></div></form><div class="result-box" id="changeResult"></div>`;
    $("#percentOfForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const percent = Number($("#percentValue").value), base = Number($("#percentBase").value);
      if (!$("#percentValue").value || !$("#percentBase").value || !Number.isFinite(percent) || !Number.isFinite(base)) return setNotice($("#percentResult"), "Enter valid numbers in both fields.");
      const result = (percent / 100) * base;
      if (!Number.isFinite(result)) return setNotice($("#percentResult"), "The result is too large to calculate.");
      $("#percentResult").textContent = `${percent}% of ${base} = ${result.toLocaleString(undefined, { maximumFractionDigits: 8 })}`;
      $("#percentResult").className = "result-box notice success";
    });
    $("#percentChangeForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const oldValue = Number($("#startValue").value), newValue = Number($("#newValue").value);
      if (!$("#startValue").value || !$("#newValue").value || !Number.isFinite(oldValue) || !Number.isFinite(newValue) || oldValue === 0) return setNotice($("#changeResult"), "Enter valid numbers; the starting value cannot be zero.");
      const change = ((newValue - oldValue) / Math.abs(oldValue)) * 100;
      if (!Number.isFinite(change)) return setNotice($("#changeResult"), "The percentage change is too large to calculate.");
      $("#changeResult").textContent = `${Math.abs(change).toLocaleString(undefined, { maximumFractionDigits: 6 })}% ${change >= 0 ? "increase" : "decrease"}`;
      $("#changeResult").className = "result-box notice success";
    });
  }

  function renderUnitConverter() {
    const unitSets = {
      length: { meter: 1, kilometer: 1000, centimeter: 0.01, millimeter: 0.001, mile: 1609.344, yard: 0.9144, foot: 0.3048, inch: 0.0254 },
      weight: { kilogram: 1, gram: 0.001, milligram: 0.000001, pound: 0.45359237, ounce: 0.028349523125 },
      temperature: { Celsius: "c", Fahrenheit: "f", Kelvin: "k" }
    };
    panel.innerHTML = `<h2 class="tool-title">Unit converter</h2><p class="tool-help">Convert length, weight and temperature units instantly.</p><label>Measurement type<select id="unitType"><option value="length">Length</option><option value="weight">Weight</option><option value="temperature">Temperature</option></select></label><div class="field-row"><label>From<input id="unitInput" type="number" step="any" value="1"></label><label>Unit<select id="unitFrom"></select></label></div><div class="field-row"><label>Result<input id="unitResult" type="text" readonly></label><label>Unit<select id="unitTo"></select></label></div><div class="tool-actions"><button class="button button-primary" id="convertUnit">Convert</button></div><div class="result-box" id="unitMessage"></div>`;
    const type = $("#unitType"), from = $("#unitFrom"), to = $("#unitTo");
    const updateOptions = () => {
      const keys = Object.keys(unitSets[type.value]);
      from.innerHTML = keys.map((unit) => `<option>${unit}</option>`).join("");
      to.innerHTML = keys.map((unit) => `<option>${unit}</option>`).join("");
      to.selectedIndex = Math.min(1, keys.length - 1);
    };
    const convert = () => {
      const input = Number($("#unitInput").value);
      if (!$("#unitInput").value || !Number.isFinite(input)) return setNotice($("#unitMessage"), "Enter a valid number to convert.");
      let result;
      if (type.value === "temperature") {
        const minimums = { Celsius: -273.15, Fahrenheit: -459.67, Kelvin: 0 };
        if (input < minimums[from.value]) return setNotice($("#unitMessage"), "That temperature is below absolute zero.");
        const toCelsius = (value, unit) => unit === "Fahrenheit" ? (value - 32) * 5 / 9 : unit === "Kelvin" ? value - 273.15 : value;
        const c = toCelsius(input, from.value);
        result = to.value === "Fahrenheit" ? c * 9 / 5 + 32 : to.value === "Kelvin" ? c + 273.15 : c;
      } else result = input * unitSets[type.value][from.value] / unitSets[type.value][to.value];
      if (!Number.isFinite(result)) return setNotice($("#unitMessage"), "The converted value is too large to display.");
      $("#unitResult").value = Number(result.toPrecision(10)).toString();
      $("#unitMessage").textContent = `${input} ${from.value} = ${$("#unitResult").value} ${to.value}`;
      $("#unitMessage").className = "result-box notice success";
    };
    type.addEventListener("change", updateOptions);
    $("#convertUnit").addEventListener("click", convert);
    from.addEventListener("change", convert); to.addEventListener("change", convert); $("#unitInput").addEventListener("input", convert);
    updateOptions(); convert();
  }

  function randomHex() {
    return `#${Array.from({ length: 3 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  }
  function renderPalette() {
    panel.innerHTML = `<h2 class="tool-title">Colour palette</h2><p class="tool-help">Generate five colours and click any swatch to copy its HEX value.</p><div class="color-swatches" id="colorSwatches"></div><div class="tool-actions"><button class="button button-primary" id="newPalette">Generate a palette <span>↻</span></button></div>`;
    const render = () => {
      $("#colorSwatches").innerHTML = Array.from({ length: 5 }, () => randomHex()).map((color) => `<button class="swatch" style="background:${color}" data-color="${color}" aria-label="Copy ${color}">${color}</button>`).join("");
    };
    $("#newPalette").addEventListener("click", render);
    $("#colorSwatches").addEventListener("click", (event) => {
      const swatch = event.target.closest(".swatch");
      if (swatch) copyText(swatch.dataset.color);
    });
    render();
  }

  function renderGradient() {
    panel.innerHTML = `<h2 class="tool-title">CSS gradient generator</h2><p class="tool-help">Adjust the colours and angle; the preview updates as you work.</p><div class="field-row"><label>Start colour<input type="color" id="gradientStart" value="#8067ff"></label><label>End colour<input type="color" id="gradientEnd" value="#25c6d5"></label></div><label>Angle <span id="gradientAngleLabel">135</span>°<input id="gradientAngle" type="range" min="0" max="360" value="135"></label><div class="gradient-preview" id="gradientPreview"></div><label>CSS</label><div class="result-box" id="gradientCss"></div><div class="tool-actions"><button class="button button-primary" id="copyGradient">Copy CSS</button><button class="button button-muted" id="randomGradient">Random colours</button></div>`;
    const update = () => {
      const css = `linear-gradient(${$("#gradientAngle").value}deg, ${$("#gradientStart").value}, ${$("#gradientEnd").value})`;
      $("#gradientAngleLabel").textContent = $("#gradientAngle").value;
      $("#gradientPreview").style.background = css;
      $("#gradientCss").textContent = `background: ${css};`;
    };
    panel.querySelectorAll("#gradientStart,#gradientEnd,#gradientAngle").forEach((input) => input.addEventListener("input", update));
    $("#copyGradient").addEventListener("click", () => copyText($("#gradientCss").textContent));
    $("#randomGradient").addEventListener("click", () => {
      $("#gradientStart").value = randomHex();
      $("#gradientEnd").value = randomHex();
      update();
    });
    update();
  }

  renderTool();
})();
