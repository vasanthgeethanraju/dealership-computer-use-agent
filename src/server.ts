import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

// Both src/server.ts and dist/server.js are one directory below public/.
const publicDirectory = new URL("../public/", import.meta.url);
const routes = new Map([
  ["/", { file: "index.html", contentType: "text/html; charset=utf-8" }],
  ["/index.html", { file: "index.html", contentType: "text/html; charset=utf-8" }],
  ["/styles.css", { file: "styles.css", contentType: "text/css; charset=utf-8" }],
  ["/app.js", { file: "app.js", contentType: "text/javascript; charset=utf-8" }],
]);

async function servePublicFile(request: IncomingMessage, response: ServerResponse) {
  const route = routes.get((request.url ?? "").split("?")[0]);

  if (!route) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found\n");
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, {
      "Content-Type": "text/plain; charset=utf-8",
      Allow: "GET, HEAD",
    });
    response.end("Method not allowed\n");
    return;
  }

  try {
    const content = await readFile(new URL(route.file, publicDirectory));
    response.writeHead(200, {
      "Content-Type": route.contentType,
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : content);
  } catch {
    response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Unable to load public file\n");
  }
}

export function createDemoServer() {
  return createServer(servePublicFile);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createDemoServer().listen(3000, "127.0.0.1", () => {
    console.log("AutoService DMS is running at http://127.0.0.1:3000");
  });
}
