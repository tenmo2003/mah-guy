/** Makes the page's own data requests fail or never finish, to see what people are shown then. */
const MODES = new Set(["fail", "hang"]);
const ERROR_BODY = Buffer.from(JSON.stringify({ error: "The server could not answer" })).toString("base64");

const isRequestMode = (mode) => MODES.has(mode);

async function interceptRequests(page, mode) {
  if (page.interception) {
    page.interception.mode = mode;
    return;
  }
  page.interception = { mode, count: 0 };
  page.on("Fetch.requestPaused", ({ requestId, networkId }) => {
    page.interception.count++;
    if (page.interception.mode === "hang") {
      page.stopWaitingFor(networkId);
      return;
    }
    const responseHeaders = [
      { name: "content-type", value: "application/json" },
      { name: "access-control-allow-origin", value: "*" },
    ];
    page
      .send("Fetch.fulfillRequest", { requestId, responseCode: 500, responseHeaders, body: ERROR_BODY })
      .catch(() => {});
  });
  await page.send("Fetch.enable", { patterns: ["XHR", "Fetch"].map((resourceType) => ({ resourceType })) });
}

module.exports = { interceptRequests, isRequestMode };
