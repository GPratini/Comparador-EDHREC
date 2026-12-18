const form = document.querySelector("#analysis-form");
const cardListInput = document.querySelector("#card-list");
const commanderInput = document.querySelector("#commander");
const commanderSuggestions = document.querySelector("#commander-suggestions");
const commanderSearchMessage = document.querySelector("#commander-search-message");
const commanderSearchStatus = document.querySelector("#commander-search-status");
const colorInput = document.querySelector("#color-combination");
const inclusionCutoffInput = document.querySelector("#inclusion-cutoff");
const analyzeButton = document.querySelector("#analyze-button");
const listCount = document.querySelector("#list-count");
const resultsSection = document.querySelector("#results-section");
const resultsBody = document.querySelector("#results-body");
const resultsSummary = document.querySelector("#results-summary");
const statusMessage = document.querySelector("#status-message");
const sortButtons = document.querySelectorAll(".sort-button");

const MAX_CARDS = 100;
const REQUEST_CONCURRENCY = 4;
const BASIC_LANDS = new Set(["plains", "island", "swamp", "mountain", "forest"]);
const EDHREC_INCLUSION_TOOLTIP =
  "Inclusão no EDHREC = decks com a carta ÷ decks potenciais. Decks potenciais são os que poderiam incluí-la, considerando comandante, identidade de cor, data de lançamento e filtros ativos. Fonte: https://edhrec.com/faq";
const COLOR_INCLUSION_TOOLTIP =
  "Nesta coluna, a porcentagem é decks EDHREC dessa identidade de cor com a carta ÷ total de decks EDHREC dessa identidade.";
const COMMANDER_SEARCH_DELAY = 300;
const MIN_COMMANDER_QUERY_LENGTH = 3;
const MAX_COMMANDER_SUGGESTIONS = 8;
const COLOR_IDENTITY_SLUGS = new Map([
  ["", "colorless"],
  ["W", "mono-white"],
  ["U", "mono-blue"],
  ["B", "mono-black"],
  ["R", "mono-red"],
  ["G", "mono-green"],
  ["WU", "azorius"],
  ["UB", "dimir"],
  ["BR", "rakdos"],
  ["RG", "gruul"],
  ["WG", "selesnya"],
  ["WB", "orzhov"],
  ["BG", "golgari"],
  ["UG", "simic"],
  ["UR", "izzet"],
  ["WR", "boros"],
  ["WUB", "esper"],
  ["UBR", "grixis"],
  ["BRG", "jund"],
  ["WRG", "naya"],
  ["WUG", "bant"],
  ["WBG", "abzan"],
  ["UBG", "sultai"],
  ["WBR", "mardu"],
  ["URG", "temur"],
  ["WUR", "jeskai"],
  ["WUBG", "witch-maw"],
  ["WUBR", "yore-tiller"],
  ["WURG", "ink-treader"],
  ["UBRG", "glint-eye"],
  ["WBRG", "dune-brood"],
  ["WUBRG", "five-color"],
]);
let commanderSearchTimer = null;
let commanderSearchController = null;
let commanderSearchSequence = 0;
let activeCommanderSuggestion = -1;
let visibleCommanderSuggestions = [];
let displayedRows = [];
let displayedColorDeckTotal = null;
let inclusionCutoffPercent = null;
let currentSortKey = "overall";
let currentSortDirection = "desc";

