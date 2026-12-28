/** Serves a built page from disk, so module scripts and absolute asset paths work as they do when deployed. */
const fs = require("fs");
const http = require("http");
const path = require("path");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

function resolveInside(root, requestPath) {
  const file = path.resolve(root, `.${path.posix.normalize(decodeURIComponent(requestPath))}`);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

function pageFor(file) {
  return [path.join(file, "index.html"), `${file}.html`].find(isFile) ?? null;
}

async function serveFolder(folder, startPage) {
  const root = path.resolve(folder);
  const server = http.createServer((request, response) => {
    const { pathname, search } = new URL(`http://localhost${request.url}`);
    let file;
    try {
      file = resolveInside(root, pathname);
      if (file) isFile(file);
    } catch {
      file = null;
    }
    const isAsset = Boolean(file) && isFile(file);
    const page = file && file !== root && !isAsset ? pageFor(file) : null;
    if (!isAsset && !page && path.extname(pathname)) {
      response.writeHead(404).end();
      return;
    }
    if (page?.startsWith(file + path.sep) && !pathname.endsWith("/")) {
      const relative = `./${encodeURIComponent(path.basename(file))}/${search}`;
      response.writeHead(302, { location: relative }).end();
      return;
    }
    const served = isAsset ? file : (page ?? path.join(root, startPage));
    const type = TYPES[path.extname(served).toLowerCase()] ?? "application/octet-stream";
    fs.createReadStream(served)
      .on("open", () => response.writeHead(200, { "content-type": type }))
      .on("error", () => (response.headersSent ? response.destroy() : response.writeHead(404).end()))
      .pipe(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () => new Promise((resolve) => server.close(resolve).closeAllConnections());
  return { origin: `http://127.0.0.1:${server.address().port}`, close };
}

module.exports = { serveFolder };
