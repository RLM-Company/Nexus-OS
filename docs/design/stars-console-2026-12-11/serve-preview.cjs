/* Bound to loopback; serves only the three checked-in preview assets. */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
]);
http
  .createServer((request, response) => {
    if (request.url === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    const asset = assets.get(new URL(request.url, "http://localhost").pathname);
    if (!asset || request.method !== "GET") {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "content-type": asset[1],
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' blob:; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    });
    fs.createReadStream(path.join(__dirname, "preview", asset[0])).pipe(response);
  })
  .listen(4173, "127.0.0.1", () => process.stdout.write("Stars preview: http://127.0.0.1:4173/\n"));
