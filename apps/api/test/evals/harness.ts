import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createTestDatabase } from "../db.js";
import { loopbackApi } from "../../src/mcp/mcp.controller.js";
import { createServer, type DiaryApi } from "../../src/mcp/tools.js";
import { startApp, type TestApp } from "../app.js";
import { setupProfiles } from "../diary-helpers.js";

let cleanupFailed = false;

export async function withEvalDatabase<T>(run: (app: TestApp, database: string) => Promise<T>) {
  if (cleanupFailed) throw new Error("A previous evaluation database could not be removed");
  const { database, pool, drop } = await createTestDatabase("eval");
  try {
    const app = await startApp({ pool });
    try {
      return await run(app, database);
    } finally {
      await app.close();
    }
  } finally {
    await drop().catch((error: unknown) => {
      cleanupFailed = true;
      throw error;
    });
  }
}

export async function withEvalClient<T>(
  app: TestApp,
  token: string,
  run: (client: Client) => Promise<T>,
  wrap: (api: DiaryApi) => DiaryApi = (api) => api,
) {
  const [transport, peer] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "food-diary-offline", version: "1" });
  const server = createServer(
    wrap(loopbackApi(`${app.url}/api/v1`, token)),
    `${app.issuer}/.well-known/oauth-protected-resource/mcp`,
  );
  try {
    await server.connect(peer);
    await client.connect(transport);
    return await run(client);
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}

export async function withEvalProfiles<T>(
  run: (app: TestApp, profiles: Awaited<ReturnType<typeof setupProfiles>>) => Promise<T>,
) {
  return withEvalDatabase(async (app) => run(app, await setupProfiles(app, ["A", "B", "C"])));
}
