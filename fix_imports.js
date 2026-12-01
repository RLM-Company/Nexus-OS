const fs = require("fs");
let app = fs.readFileSync("apps/api/src/app.ts", "utf8");
app = app.replace("import { registerConnectorRoutes } from \"./connector-routes.js\";",
  "import { registerConnectorRoutes } from \"./connector-routes.js\";\\nimport type { ServiceConnection } from \"./service-integrations.js\";\\nimport type { ServiceAccounts } from \"./integrations/oauth-runtime.js\";");
fs.writeFileSync("apps/api/src/app.ts", app, "utf8");
console.log("imports added");
