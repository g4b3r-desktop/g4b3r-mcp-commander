import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
let workspace;
let origin;
let server;

async function findPort() {
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`OAuth test server exited with ${server.exitCode}.`);
    try {
      if ((await fetch(`${origin}/health`)).ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("Timed out waiting for OAuth test server.");
}

describe("MCP OAuth HTTP integration", () => {
  before(async () => {
    workspace = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-oauth-"));
    origin = `http://127.0.0.1:${await findPort()}`;
    server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: projectRoot,
      env: {
        ...process.env,
        WORKSPACE_ROOT: workspace,
        HOST: "127.0.0.1",
        PORT: String(new URL(origin).port),
        ACCESS_MODE: "restricted",
        ACCESS_POLICY_FILE: path.join(workspace, "missing-policy.json"),
        MCP_API_TOKEN: "",
        AUTH0_ISSUER: "https://tenant.example.auth0.com/",
        AUTH0_AUDIENCE: "https://mcp.example.com/mcp",
        MCP_PUBLIC_URL: "https://mcp.example.com/mcp",
      },
      stdio: "ignore",
    });
    await waitForHealth();
  });

  after(async () => {
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await once(server, "exit");
    }
    if (workspace) await rm(workspace, { recursive: true, force: true });
  });

  it("publishes resource metadata and challenges unauthenticated MCP calls", async () => {
    const metadataResponse = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(metadataResponse.status, 200);
    assert.deepEqual(await metadataResponse.json(), {
      resource: "https://mcp.example.com/mcp",
      authorization_servers: ["https://tenant.example.auth0.com/"],
      bearer_methods_supported: ["header"],
      resource_signing_alg_values_supported: ["RS256"],
    });

    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 401);
    assert.equal(
      response.headers.get("www-authenticate"),
      'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"',
    );
  });
});
