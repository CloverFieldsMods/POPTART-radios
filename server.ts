import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPopStudioServer } from "./server/app.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  const { port } = await createPopStudioServer({
    port: PORT,
    host: "0.0.0.0",
    distDir: path.resolve(__dirname, "dist"),
    enableViteDev: process.env.NODE_ENV !== "production",
  });
  console.log(`POP Studio server listening on http://localhost:${port}`);
}

startServer();
