import { prepare } from "./answers";

(() => {
  const labels = {
    en: ["Ask the docs", "Close", "Loading docs…", "Couldn’t load the docs. Try again.", "Type your question"],
    tr: ["Belgelere sor", "Kapat", "Belgeler yükleniyor…", "Belgeler yüklenemedi. Tekrar deneyin.", "Sorunuzu yazın"],
    de: ["Doku fragen", "Schließen", "Dokumentation wird geladen…", "Laden fehlgeschlagen. Versuche es erneut.", "Frage eingeben"],
    es: ["Preguntar a la documentación", "Cerrar", "Cargando documentación…", "No se pudo cargar la documentación. Vuelve a intentarlo.", "Escribe tu pregunta"],
    ja: ["ドキュメントに質問", "閉じる", "読み込み中…", "ドキュメントを読み込めませんでした。もう一度お試しください。", "質問を入力"],
    fr: ["Interroger la documentation", "Fermer", "Chargement…", "Chargement impossible. Réessayez.", "Votre question"],
    "pt-BR": ["Perguntar à documentação", "Fechar", "Carregando documentação…", "Não foi possível carregar a documentação. Tente novamente.", "Digite sua pergunta"],
    it: ["Chiedi alla documentazione", "Chiudi", "Caricamento…", "Impossibile caricare la documentazione. Riprova.", "Scrivi la domanda"],
    nl: ["Vraag het de documentatie", "Sluiten", "Documentatie laden…", "Laden mislukt. Probeer het opnieuw.", "Typ je vraag"],
    vi: ["Hỏi tài liệu", "Đóng", "Đang tải tài liệu…", "Không tải được tài liệu. Hãy thử lại.", "Nhập câu hỏi"],
    "zh-Hans": ["向文档提问", "关闭", "正在加载文档…", "无法加载文档。请重试。", "输入问题"],
    ko: ["문서에 질문하기", "닫기", "문서 불러오는 중…", "문서를 불러오지 못했습니다. 다시 시도하세요.", "질문을 입력하세요"],
    id: ["Tanya dokumentasi", "Tutup", "Memuat dokumentasi…", "Gagal memuat dokumentasi. Coba lagi.", "Ketik pertanyaan Anda"],
    pl: ["Zapytaj dokumentację", "Zamknij", "Ładowanie dokumentacji…", "Nie udało się wczytać dokumentacji. Spróbuj ponownie.", "Wpisz pytanie"],
    ar: ["اسأل الوثائق", "إغلاق", "جارٍ تحميل الوثائق…", "تعذّر تحميل الوثائق. حاول مرة أخرى.", "اكتب سؤالك"],
  } as const;
  type Locale = keyof typeof labels;
  type Search = ReturnType<typeof prepare>;

  function element<T extends keyof HTMLElementTagNameMap>(tag: T, text?: string) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  // Hugeicons Free 4.5.0, Cancel01, ArrowUp02 and BubbleChatQuestion. See icons/LICENSE.txt.
  const paths = {
    close: "M18.9991 19L5 5.00098M19 5L5.00092 18.999",
    send: "M12 5.5V19M18 11C18 11 13.5811 5.00001 12 5C10.4188 4.99999 6 11 6 11",
    question: "M12 21.5C17.2467 21.5 21.5 17.2467 21.5 12C21.5 6.75329 17.2467 2.5 12 2.5C6.75329 2.5 2.5 6.75329 2.5 12C2.5 13.3377 2.66372 14.5604 3.1189 15.6954C3.81756 17.4374 3.68195 18.9241 2.5 20.5C3.86146 21.1644 5.86811 21.1419 7 20.0725C8.45323 20.9748 10.1636 21.5 12 21.5ZM9.5 9.5C9.5 8.11929 10.6193 7 12 7C13.3807 7 14.5 8.11929 14.5 9.5C14.5 10.3569 14.0689 11.1131 13.4117 11.5636C12.7283 12.0319 12 12.6716 12 13.5M12.125 16.75H12M12.25 16.75C12.25 16.8881 12.1381 17 12 17C11.8619 17 11.75 16.8881 11.75 16.75C11.75 16.6119 11.8619 16.5 12 16.5C12.1381 16.5 12.25 16.6119 12.25 16.75Z",
  };

  function icon(name: keyof typeof paths) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", paths[name]);
    svg.append(path);
    return svg;
  }

  let current: { locale: Locale; index: Promise<Search> } | undefined;
  function load(locale: Locale) {
    if (current?.locale === locale) return current.index;
    const index = fetch("/answers/" + locale + ".json", {
      mode: "same-origin", credentials: "omit", signal: AbortSignal.timeout(10000),
    }).then((response) => {
      if (!response.ok) throw new Error("Index unavailable");
      return response.json();
    }).then((data) => prepare(data, locale));
    current = { locale, index };
    return index;
  }

  function open() {
    if (document.querySelector("dialog[open], [aria-modal=true]")) return;
    const locale = language();
    const [title, close, loading, failed, placeholder] = labels[locale];
    const dialog = element("dialog");
    dialog.id = "lb-answers";
    dialog.setAttribute("aria-labelledby", "lb-question-label");
    dialog.setAttribute("closedby", "any");
    const label = element("label", title);
    label.id = "lb-question-label";
    label.htmlFor = "lb-question";
    const dismiss = element("button");
    dismiss.append(icon("close"));
    dismiss.setAttribute("aria-label", close);
    dismiss.addEventListener("click", () => { dialog.close(); });

    const form = element("form");
    const input = element("textarea");
    input.id = label.htmlFor;
    input.rows = 1;
    input.placeholder = placeholder;
    input.maxLength = 240;
    input.autofocus = true;
    input.enterKeyHint = "send";
    input.autocomplete = "off";
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
    const send = element("button");
    send.append(icon("send"));
    send.setAttribute("aria-label", title);
    form.append(input, send);
    const result = element("div", loading);
    result.setAttribute("role", "status");
    result.setAttribute("aria-atomic", "true");
    dialog.append(label, dismiss, form, result);
    document.body.append(dialog);
    dialog.addEventListener("close", () => { dialog.remove(); });
    dialog.showModal();

    let index: Search | undefined;
    const examples = () => {
      if (!index) return;
      result.replaceChildren();
      for (const question of index.copy.examples) {
        const example = element("button", question);
        example.addEventListener("click", () => {
          input.value = question;
          form.requestSubmit();
        });
        result.append(example);
      }
    };

    function submit() {
      const question = input.value.trim();
      input.focus();
      if (!index) return;
      if (!question) {
        examples();
        return;
      }
      const match = index.answer(question);
      if (!match) {
        result.textContent = index.copy.empty;
        return;
      }
      const source = element("a", match.title);
      source.href = match.path;
      source.addEventListener("click", () => { dialog.close(); });
      const excerpt = element("p");
      for (const part of match.text.split(/( · |--[\w-]+|https?:\/\/[^\s]+)/gu)) {
        if (/^(?:--|https?:)/u.test(part)) {
          const token = element("bdi", part);
          token.dir = "ltr";
          excerpt.append(token);
        } else if (part) excerpt.append(part === " · " ? part : element("bdi", part));
      }
      result.replaceChildren(excerpt);
      if (match.command) {
        const code = element("pre");
        for (const part of match.command.split(/(\s+)/u)) {
          code.append(part.trim() ? element("span", part) : part);
        }
        code.dir = "ltr";
        result.append(code);
      }
      result.append(source);
    }

    let pending = false;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      pending = !index;
      submit();
    });
    input.addEventListener("input", () => {
      pending = false;
      if (index && !result.querySelector("button")) examples();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && !event.shiftKey) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      const controls = [dismiss, input, send, ...result.querySelectorAll<HTMLElement>("button, a")];
      const position = controls.findIndex((control) => control === event.target);
      const next = position + (event.shiftKey ? -1 : 1);
      event.preventDefault();
      controls[(next + controls.length) % controls.length]?.focus();
    });

    async function start() {
      result.textContent = loading;
      try {
        index = await load(locale);
        if (!dialog.open) return;
        if (pending) submit();
        else examples();
      } catch {
        if (current?.locale === locale) current = undefined;
        const retry = element("button", failed);
        retry.addEventListener("click", () => {
          input.focus();
          void start();
        });
        result.replaceChildren(retry);
      }
    }
    void start();
  }

  function known(name: string): name is Locale { return Object.hasOwn(labels, name); }

  function language(): Locale {
    const prefix = location.pathname.split("/")[1] ?? "";
    return known(prefix) ? prefix : "en";
  }

  let mounted = "";
  let buttons: HTMLButtonElement[] = [];
  function mount() {
    if (mounted === location.pathname && buttons.length === 2 && buttons.every((button) => button.isConnected)) return;
    mounted = location.pathname;
    buttons = [];
    const title = labels[language()][0];
    const desktop = document.querySelector("#navbar-transition-maple > div");
    const mobile = document.getElementById("search-bar-entry-mobile")?.parentElement;
    for (const host of [desktop, mobile]) {
      if (!host) continue;
      let button = host.querySelector<HTMLButtonElement>(".lb-ask");
      if (!button) {
        button = element("button");
        button.className = "lb-ask";
        button.type = "button";
        button.setAttribute("aria-haspopup", "dialog");
        button.setAttribute("aria-keyshortcuts", "Alt+/");
        button.addEventListener("click", function () { this.focus(); open(); });
        host.append(button);
      }
      buttons.push(button);
      if (button.title !== title) {
        button.title = title;
        button.setAttribute("aria-label", title);
        button.replaceChildren(icon("question"), element("span", title), element("kbd", "Alt /"));
      }
    }
  }

  document.addEventListener("keydown", (event) => {
    if (event.altKey && event.code === "Slash" && !event.ctrlKey && !event.metaKey &&
        !event.repeat && !event.isComposing && event.target instanceof Element && !event.target.closest("input, textarea, [contenteditable]")) {
      event.preventDefault();
      open();
    }
  });
  mount();
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
})();
