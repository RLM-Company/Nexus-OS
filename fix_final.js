const fs = require("fs");
let app = fs.readFileSync("apps/api/src/app.ts", "utf8");
const lines = app.split("\n");
const insertAfter = lines.findIndex(l => l.includes("httpConnectorTransport?: ConnectorTransport;"));
if (insertAfter >= 0 && !lines.some(l => l.includes("serviceConnections"))) {
  lines.splice(insertAfter + 1, 0, "  serviceConnections?: ServiceConnection[];", "  serviceAccounts?: ServiceAccounts;");
  app = lines.join("\n");
}
if (!app.includes("import type { ServiceConnection }")) {
  app = app.replace("import { registerConnectorRoutes } from \"./connector-routes.js\";",
    "import { registerConnectorRoutes } from \"./connector-routes.js\";\\nimport type { ServiceConnection } from \"./service-integrations.js\";\\nimport type { ServiceAccounts } from \"./integrations/oauth-runtime.js\";");
}
fs.writeFileSync("apps/api/src/app.ts", app, "utf8");
console.log("done");
