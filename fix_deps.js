const fs = require("fs");
let app = fs.readFileSync("apps/api/src/app.ts", "utf8");
app = app.replace("  httpConnectorTransport?: ConnectorTransport;",
  "  httpConnectorTransport?: ConnectorTransport;\\n  serviceConnections?: ServiceConnection[];\\n  serviceAccounts?: ServiceAccounts;");
fs.writeFileSync("apps/api/src/app.ts", app, "utf8");
console.log("app.ts updated with serviceConnections/serviceAccounts");
