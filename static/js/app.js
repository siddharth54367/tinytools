(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const toast = (message, type = "success") => {
    const region = $("#toastRegion");
    if (!region) return;
    const item = document.createElement("div");
    item.className = `toast ${type}`;
    item.textContent = message;
    region.append(item);
    window.setTimeout(() => item.remove(), 3500);
  };
  const readStoredList = (key) => {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
    } catch {
      return [];
    }
  };
  window.TinyTools = { $, escapeHtml, toast };

  const year = $("#year");
  if (year) year.textContent = new Date().getFullYear();

  const menuToggle = $("#menuToggle");
  const sidebar = $("#sidebar");
  menuToggle?.addEventListener("click", () => sidebar?.classList.toggle("open"));
  document.addEventListener("click", (event) => {
    if (sidebar?.classList.contains("open") && !sidebar.contains(event.target) && !menuToggle?.contains(event.target)) {
      sidebar.classList.remove("open");
    }
  });

  const card = (tool) => `<a class="tool-card" href="${escapeHtml(tool.route)}" data-tool-name="${escapeHtml(tool.name)}">
    <div class="tool-card-top"><span class="tool-icon">${escapeHtml(tool.icon)}</span><span class="tool-category">${escapeHtml(tool.category)}</span></div>
    <h3>${escapeHtml(tool.name)}</h3><p>${escapeHtml(tool.description)}</p><span class="card-arrow">↗</span></a>`;
  const loadHomeContent = async () => {
    const popularTarget = $("#popularTools");
    const recentTarget = $("#recentTools");
    const categoryTarget = $("#categoryGrid");
    if (!popularTarget && !recentTarget && !categoryTarget) return;
    try {
      const [toolsResponse, categoriesResponse] = await Promise.all([
        fetch("/api/tools"), fetch("/api/tools/categories")
      ]);
      if (!toolsResponse.ok || !categoriesResponse.ok) throw new Error("Could not load tools.");
      const { tools } = await toolsResponse.json();
      const { categories } = await categoriesResponse.json();
      if (popularTarget) {
        const featuredNames = ["Word Counter", "Image Resizer", "JSON Formatter & Validator", "Pomodoro Timer", "URL Encoder & Decoder", "Password Generator", "UUID Generator", "Percentage Calculator", "CSS Gradient Generator"];
        const picks = featuredNames.map((name) => tools.find((tool) => tool.name === name)).filter(Boolean);
        popularTarget.innerHTML = (picks.length ? picks : tools.slice(0, 6)).map(card).join("");
      }
      if (recentTarget) {
        const recentIds = readStoredList("tinytools-recent");
        const recents = recentIds.map((name) => tools.find((tool) => tool.name === name)).filter(Boolean).slice(0, 3);
        recentTarget.innerHTML = recents.length ? recents.map(card).join("") : '<div class="empty-state">Your recent tools will show up here.</div>';
      }
      if (categoryTarget) {
        const symbols = { "Text Tools": "Aa", "Image Tools": "▧", "Developer Tools": "{ }", "Productivity Tools": "◷", "Math Tools": "＋", "Design Tools": "◉" };
        categoryTarget.innerHTML = categories.map((item) => `<a class="category-card" href="/tools?category=${encodeURIComponent(item.category)}"><span class="category-symbol">${symbols[item.category] || "✦"}</span><span><strong>${escapeHtml(item.category)}</strong><small>${item.tool_count} tools</small></span><span class="category-arrow">→</span></a>`).join("");
      }
    } catch (error) {
      [popularTarget, categoryTarget].filter(Boolean).forEach((target) => {
        target.innerHTML = '<div class="empty-state">Tools could not be loaded. Please refresh to try again.</div>';
      });
      console.error(error);
    }
  };
  loadHomeContent();

  const searchInput = $("#globalSearch");
  const searchResults = $("#searchResults");
  let searchTimer;
  let searchSequence = 0;
  const renderSearchResults = (tools) => {
    if (!searchResults) return;
    searchResults.innerHTML = tools.length ? tools.slice(0, 7).map((tool) => `<a class="search-result" href="${escapeHtml(tool.route)}"><span class="tool-icon">${escapeHtml(tool.icon)}</span><span><strong>${escapeHtml(tool.name)}</strong><small>${escapeHtml(tool.category)}</small></span></a>`).join("") : '<div class="search-no-results">No matching tools found.</div>';
    searchResults.classList.add("open");
  };
  searchInput?.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    const sequence = ++searchSequence;
    const query = searchInput.value.trim();
    if (!query) { searchResults?.classList.remove("open"); return; }
    searchTimer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/tools/search?q=${encodeURIComponent(query)}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Search failed.");
        if (sequence !== searchSequence) return;
        renderSearchResults(data.tools);
      } catch (error) {
        if (sequence !== searchSequence) return;
        renderSearchResults([]);
        console.error(error);
      }
    }, 140);
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".top-search")) searchResults?.classList.remove("open");
  });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      searchInput?.focus();
    }
    if (event.key === "Escape") searchResults?.classList.remove("open");
  });

  document.addEventListener("click", async (event) => {
    const link = event.target.closest("a.tool-card, a.search-result");
    if (!link) return;
    const name = link.dataset.toolName || link.querySelector("strong")?.textContent;
    if (!name) return;
    try {
      const recent = readStoredList("tinytools-recent").filter((item) => item !== name);
      try {
        localStorage.setItem("tinytools-recent", JSON.stringify([name, ...recent].slice(0, 8)));
      } catch (storageError) {
        console.warn("Browser storage is unavailable; recent tools cannot be saved.", storageError);
      }
    } catch (error) {
      console.warn("Could not save tool activity.", error);
    }
  });

  const feedbackForm = $("#feedbackForm");
  feedbackForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = feedbackForm.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const response = await fetch("/api/feedback", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: $("#feedbackMessage").value, rating: Number($("#feedbackRating").value) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Feedback could not be sent.");
      feedbackForm.reset();
      toast(result.message);
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
    }
  });

  document.querySelectorAll(".admin-tool-form").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = form.querySelector("button");
      button.disabled = true;
      try {
        const csrfToken = document.querySelector('input[name="csrf_token"]')?.value || "";
        const response = await fetch("/admin/tools/update", {
          method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ id: Number(form.dataset.id), name: form.elements.name.value, description: form.elements.description.value })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Tool could not be updated.");
        toast(result.message);
      } catch (error) {
        toast(error.message, "error");
      } finally {
        button.disabled = false;
      }
    });
  });
})();
