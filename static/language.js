(function () {
  "use strict";

  const languages = [
    ["en", "English"],
    ["hi", "हिन्दी"],
    ["as", "অসমীয়া"],
    ["brx", "बड़ो"],
    ["njz", "Nyishi"],
    ["mni", "মৈতৈলোন্", "mni-Mtei"],
    ["kha", "Khasi"],
    ["grt", "Garo"],
    ["lus", "Mizo"],
    ["njo", "Ao"],
    ["ne", "नेपाली"],
    ["lep", "Lepcha"],
    ["trp", "ককবরক"],
    ["bn", "বাংলা"]
  ];
  const supported = new Set(languages.map(item => item[0]));
  const originalText = new WeakMap();
  const originalAttributes = new WeakMap();
  const translatedNodes = new WeakSet();
  const translatedAttributes = new WeakMap();
  let activeLanguage = "en";
  let translationRun = 0;
  let observerTimer = null;

  function detectLanguage() {
    const browserLanguages = navigator.languages || [navigator.language || "en"];
    for (const candidate of browserLanguages) {
      const normalized = String(candidate).toLowerCase();
      const base = normalized.split("-")[0];
      if (base === "mni" && supported.has("mni")) return "mni";
      if (supported.has(base)) return base;
    }
    return "en";
  }

  function makeSelect(className) {
    const select = document.createElement("select");
    select.className = "lg-language-select " + className;
    select.setAttribute("aria-label", "Choose website language");
    languages.forEach(([code, name]) => {
      const option = document.createElement("option");
      option.value = code;
      option.textContent = name;
      select.appendChild(option);
    });
    select.addEventListener("change", () => setLanguage(select.value));
    return select;
  }

  function status(message) {
    let node = document.getElementById("lg-translation-status");
    if (!node) {
      node = document.createElement("span");
      node.id = "lg-translation-status";
      node.setAttribute("role", "status");
      node.style.cssText = "font-size:11px;color:inherit;max-width:180px;display:block";
      const parent = document.querySelector(".lg-mobile-language-wrap") || document.querySelector(".nav-right") || document.querySelector(".lg-feedback-language");
      if (parent) parent.appendChild(node);
    }
    if (node) node.textContent = message;
  }

  function ignoredTextNode(node) {
    const parent = node.parentElement;
    if (!parent) return true;
    if (parent.closest("script,style,noscript,svg,code,pre,textarea,input,select,option,button[data-no-translate],#google_translate_element,.lg-language-select,#lg-translation-status")) return true;
    return false;
  }

  function collectPageText() {
    const records = [];
    const unique = new Map();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (ignoredTextNode(node)) continue;
      if (!originalText.has(node)) originalText.set(node, node.nodeValue);
      const original = originalText.get(node);
      const match = original.match(/^(\s*)([\s\S]*?)(\s*)$/);
      if (!match || !match[2] || !/[\p{L}\p{N}]/u.test(match[2])) continue;
      const value = match[2];
      if (!unique.has(value)) unique.set(value, unique.size);
      records.push({ node, leading: match[1], value, trailing: match[3] });
    }

    const attributes = [];
    document.querySelectorAll("input[placeholder],textarea[placeholder],[title],[aria-label],[alt]").forEach(element => {
      if (element.closest(".lg-language-select,#google_translate_element")) return;
      ["placeholder", "title", "aria-label", "alt"].forEach(name => {
        if (!element.hasAttribute(name)) return;
        let saved = originalAttributes.get(element);
        if (!saved) {
          saved = {};
          originalAttributes.set(element, saved);
        }
        if (!(name in saved)) saved[name] = element.getAttribute(name);
        const value = saved[name];
        if (value && /[\p{L}\p{N}]/u.test(value)) {
          if (!unique.has(value)) unique.set(value, unique.size);
          attributes.push({ element, name, value });
        }
      });
    });

    return { records, attributes, values: Array.from(unique.keys()) };
  }

  async function requestTranslations(values, language, run) {
    if (run !== translationRun) return null;
    if (values.length > 128) {
      throw new Error("This page contains too much unique text for a single translation request.");
    }
    const response = await fetch("/translate-page", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        language: (languages.find(item => item[0] === language) || [language, language, language])[2] || language,
        texts: values
      })
    });
    if (!response.ok) {
      let message = "Translation service returned " + response.status;
      try {
        const error = await response.json();
        if (error.error) message = error.error;
      } catch (_) {}
      throw new Error(message);
    }
    const data = await response.json();
    if (!Array.isArray(data.translations) || data.translations.length !== values.length) {
      throw new Error("Translation service returned an invalid response");
    }
    return new Map(values.map((source, index) => [source, data.translations[index]]));
  }

  function restoreEnglish() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (originalText.has(node)) node.nodeValue = originalText.get(node);
    }
    document.querySelectorAll("[placeholder],[title],[aria-label],[alt]").forEach(element => {
      const saved = originalAttributes.get(element);
      if (saved) Object.keys(saved).forEach(name => element.setAttribute(name, saved[name]));
    });
    document.documentElement.lang = "en";
  }

  async function setLanguage(language) {
    if (!supported.has(language)) language = "en";
    activeLanguage = language;
    translationRun += 1;
    const run = translationRun;
    document.querySelectorAll(".lg-language-select").forEach(select => { select.value = language; });
    try { localStorage.setItem("lg-language", language); } catch (_) {}

    if (language === "en") {
      restoreEnglish();
      status("English");
      return;
    }

    restoreEnglish();
    document.documentElement.lang = language;
    status("Translating page…");

    try {
      const page = collectPageText();
      const translations = await requestTranslations(page.values, language, run);
      if (!translations || run !== translationRun) return;

      page.records.forEach(record => {
        const translated = translations.get(record.value);
        if (translated) {
          record.node.nodeValue = record.leading + translated + record.trailing;
          translatedNodes.add(record.node);
        }
      });
      page.attributes.forEach(record => {
        const translated = translations.get(record.value);
        if (translated) {
          record.element.setAttribute(record.name, translated);
          let changed = translatedAttributes.get(record.element);
          if (!changed) {
            changed = new Set();
            translatedAttributes.set(record.element, changed);
          }
          changed.add(record.name);
        }
      });

      const failed = page.values.filter(value => translations.get(value) === value).length;
      status(failed ? "Some text could not be translated" : "Language applied");
    } catch (error) {
      if (run === translationRun) {
        console.error("LandslideGuard translation failed:", error);
        status(error && error.message ? error.message : "Translation unavailable — check connection");
      }
    }
  }

  function init() {
    const desktop = document.querySelector(".nav-right") || document.querySelector(".lg-feedback-language");
    if (desktop && !desktop.querySelector(".lg-language-select")) {
      desktop.appendChild(makeSelect("lg-language-desktop"));
    }
    const mobilePanel = document.getElementById("navLinks");
    if (mobilePanel && !mobilePanel.querySelector(".lg-mobile-language-wrap")) {
      const mobileWrap = document.createElement("div");
      mobileWrap.className = "lg-mobile-language-wrap";
      mobileWrap.setAttribute("aria-label", "Website language");
      mobileWrap.appendChild(makeSelect("lg-language-mobile"));
      mobilePanel.appendChild(mobileWrap);
    }

    let saved = null;
    try { saved = localStorage.getItem("lg-language"); } catch (_) {}
    const initial = supported.has(saved) ? saved : detectLanguage();
    setLanguage(initial);

    const observer = new MutationObserver(mutations => {
      if (activeLanguage === "en") return;
      const addedContent = mutations.some(mutation => mutation.addedNodes && mutation.addedNodes.length);
      if (!addedContent) return;
      clearTimeout(observerTimer);
      observerTimer = setTimeout(() => setLanguage(activeLanguage), 500);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
