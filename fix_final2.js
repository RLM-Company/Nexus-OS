const fs = require("fs");
let app = fs.readFileSync("apps/api/src/app.ts", "utf8");
app = app.replace(
  'import { registerConnectorRoutes } from "./connector-routes.js";',
  'import { registerConnectorRoutes } from "./connector-routes.js";\nimport type { ServiceConnection } from "./service-integrations.js";\nimport type { ServiceAccounts } from "./integrations/oauth-runtime.js";'
);
app = app.replace(
  "  httpConnectorTransport?: ConnectorTransport;",
  "  httpConnectorTransport?: ConnectorTransport;\n  serviceConnections?: ServiceConnection[];\n  serviceAccounts?: ServiceAccounts;"
);
fs.writeFileSync("apps/api/src/app.ts", app, "utf8");
console.log("done");
