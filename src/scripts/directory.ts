import type { Benefit } from "../lib/benefits";
import { gates, filterBenefits, readQuery, resultPage, updateOptions, writeQuery } from "../lib/directory";

const directory = document.querySelector<HTMLElement>("[data-directory]");
if (directory) {
  const items: Benefit[] = JSON.parse(directory.dataset.directory || "[]");
  const search = directory.querySelector<HTMLInputElement>("input[type=search]")!;
  const clear = directory.querySelector<HTMLButtonElement>("[data-clear]")!;
  const categories = [...directory.querySelectorAll<HTMLButtonElement>("[data-category]")];
  const sort = directory.querySelector<HTMLSelectElement>("select[name=sort]")!;
  const options = [...directory.querySelectorAll<HTMLInputElement>(".filters input")];
  const grid = directory.querySelector(".card-grid")!;
  const cards = new Map(
    [...grid.querySelectorAll<HTMLElement>("[data-benefit-id]")].map((card) => [
      card.dataset.benefitId!,
      card,
    ]),
  );
  const resultCount = directory.querySelector("[data-result-count]")!;
  const resultTitle = directory.querySelector<HTMLElement>("#results-title")!;
  const currentFilters = directory.querySelector<HTMLElement>("[data-current-filters]")!;
  const filterChips = directory.querySelector("[data-filter-chips]")!;
  const brands = [...directory.querySelectorAll<HTMLAnchorElement>("[data-brand]")];
  const pagination = directory.querySelector<HTMLElement>("[data-pagination]")!;
  const pageNumbers = pagination.querySelector("[data-page-numbers]")!;
  const pageStatus = pagination.querySelector("[data-page-status]")!;
  const previous = pagination.querySelector<HTMLButtonElement>("[data-previous]")!;
  const nextPage = pagination.querySelector<HTMLButtonElement>("[data-next]")!;
  const backToTop = directory.querySelector<HTMLButtonElement>("[data-back-to-top]")!;
  const noResults = directory.querySelector<HTMLElement>("[data-no-results]");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const entrances = new WeakMap<HTMLElement, Animation>();
  const readFromLocation = () => readQuery(new URLSearchParams(location.search));
  let query = readFromLocation();

  const scrollBehavior = () => reducedMotion.matches ? "instant" : "smooth";
  function showResultTop() {
    resultTitle.focus({ preventScroll: true });
    resultTitle.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }

  function removeFilter(label: string, remove: () => void) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = label + " ×";
    chip.setAttribute("aria-label", "移除筛选 " + label);
    chip.addEventListener("click", () => {
      remove();
      update();
      resultTitle.focus({ preventScroll: true });
    });
    return chip;
  }

  function renderFilters() {
    const chips = [];
    if (query.q.trim()) chips.push(removeFilter("搜索：" + query.q.trim(), () => query.q = ""));
    for (const key of ["category", "type", "gate", "status"] as const) {
      for (const value of query[key]) {
        const option = options.find((entry) => entry.name === key && entry.value === value);
        const label = key === "gate"
          ? gates[value as keyof typeof gates]
          : option?.labels?.[0]?.textContent?.trim().replace(/（\d+）$/, "") ?? value;
        chips.push(removeFilter(label, () => query[key] = toggle(query[key], value)));
      }
    }
    if (query.updated) chips.push(removeFilter(updateOptions[query.updated as keyof typeof updateOptions], () => query.updated = ""));
    if (query.brand) {
      const name = brands.find((link) => link.dataset.brand === query.brand)?.dataset.brandName ?? query.brand;
      chips.push(removeFilter(name, () => query.brand = ""));
    }
    currentFilters.hidden = !chips.length;
    filterChips.replaceChildren(...chips);
    for (const link of brands) {
      if (link.dataset.brand === query.brand) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  }

  function goToPage(page: number) {
    query.page = page;
    update(false, true);
    showResultTop();
  }

  function renderPagination(page: number, total: number, count: number) {
    pagination.hidden = total <= 1;
    previous.disabled = page === 1;
    nextPage.disabled = page === total;
    pageStatus.textContent = `共 ${count} 项 · 第 ${page}/${total} 页`;
    const numbers = Array.from({ length: total }, (_, index) => index + 1)
      .filter((number) => total <= 5 || number === 1 || number === total || Math.abs(number - page) <= 1);
    const controls: HTMLElement[] = [];
    for (const [index, number] of numbers.entries()) {
      if (index > 0 && numbers[index - 1] < number - 1) {
        const gap = document.createElement("span");
        gap.textContent = "…";
        gap.setAttribute("aria-hidden", "true");
        controls.push(gap);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "soft-button";
      button.textContent = String(number);
      button.setAttribute("aria-label", `第 ${number} 页`);
      if (number === page) button.setAttribute("aria-current", "page");
      button.addEventListener("click", () => { if (number !== query.page) goToPage(number); });
      controls.push(button);
    }
    pageNumbers.replaceChildren(...controls);
  }

  function render(animate = false) {
    if (search.value !== query.q) search.value = query.q;
    clear.hidden = !query.q;
    sort.value = query.sort;
    for (const button of categories) {
      const value = button.dataset.category!;
      const pressed = value ? query.category.includes(value) : !query.category.length;
      button.setAttribute("aria-pressed", String(pressed));
      button.classList.toggle("selected", pressed);
    }
    for (const option of options) {
      const value = query[option.name as "type" | "gate" | "status" | "updated"];
      option.checked = Array.isArray(value) ? value.includes(option.value) : value === option.value;
    }
    const filtered = filterBenefits(items, query);
    const paged = resultPage(filtered, query.page);
    query.page = paged.page;
    const previouslyVisible = new Set([...cards.values()].filter((card) => !card.hidden));
    const visible = new Set(paged.items.map((item) => item.id));
    for (const [id, card] of cards) {
      card.hidden = !visible.has(id);
      if (card.hidden) entrances.get(card)?.cancel();
    }
    let next = grid.querySelector<HTMLElement>(":scope > :not([hidden])");
    const entering: HTMLElement[] = [];
    for (const { id } of paged.items) {
      const card = cards.get(id)!;
      if (card === next) {
        next = next.nextElementSibling as HTMLElement | null;
        while (next?.hidden) next = next.nextElementSibling as HTMLElement | null;
        if (!previouslyVisible.has(card)) entering.push(card);
      } else {
        grid.insertBefore(card, next);
        entering.push(card);
      }
    }
    resultCount.textContent = "共 " + filtered.length + " 项";
    if (noResults) noResults.hidden = filtered.length > 0;
    renderFilters();
    renderPagination(paged.page, paged.total, filtered.length);
    if (animate && entering.length && !reducedMotion.matches) {
      const styles = getComputedStyle(directory);
      const duration = parseFloat(styles.getPropertyValue("--motion-content"));
      const easing = styles.getPropertyValue("--motion-ease").trim();
      for (const card of entering) {
        entrances.get(card)?.cancel();
        entrances.set(card, card.animate([{ opacity: 0.8 }, { opacity: 1 }], { duration, easing }));
      }
    }
  }

  function syncUrl(replace: boolean) {
    const url = new URL(location.href);
    url.search = writeQuery(url.searchParams, query).toString();
    if (url.href !== location.href) {
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    }
  }

  function update(replace = false, keepPage = false) {
    if (!keepPage) query.page = 1;
    render(true);
    syncUrl(replace);
  }

  const toggle = (values: string[], value: string) =>
    values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];

  search.addEventListener("input", () => {
    query.q = search.value;
    update(true);
  });
  clear.addEventListener("click", () => {
    query.q = "";
    update(true);
    search.focus();
  });
  for (const button of categories)
    button.addEventListener("click", () => {
      const value = button.dataset.category!;
      query.category = value ? toggle(query.category, value) : [];
      update();
    });
  for (const option of options)
    option.addEventListener("change", () => {
      const key = option.name as "type" | "gate" | "status" | "updated";
      if (key === "updated") query.updated = option.value;
      else query[key] = toggle(query[key], option.value);
      update();
    });
  sort.addEventListener("change", () => {
    query.sort = sort.value as typeof query.sort;
    update();
  });
  directory.querySelector("[data-reset]")?.addEventListener("click", () => {
    query = readQuery(new URLSearchParams());
    update();
  });
  directory.querySelector("[data-clear-filters]")?.addEventListener("click", () => {
    query = { ...readQuery(new URLSearchParams()), sort: query.sort };
    update();
    resultTitle.focus({ preventScroll: true });
  });
  for (const link of brands) link.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    query.brand = link.dataset.brand!;
    update();
    showResultTop();
  });
  previous.addEventListener("click", () => goToPage(query.page - 1));
  nextPage.addEventListener("click", () => goToPage(query.page + 1));
  const toggleBackToTop = () => {
    const end = document.documentElement.scrollHeight - innerHeight;
    backToTop.hidden = scrollY <= 0 || scrollY < Math.min(innerHeight, end - 1);
  };
  backToTop.addEventListener("click", () => {
    directory.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  });
  window.addEventListener("scroll", toggleBackToTop, { passive: true });
  window.addEventListener("resize", toggleBackToTop);
  window.addEventListener("popstate", () => {
    query = readFromLocation();
    render(true);
    syncUrl(true);
  });
  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) for (const card of cards.values()) entrances.get(card)?.cancel();
  });
  render();
  syncUrl(true);
  toggleBackToTop();
}
