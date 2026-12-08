import { favoritePrefix, readFavorites, saveFavorite, type Progress } from "../lib/favorites";

const notice = document.querySelector<HTMLElement>("[data-favorite-notice]")!;
const controls = [...document.querySelectorAll<HTMLElement>(".favorite-controls")];
const savedRows = [...document.querySelectorAll<HTMLElement>("[data-saved-id]")];
const missingRows = document.querySelector<HTMLElement>("[data-missing-favorites]");
const empty = document.querySelector<HTMLElement>("[data-empty-favorites]");
let feedbackTimer: number;
let favorites = new Map<string, Progress>();

function notify(message: string) {
  notice.textContent = message;
  notice.setAttribute("data-open", "");
  clearTimeout(feedbackTimer);
  feedbackTimer = window.setTimeout(() => {
    notice.removeAttribute("data-open");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) notice.textContent = "";
  }, 3000);
}

notice.addEventListener("transitionend", (event) => {
  if (event.propertyName === "opacity" && !notice.hasAttribute("data-open")) notice.textContent = "";
});

function render() {
  try {
    favorites = readFavorites(localStorage);
  } catch {
    if (empty) empty.textContent = "此浏览器无法读取本地收藏。";
    return;
  }

  for (const element of controls) {
    const progress = favorites.get(element.dataset.favorite!);
    const button = element.querySelector<HTMLButtonElement>("[data-toggle]")!;
    button.setAttribute("aria-pressed", String(Boolean(progress)));
    if (element.dataset.savedOnly !== "true") {
      button.querySelector("span")!.textContent = progress ? "取消收藏" : "收藏福利";
    }
    const select = element.querySelector<HTMLSelectElement>("[data-progress]")!;
    select.closest("label")!.hidden = !progress;
    select.value = progress || "pending";
  }

  if (missingRows && empty) {
    const knownIds = new Set(savedRows.map((row) => row.dataset.savedId));
    for (const row of savedRows) row.hidden = !favorites.has(row.dataset.savedId!);
    missingRows.replaceChildren();
    const template = document.querySelector<HTMLTemplateElement>("#missing-favorite")!;
    for (const id of favorites.keys()) {
      if (knownIds.has(id)) continue;
      const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
      row.dataset.favorite = id;
      row.querySelector("[data-missing-id]")!.textContent = id;
      missingRows.append(row);
    }
    empty.hidden = favorites.size > 0;
  }
}

function save(id: string, value: Progress | null, message: string) {
  try {
    saveFavorite(localStorage, id, value);
    render();
    notify(message);
  } catch {
    render();
    notify("本地收藏保存失败，请检查浏览器存储设置。");
  }
}

document.addEventListener("click", (event) => {
  const button = (event.target as Element).closest("[data-toggle]");
  const id = button?.closest<HTMLElement>("[data-favorite]")?.dataset.favorite;
  if (!id) return;
  if (favorites.has(id)) save(id, null, "已取消收藏");
  else save(id, "pending", "已加入收藏");
});

for (const element of controls) {
  const progress = element.querySelector<HTMLSelectElement>("[data-progress]")!;
  progress.addEventListener("change", () => {
    const claimed = progress.value === "claimed";
    save(
      element.dataset.favorite!,
      claimed ? "claimed" : "pending",
      claimed ? "已标记为已领取" : "已标记为待领取",
    );
  });
}

window.addEventListener("pageshow", render);
window.addEventListener("storage", (event) => {
  if (!event.key || event.key.startsWith(favoritePrefix)) render();
});
render();
