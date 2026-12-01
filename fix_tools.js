const fs = require("fs");
let app = fs.readFileSync("apps/api/src/app.ts", "utf8");
app = app.replace("import type { ServiceAccounts } from \"./integrations/oauth-runtime.js\";",
  "import type { ServiceAccounts } from \"./integrations/oauth-runtime.js\";\\nimport type { ServiceToolAccess } from \"./integrations/chat-tools.js\";");
app = app.replace("serviceToolsCreated?: (tools: string[]) => void;",
  "serviceToolsCreated?: ServiceToolAccess;");
fs.writeFileSync("apps/api/src/app.ts", app, "utf8");
console.log("done");