function parseCardList(value) {
  const seen = new Set();
  return value
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\d+\s*x?\s+/i, ""))
    .filter(Boolean)
    .filter((name) => !BASIC_LANDS.has(normalizeName(name)))
    .filter((name) => {
      const key = normalizeName(name);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function normalizeName(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function toEdhrecSlug(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function findCardView(page, name) {
  const wanted = normalizeName(name);
  const cardlists = page?.container?.json_dict?.cardlists ?? [];
  for (const list of cardlists) {
    for (const card of list.cardviews ?? []) {
      if (normalizeName(card.name) === wanted) return card;
    }
  }
  return null;
}

async function fetchEdhrec(path) {
  const isGitHubPages = window.location.hostname.endsWith(".github.io");
  const response = isGitHubPages
    ? await fetch(`https://json.edhrec.com/${path}`, {
        headers: { Accept: "application/json" },
      })
    : await fetch(`/api/edhrec?path=${encodeURIComponent(path)}`);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      payload?.error ??
        `O EDHREC respondeu com erro (${response.status}).${
          isGitHubPages
            ? " O GitHub Pages não pode executar o servidor de encaminhamento local."
            : ""
        }`,
    );
  }
  if (!payload || typeof payload !== "object") {
    throw new Error("A resposta do EDHREC não contém dados válidos.");
  }
  if (payload.redirect) {
    throw new Error("O EDHREC redirecionou esta consulta. Confira o nome do comandante ou a combinação de cores.");
  }
  return payload;
}

async function mapWithConcurrency(items, concurrency, callback) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await callback(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function getColorCount(cardData, colorSlug) {
  const links = cardData?.panels?.colorlinks ?? [];
  const link = links.find((item) => item.slug === colorSlug);
  return Number.isFinite(link?.count) ? link.count : null;
}

function getColorDeckTotal(colorPage, colorSlug) {
  const expectedUrl = `/top/${colorSlug}`;
  for (const group of colorPage?.related_info ?? []) {
    const item = (group.items ?? []).find((entry) => entry.url?.replace(/\/$/, "") === expectedUrl);
    if (Number.isFinite(item?.count)) return item.count;
  }
  return null;
}

function getCardStats(cardData) {
  return cardData?.container?.json_dict?.card ?? null;
}

function formatNumber(value) {
  return new Intl.NumberFormat("pt-BR").format(value);
}

function formatRate(used, available) {
  if (!Number.isFinite(used) || !Number.isFinite(available) || available <= 0) return null;
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format((used / available) * 100)}%`;
}

function getInclusionPercent(used, available) {
  if (!Number.isFinite(used) || !Number.isFinite(available) || available <= 0) return null;
  return (used / available) * 100;
}

function makeMetric(
  primary,
  secondary,
  unavailableLabel = "Sem dado",
  unavailableTitle = "",
  secondaryTitle = "",
) {
  const cell = document.createElement("td");
  const container = document.createElement("div");
  if (primary === null || primary === undefined) {
    cell.className = "metric-unavailable";
    cell.textContent = unavailableLabel;
    if (unavailableTitle) cell.title = unavailableTitle;
    return cell;
  }

  const mainValue = document.createElement("span");
  mainValue.className = "metric-value";
  mainValue.textContent = formatNumber(primary);
  container.append(mainValue);

  if (secondary) {
    const detail = document.createElement("span");
    detail.className = "metric-sub";
    detail.textContent = secondary;
    if (secondaryTitle) detail.title = secondaryTitle;
    container.append(detail);
  }
  cell.append(container);
  return cell;
}

function makeCardCell(card, cardData, fallbackName) {
  const cell = document.createElement("td");
  const link = document.createElement("a");
  const cardInfo = getCardStats(cardData);
  const name = cardInfo?.name ?? fallbackName;
  const slug = cardInfo?.slug ?? toEdhrecSlug(fallbackName);
  link.className = "card-name";
  link.href = `https://edhrec.com/cards/${encodeURIComponent(slug)}`;
  link.target = "_blank";
  link.rel = "noreferrer";

  const image = cardInfo?.image_uris?.[0]?.normal;
  if (image) {
    const imageElement = document.createElement("img");
    imageElement.src = image;
    imageElement.alt = "";
    imageElement.loading = "lazy";
    link.append(imageElement);
  }

  const nameElement = document.createElement("span");
  nameElement.textContent = name;
  link.append(nameElement);
  cell.append(link);
  return cell;
}

function getSortValue(row, sortKey) {
  if (sortKey === "commander") return row.commanderView?.num_decks ?? (row.commanderPageLoaded ? 0 : null);
  if (sortKey === "color") return row.colorView?.num_decks ?? row.colorCount ?? null;
  if (sortKey === "overall") return row.stats?.num_decks ?? null;
  return null;
}

function renderSortedResults() {
  const rows = displayedRows
    .map((row, index) => ({ row, index, value: getSortValue(row, currentSortKey) }))
    .sort((left, right) => {
      const leftMissing = !Number.isFinite(left.value);
      const rightMissing = !Number.isFinite(right.value);
      if (leftMissing || rightMissing) {
        if (leftMissing && rightMissing) return left.index - right.index;
        return leftMissing ? 1 : -1;
      }

      const difference = left.value - right.value;
      if (difference === 0) return left.index - right.index;
      return currentSortDirection === "asc" ? difference : -difference;
    });

  resultsBody.replaceChildren();
  for (const { row } of rows) {
    const tableRow = document.createElement("tr");
    tableRow.append(makeCardCell(row.card, row.data, row.name));

    const commanderView = row.commanderView;
    const commanderRate = formatRate(commanderView?.num_decks, commanderView?.potential_decks);
    const commanderSecondary = commanderView
      ? `${commanderRate ?? "—"} de ${formatNumber(commanderView.potential_decks)} decks`
      : null;
    const commanderUnavailableLabel = row.commanderPageLoaded ? "Não listado" : "Sem dado";
    const commanderUnavailableTitle = row.commanderPageLoaded
      ? "A carta não aparece nas listas de recomendações retornadas para este comandante; isso não significa zero decks."
      : "";
    const commanderCell = makeMetric(
      commanderView?.num_decks,
      commanderSecondary,
      commanderUnavailableLabel,
      commanderUnavailableTitle,
      EDHREC_INCLUSION_TOOLTIP,
    );
    const commanderInclusion = getInclusionPercent(
      commanderView?.num_decks,
      commanderView?.potential_decks,
    );
    if (commanderInclusion !== null && commanderInclusion > inclusionCutoffPercent) {
      commanderCell.classList.add("metric-over-cutoff");
    }
    tableRow.append(commanderCell);

    const colorCount = row.colorView?.num_decks ?? row.colorCount;
    const colorSecondary = colorViewSecondary(displayedColorDeckTotal, colorCount);
    const colorCell = makeMetric(
      colorCount,
      colorSecondary,
      "Sem dado",
      "",
      COLOR_INCLUSION_TOOLTIP,
    );
    const colorInclusion = getInclusionPercent(colorCount, displayedColorDeckTotal);
    if (colorInclusion !== null && colorInclusion > inclusionCutoffPercent) {
      colorCell.classList.add("metric-over-cutoff");
    }
    tableRow.append(colorCell);

    const overallRate = formatRate(row.stats?.num_decks, row.stats?.potential_decks);
    const overallCell = makeMetric(
      row.stats?.num_decks,
      row.stats ? `${overallRate ?? "—"} de ${formatNumber(row.stats.potential_decks)} decks` : null,
      "Sem dado",
      "",
      EDHREC_INCLUSION_TOOLTIP,
    );
    const overallInclusion = getInclusionPercent(row.stats?.num_decks, row.stats?.potential_decks);
    if (overallInclusion !== null && overallInclusion > inclusionCutoffPercent) {
      overallCell.classList.add("metric-over-cutoff");
    }
    if (commanderCell.classList.contains("metric-over-cutoff")
      || colorCell.classList.contains("metric-over-cutoff")
      || overallCell.classList.contains("metric-over-cutoff")) {
      tableRow.classList.add("over-cutoff");
    }
    tableRow.append(overallCell);
    resultsBody.append(tableRow);
  }
}

function updateSortIndicators() {
  for (const button of sortButtons) {
    const active = button.dataset.sortKey === currentSortKey;
    const header = button.closest("th");
    header.setAttribute(
      "aria-sort",
      active ? (currentSortDirection === "asc" ? "ascending" : "descending") : "none",
    );
    button.querySelector(".sort-indicator").textContent = active
      ? (currentSortDirection === "asc" ? "↑" : "↓")
      : "↕";
  }
}

function handleSortClick(sortKey) {
  if (sortKey === currentSortKey) {
    currentSortDirection = currentSortDirection === "asc" ? "desc" : "asc";
  } else {
    currentSortKey = sortKey;
    currentSortDirection = "desc";
  }
  updateSortIndicators();
  renderSortedResults();
}

function displayResults(rows, commanderName, colorName, colorDeckTotal, errors, cutoffPercent) {
  displayedRows = rows;
  displayedColorDeckTotal = colorDeckTotal;
  inclusionCutoffPercent = cutoffPercent;
  currentSortKey = "overall";
  currentSortDirection = "desc";
  updateSortIndicators();
  renderSortedResults();

  const markedCount = [...resultsBody.children]
    .filter((row) => row.classList.contains("over-cutoff"))
    .length;
  const passedCount = rows.length - markedCount;
  const passedRate = formatRate(passedCount, rows.length) ?? "—";
  const cutoffSummary =
    `${passedRate} das cartas analisadas passaram no corte (${formatNumber(passedCount)} de ${formatNumber(rows.length)} sem marcação).`;
  resultsSummary.textContent = `${rows.length} ${rows.length === 1 ? "carta" : "cartas"} · ${commanderName} · ${colorName}`;
  statusMessage.classList.toggle("error", errors.length > 0);
  statusMessage.textContent = errors.length
    ? `${errors.join(" ")} ${cutoffSummary}`
    : cutoffSummary;
  resultsSection.hidden = false;
}

function colorViewSecondary(colorDeckTotal, count) {
  if (count === null || count === undefined) return null;
  if (!Number.isFinite(colorDeckTotal) || colorDeckTotal <= 0) return "total da combinação indisponível";
  return `${formatRate(count, colorDeckTotal) ?? "—"} de ${formatNumber(colorDeckTotal)} decks`;
}

async function analyzeCards(names, commanderName, colorSlug, colorName, cutoffPercent) {
  const errors = [];
  let commanderPage = null;
  let colorPage = null;

  const [commanderResult, colorResult] = await Promise.allSettled([
    fetchEdhrec(`pages/commanders/${toEdhrecSlug(commanderName)}.json`),
    fetchEdhrec(`pages/top/${colorSlug}.json`),
  ]);
  if (commanderResult.status === "fulfilled") {
    commanderPage = commanderResult.value;
  } else {
    errors.push(`Não foi possível carregar os dados do comandante “${commanderName}”.`);
  }
  if (colorResult.status === "fulfilled") {
    colorPage = colorResult.value;
  } else {
    errors.push(`Não foi possível carregar os dados de ${colorName}.`);
  }

  const rows = await mapWithConcurrency(names, REQUEST_CONCURRENCY, async (name) => {
    const commanderViewFromInput = commanderPage ? findCardView(commanderPage, name) : null;
    const colorViewFromInput = colorPage ? findCardView(colorPage, name) : null;
    try {
      const data = await fetchEdhrec(`pages/cards/${toEdhrecSlug(name)}.json`);
      const stats = getCardStats(data);
      if (!stats?.name) throw new Error("A API não encontrou esta carta.");
      return {
        name,
        data,
        stats,
        commanderView: (commanderPage ? findCardView(commanderPage, stats.name) : null) ?? commanderViewFromInput,
        colorView: (colorPage ? findCardView(colorPage, stats.name) : null) ?? colorViewFromInput,
        colorCount: getColorCount(data, colorSlug),
        commanderPageLoaded: Boolean(commanderPage),
      };
    } catch (error) {
      errors.push(`“${name}”: ${error instanceof Error ? error.message : "falha ao consultar"}`);
      return {
        name,
        data: null,
        stats: null,
        commanderView: commanderViewFromInput,
        colorView: colorViewFromInput,
        colorCount: null,
        commanderPageLoaded: Boolean(commanderPage),
      };
    }
  });

  displayResults(
    rows,
    commanderName,
    colorName,
    getColorDeckTotal(colorPage, colorSlug),
    errors,
    cutoffPercent,
  );
}

function updateListCount() {
  const count = parseCardList(cardListInput.value).length;
  listCount.textContent = `${count} ${count === 1 ? "carta" : "cartas"} adicionada${count === 1 ? "" : "s"}`;
  listCount.classList.toggle("metric-unavailable", count > MAX_CARDS);
}

function closeCommanderSuggestions() {
  commanderSuggestions.hidden = true;
  commanderInput.setAttribute("aria-expanded", "false");
  commanderInput.removeAttribute("aria-activedescendant");
  activeCommanderSuggestion = -1;
  visibleCommanderSuggestions = [];
}

function setCommanderSearchMessage(message, isError = false) {
  commanderSearchMessage.textContent = message;
  commanderSearchMessage.hidden = !message;
  commanderSearchMessage.classList.toggle("error", isError);
}

function setActiveCommanderSuggestion(index) {
  const options = [...commanderSuggestions.querySelectorAll('[role="option"]')];
  if (options.length === 0) return;

  activeCommanderSuggestion = (index + options.length) % options.length;
  options.forEach((option, optionIndex) => {
    const isActive = optionIndex === activeCommanderSuggestion;
    option.setAttribute("aria-selected", String(isActive));
    if (isActive) {
      commanderInput.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    }
  });
}

function applyCommanderColorIdentity(colorIdentity) {
  if (!Array.isArray(colorIdentity)) return false;
  const colorKey = ["W", "U", "B", "R", "G"]
    .filter((color) => colorIdentity.includes(color))
    .join("");
  const colorSlug = COLOR_IDENTITY_SLUGS.get(colorKey);
  if (!colorSlug) return false;
  colorInput.value = colorSlug;
  return true;
}

function selectCommanderSuggestion(commander) {
  commanderInput.value = commander.name;
  const identityApplied = applyCommanderColorIdentity(commander.colorIdentity);
  const colorName = colorInput.selectedOptions[0]?.textContent;
  commanderSearchStatus.textContent = identityApplied
    ? `${commander.name} selecionado. Identidade de cores definida como ${colorName}.`
    : `${commander.name} selecionado.`;
  closeCommanderSuggestions();
}

function showCommanderSuggestions(suggestions) {
  commanderSuggestions.replaceChildren();
  activeCommanderSuggestion = -1;
  visibleCommanderSuggestions = suggestions.slice(0, MAX_COMMANDER_SUGGESTIONS);

  for (const [index, commander] of visibleCommanderSuggestions.entries()) {
    const option = document.createElement("li");
    option.id = `commander-suggestion-${index}`;
    option.className = "commander-suggestion";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    option.textContent = commander.name;
    option.addEventListener("mouseenter", () => setActiveCommanderSuggestion(index));
    option.addEventListener("mousedown", (event) => event.preventDefault());
    option.addEventListener("click", () => selectCommanderSuggestion(commander));
    commanderSuggestions.append(option);
  }

  const exactMatch = visibleCommanderSuggestions.find((commander) => (
    normalizeName(commander.name) === normalizeName(commanderInput.value.trim())
  ));
  const identityApplied = exactMatch && applyCommanderColorIdentity(exactMatch.colorIdentity);

  commanderSuggestions.hidden = visibleCommanderSuggestions.length === 0;
  commanderInput.setAttribute("aria-expanded", String(visibleCommanderSuggestions.length > 0));
  commanderSearchStatus.textContent = identityApplied
    ? `${exactMatch.name} encontrado. Identidade de cores definida como ${colorInput.selectedOptions[0]?.textContent}.`
    : visibleCommanderSuggestions.length
      ? `${visibleCommanderSuggestions.length} sugestões de comandante disponíveis.`
    : "Nenhum comandante encontrado.";
  setCommanderSearchMessage(visibleCommanderSuggestions.length ? "" : "Nenhum comandante encontrado.");
}

async function searchCommanders(query, sequence) {
  const controller = new AbortController();
  commanderSearchController = controller;
  commanderSearchStatus.textContent = "Buscando comandantes…";

  try {
    const isGitHubPages = window.location.hostname.endsWith(".github.io");
    let payload;
    if (isGitHubPages) {
      const normalizedQuery = normalizeName(query);
      const searchPrefix = normalizedQuery.replaceAll("-", "[^a-z0-9]*");
      const searchUrl = new URL("https://api.scryfall.com/cards/search");
      searchUrl.searchParams.set("q", `is:commander name:/^${searchPrefix}/`);
      searchUrl.searchParams.set("order", "name");
      searchUrl.searchParams.set("unique", "cards");
      const response = await fetch(searchUrl, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
        },
      });
      payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.details ?? `A busca respondeu com erro (${response.status}).`);
      }
      const suggestions = (payload?.data ?? [])
        .map((card) => card.name)
        .filter((name) => typeof name === "string")
        .filter((name) => normalizeName(name).startsWith(normalizedQuery))
        .slice(0, 8)
        .map((name) => {
          const card = payload.data.find((item) => item.name === name);
          return {
            name,
            colorIdentity: Array.isArray(card?.color_identity) ? card.color_identity : null,
          };
        });
      payload = { suggestions };
    } else {
      const response = await fetch(`/api/commanders?query=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      });
      payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error ?? `A busca respondeu com erro (${response.status}).`);
      }
    }
    if (sequence !== commanderSearchSequence) return;
    showCommanderSuggestions(payload?.suggestions ?? []);
  } catch (error) {
    if (controller.signal.aborted || sequence !== commanderSearchSequence) return;
    closeCommanderSuggestions();
    const message = error instanceof Error
      ? `Não foi possível buscar comandantes: ${error.message}`
      : "Não foi possível buscar comandantes.";
    commanderSearchStatus.textContent = message;
    setCommanderSearchMessage(message, true);
  }
}

function handleCommanderInput() {
  window.clearTimeout(commanderSearchTimer);
  commanderSearchController?.abort();
  const sequence = ++commanderSearchSequence;
  commanderSuggestions.replaceChildren();
  closeCommanderSuggestions();

  const query = commanderInput.value.trim();
  if (query.length < MIN_COMMANDER_QUERY_LENGTH) {
    const message = query ? "Digite mais uma letra para buscar." : "";
    commanderSearchStatus.textContent = message;
    setCommanderSearchMessage(message);
    return;
  }

  commanderSearchStatus.textContent = "Buscando comandantes…";
  setCommanderSearchMessage("Buscando comandantes…");
  commanderSearchTimer = window.setTimeout(
    () => searchCommanders(query, sequence),
    COMMANDER_SEARCH_DELAY,
  );
}

commanderInput.addEventListener("input", handleCommanderInput);
commanderInput.addEventListener("keydown", (event) => {
  const hasSuggestions = !commanderSuggestions.hidden;
  if (event.key === "ArrowDown" && hasSuggestions) {
    event.preventDefault();
    setActiveCommanderSuggestion(activeCommanderSuggestion + 1);
  } else if (event.key === "ArrowUp" && hasSuggestions) {
    event.preventDefault();
    setActiveCommanderSuggestion(activeCommanderSuggestion - 1);
  } else if (event.key === "Enter" && hasSuggestions && activeCommanderSuggestion >= 0) {
    event.preventDefault();
    const commander = visibleCommanderSuggestions[activeCommanderSuggestion];
    if (commander) selectCommanderSuggestion(commander);
  } else if (event.key === "Escape" && hasSuggestions) {
    closeCommanderSuggestions();
  }
});
commanderInput.addEventListener("blur", closeCommanderSuggestions);

sortButtons.forEach((button) => {
  button.addEventListener("click", () => handleSortClick(button.dataset.sortKey));
});
updateSortIndicators();

cardListInput.addEventListener("input", updateListCount);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const names = parseCardList(cardListInput.value);
  const commanderName = commanderInput.value.trim();
  const colorSlug = colorInput.value;
  const colorName = colorInput.selectedOptions[0]?.textContent ?? colorSlug;
  const cutoffValue = inclusionCutoffInput.value.trim();
  const cutoffPercent = cutoffValue ? Number(cutoffValue) : NaN;

  if (names.length === 0) {
    statusMessage.classList.add("error");
    statusMessage.textContent = "Adicione pelo menos uma carta que não seja um terreno básico.";
    resultsSection.hidden = false;
    statusMessage.hidden = false;
    return;
  }
  if (!Number.isFinite(cutoffPercent) || cutoffPercent < 0 || cutoffPercent > 100) {
    statusMessage.classList.add("error");
    statusMessage.textContent = "Informe uma porcentagem de corte entre 0 e 100.";
    resultsSection.hidden = false;
    statusMessage.hidden = false;
    return;
  }
  if (names.length > MAX_CARDS) {
    statusMessage.classList.add("error");
    statusMessage.textContent = `A lista pode ter no máximo ${MAX_CARDS} cartas únicas.`;
    resultsSection.hidden = false;
    statusMessage.hidden = false;
    return;
  }

  analyzeButton.disabled = true;
  analyzeButton.querySelector("span").textContent = "Consultando EDHREC…";
  resultsSection.hidden = false;
  statusMessage.hidden = false;
  statusMessage.classList.remove("error");
  statusMessage.textContent = "Buscando os dados das cartas e dos contextos selecionados…";
  resultsBody.replaceChildren();

  try {
    await analyzeCards(names, commanderName, colorSlug, colorName, cutoffPercent);
  } catch (error) {
    statusMessage.classList.add("error");
    statusMessage.textContent = error instanceof Error ? error.message : "A análise falhou.";
  } finally {
    analyzeButton.disabled = false;
    analyzeButton.querySelector("span").textContent = "Analisar cartas";
  }
});

updateListCount();
