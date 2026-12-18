import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const port = Number(process.env.PORT ?? 3000);
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(value));
}

function normalizeSearchText(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function handleApiRequest(url, response) {
  const apiPath = url.searchParams.get("path") ?? "";
  if (!/^pages\/(?:cards|commanders|top)\/[a-z0-9-]+\.json$/.test(apiPath)) {
    sendJson(response, 400, { error: "Caminho EDHREC inválido." });
    return;
  }

  try {
    const upstream = await fetch(`https://json.edhrec.com/${apiPath}`, {
      headers: { Accept: "application/json", Referer: "https://edhrec.com/" },
      signal: AbortSignal.timeout(15000),
    });
    const body = await upstream.text();
    response.writeHead(upstream.status, {
      "Cache-Control": "public, max-age=300",
      "Content-Type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
    });
    response.end(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha desconhecida";
    sendJson(response, 502, { error: `Não foi possível consultar o EDHREC: ${message}` });
  }
}

async function handleCommanderSearch(url, response) {
  const query = (url.searchParams.get("query") ?? "").trim();
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length < 2) {
    sendJson(response, 200, { suggestions: [] });
    return;
  }
  if (query.length > 80) {
    sendJson(response, 400, { error: "A busca pode ter no máximo 80 caracteres." });
    return;
  }

  const searchUrl = new URL("https://api.scryfall.com/cards/search");
  const searchPrefix = normalizedQuery.split(" ").filter(Boolean).join("[^a-z0-9]*");
  searchUrl.searchParams.set("q", `is:commander name:/^${searchPrefix}/`);
  searchUrl.searchParams.set("order", "name");
  searchUrl.searchParams.set("unique", "cards");

  try {
    const upstream = await fetch(searchUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent": "DeckScope/1.0 (local commander suggestions)",
      },
      signal: AbortSignal.timeout(10000),
    });
    const payload = await upstream.json().catch(() => null);
    if (upstream.status === 404 && payload?.object === "error") {
      sendJson(response, 200, { suggestions: [] });
      return;
    }
    if (!upstream.ok) {
      const message = payload?.details ?? `Scryfall respondeu com erro (${upstream.status}).`;
      sendJson(response, 502, { error: message });
      return;
    }

    const suggestions = (payload?.data ?? [])
      .map((card) => card.name)
      .filter((name) => typeof name === "string")
      .filter((name) => normalizeSearchText(name).startsWith(normalizedQuery))
      .slice(0, 8)
      .map((name) => {
        const card = payload.data.find((item) => item.name === name);
        return {
          name,
          colorIdentity: Array.isArray(card?.color_identity) ? card.color_identity : null,
        };
      });
    sendJson(response, 200, { suggestions });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha desconhecida";
    sendJson(response, 502, { error: `Não foi possível buscar comandantes: ${message}` });
  }
}

async function handleStaticRequest(pathname, response) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400).end("Caminho inválido.");
    return;
  }

  const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const filePath = resolve(root, relativePath);
  if (!filePath.startsWith(`${root}${sep}`)) {
    response.writeHead(403).end("Acesso negado.");
    return;
  }

  try {
    const contents = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": mimeTypes[extname(filePath)] ?? "application/octet-stream",
    });
    response.end(contents);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EISDIR") {
      response.writeHead(404).end("Arquivo não encontrado.");
      return;
    }
    const message = error instanceof Error ? error.message : "Falha desconhecida";
    response.writeHead(500).end(`Erro ao servir arquivo: ${message}`);
  }
}

createServer(async (request, response) => {
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end("Método não permitido.");
    return;
  }

  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname === "/api/commanders") {
    await handleCommanderSearch(url, response);
    return;
  }
  if (url.pathname === "/api/edhrec") {
    await handleApiRequest(url, response);
    return;
  }
  await handleStaticRequest(url.pathname, response);
}).listen(port, () => {
  console.log(`Aplicação disponível em http://localhost:${port}`);
});
