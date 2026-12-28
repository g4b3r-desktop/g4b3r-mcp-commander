import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const token = "integration-test-token-0123456789abcdef";
let root;
let outside;
let port;
let baseUrl;
let child;
let requestId = 0;

async function getFreePort() {
  const probe = net.createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitForServer(serverProcess = child, serverUrl = baseUrl) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error(`Servidor encerrou antes de iniciar (código ${serverProcess.exitCode}).`);
    try {
      const response = await fetch(`${serverUrl}/health`);
      if (response.ok) return;
    } catch {
      // Aguarda o servidor abrir a porta.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Tempo esgotado aguardando o servidor MCP iniciar.");
}

function parseJsonResponse(contentType, body) {
  if (contentType.includes("text/event-stream")) {
    const data = body.split("\n").find((line) => line.startsWith("data: "));
    if (!data) throw new Error(`Resposta SSE sem evento data: ${body}`);
    return JSON.parse(data.slice(6));
  }
  return body ? JSON.parse(body) : undefined;
}

async function rpc(method, params = {}, { authenticated = true, url = baseUrl } = {}) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (authenticated) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${url}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
  });
  const body = await response.text();
  return { response, result: parseJsonResponse(response.headers.get("content-type") ?? "", body) };
}

async function callTool(name, args = {}, options = {}) {
  const { response, result } = await rpc("tools/call", { name, arguments: args }, options);
  assert.equal(response.status, 200, `tools/call ${name}: ${JSON.stringify(result)}`);
  return result.result;
}

function toolText(result) {
  return result.content?.[0]?.text ?? "";
}

async function startIsolatedServer({ workspace, mode, processEnabled, policy, tokenValue = "", extraEnv = {} }) {
  const policyPath = path.join(path.dirname(workspace), "policy.json");
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  await writeFile(policyPath, JSON.stringify(policy), "utf8");
  const serverProcess = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      WORKSPACE_ROOT: workspace,
      HOST: "127.0.0.1",
      PORT: String(port),
      MCP_API_TOKEN: tokenValue,
      ACCESS_MODE: mode,
      ACCESS_POLICY_FILE: policyPath,
      ENABLE_PROCESS_TOOLS: String(processEnabled),
      ...extraEnv,
    },
    stdio: "ignore",
  });
  await waitForServer(serverProcess, url);
  const { response, result } = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "mode-tests", version: "1.0.0" },
  }, { authenticated: false, url });
  assert.equal(response.status, 200, JSON.stringify(result));
  return { process: serverProcess, url };
}

async function stopIsolatedServer(serverProcess) {
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill("SIGTERM");
    await Promise.race([once(serverProcess, "exit"), new Promise((resolve) => setTimeout(resolve, 2_000))]);
  }
}

describe("servidor MCP", () => {
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-root-"));
    outside = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-outside-"));
    await writeFile(path.join(outside, "secret.txt"), "conteúdo externo", "utf8");
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        WORKSPACE_ROOT: root,
        HOST: "127.0.0.1",
        PORT: String(port),
        MCP_API_TOKEN: token,
        ACCESS_MODE: "restricted",
        ACCESS_POLICY_FILE: path.resolve("./access-policy.json"),
        ENABLE_PROCESS_TOOLS: "false",
      },
      stdio: "ignore",
    });
    await waitForServer();
    const { response, result } = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "integration-tests", version: "1.0.0" },
    });
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.result.serverInfo.name, "desktop-commander-local");
  });

  after(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 2_000))]);
    }
    if (root) await rm(root, { recursive: true, force: true });
    if (outside) await rm(outside, { recursive: true, force: true });
  });

  it("exige autenticação Bearer no endpoint MCP", async () => {
    const { response } = await rpc("tools/list", {}, { authenticated: false });
    assert.equal(response.status, 401);
  });

  it("envia keepalive rapidamente ao abrir o stream SSE", async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    let reader;
    try {
      const response = await fetch(`${baseUrl}/mcp`, {
        headers: {
          accept: "text/event-stream",
          authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
      reader = response.body.getReader();
      const { value } = await reader.read();
      assert.match(new TextDecoder().decode(value), /: keepalive/);
    } finally {
      clearTimeout(timeout);
      await reader?.cancel();
    }
  });

  it("aceita chamadas sem autenticação para uso atrás do Secure MCP Tunnel", async () => {
    const tunnelRoot = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-tunnel-"));
    const tunnelPort = await getFreePort();
    const tunnelUrl = `http://127.0.0.1:${tunnelPort}`;
    const tunnelServer = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        WORKSPACE_ROOT: tunnelRoot,
        HOST: "127.0.0.1",
        PORT: String(tunnelPort),
        MCP_API_TOKEN: "",
        ACCESS_MODE: "restricted",
        ACCESS_POLICY_FILE: path.resolve("./access-policy.json"),
        ENABLE_PROCESS_TOOLS: "false",
      },
      stdio: "ignore",
    });
    try {
      await waitForServer(tunnelServer, tunnelUrl);
      const { response } = await rpc("tools/list", {}, { authenticated: false, url: tunnelUrl });
      assert.equal(response.status, 200);
    } finally {
      if (tunnelServer.exitCode === null) {
        tunnelServer.kill("SIGTERM");
        await Promise.race([once(tunnelServer, "exit"), new Promise((resolve) => setTimeout(resolve, 2_000))]);
      }
      await rm(tunnelRoot, { recursive: true, force: true });
    }
  });

  it("publica as ferramentas de arquivos, mantendo processos desativados", async () => {
    const { response, result } = await rpc("tools/list");
    assert.equal(response.status, 200);
    const names = result.result.tools.map((tool) => tool.name);
    assert.deepEqual(names.sort(), [
      "begin_binary_write",
      "cancel_binary_write",
      "capture_screenshot",
      "close_vnc_session",
      "create_directory",
      "create_snapshot",
      "create_vnc_session",
      "delete_file",
      "edit_block",
      "get_file_info",
      "list_directory",
      "list_history",
      "list_vnc_sessions",
      "move_file",
      "read_file",
      "restore_snapshot",
      "search_file_contents",
      "search_files",
      "write_binary_chunk",
      "write_binary_file",
      "write_file",
    ]);
  });

  it("traz a janela escolhida para frente e retorna somente sua captura", async () => {
    const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-screenshot-"));
    const workspace = path.join(temporaryRoot, "workspace");
    const bin = path.join(temporaryRoot, "bin");
    const captureLog = path.join(temporaryRoot, "capture.log");
    await mkdir(workspace);
    await mkdir(bin);
    await writeFile(path.join(bin, "wmctrl"), [
      "#!/bin/sh",
      'printf "wmctrl:%s\\n" "$*" >> "$CAPTURE_TEST_LOG"',
      'if [ "$1" = "-l" ]; then printf "0x001  0 host Target app\\n0x002  0 host Covering app\\n"; fi',
      "",
    ].join("\n"), { mode: 0o755 });
    await writeFile(path.join(bin, "scrot"), [
      "#!/bin/sh",
      'printf "scrot:%s\\n" "$*" >> "$CAPTURE_TEST_LOG"',
      `printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4D8AAAAASUVORK5CYII=' | base64 -d > "$2"`,
      "",
    ].join("\n"), { mode: 0o755 });
    const isolated = await startIsolatedServer({
      workspace,
      mode: "restricted",
      processEnabled: false,
      policy: { allowedPaths: [workspace] },
      extraEnv: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        CAPTURE_TEST_LOG: captureLog,
      },
    });
    try {
      const result = await callTool("capture_screenshot", { window_title: "Target app" }, { url: isolated.url });
      assert.equal(result.isError, undefined);
      assert.equal(result.content[1].type, "image");
      assert.equal(result.content[1].mimeType, "image/png");
      assert.match(result.content[1].data, /^iVBOR/);
      const commands = await readFile(captureLog, "utf8");
      assert.match(commands, /wmctrl:-ia 0x001/);
      assert.match(commands, /scrot:--focused .+\.png/);
    } finally {
      await stopIsolatedServer(isolated.process);
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  it("cria, lê, edita, busca, move e exclui arquivos", async () => {
    const created = await callTool("write_file", { path: "docs/note.txt", content: "olá mundo" });
    assert.equal(created.isError, undefined);
    assert.equal(await readFile(path.join(root, "docs/note.txt"), "utf8"), "olá mundo");

    const read = await callTool("read_file", { path: "docs/note.txt", offset: 5, length: 5 });
    assert.equal(toolText(read), "mundo");

    const edited = await callTool("edit_block", { path: "docs/note.txt", old_text: "mundo", new_text: "MCP" });
    assert.equal(edited.isError, undefined);
    assert.equal(await readFile(path.join(root, "docs/note.txt"), "utf8"), "olá MCP");

    const matches = await callTool("search_files", { query: "note" });
    assert.deepEqual(JSON.parse(toolText(matches)), ["docs/note.txt"]);

    const moved = await callTool("move_file", { source: "docs/note.txt", destination: "archive/note.txt" });
    assert.equal(moved.isError, undefined);
    assert.equal(await readFile(path.join(root, "archive/note.txt"), "utf8"), "olá MCP");

    const deleted = await callTool("delete_file", { path: "archive/note.txt" });
    assert.equal(deleted.isError, undefined);
    await assert.rejects(readFile(path.join(root, "archive/note.txt")));
  });

  it("bloqueia caminhos absolutos e relativos que saem da raiz", async () => {
    for (const pathValue of ["../secret.txt", path.join(outside, "secret.txt")]) {
      const result = await callTool("read_file", { path: pathValue });
      assert.equal(result.isError, true);
      assert.match(toolText(result), /fora das pastas permitidas/);
    }
  });

  it("bloqueia links simbólicos que apontam para fora da raiz", async () => {
    await symlink(path.join(outside, "secret.txt"), path.join(root, "external-link.txt"));
    const result = await callTool("read_file", { path: "external-link.txt" });
    assert.equal(result.isError, true);
    assert.match(toolText(result), /link simbólico/);
  });

  it("recusa substituir blocos de texto ambíguos", async () => {
    await mkdir(path.join(root, "ambiguous"), { recursive: true });
    await writeFile(path.join(root, "ambiguous", "file.txt"), "eco eco", "utf8");
    const result = await callTool("edit_block", { path: "ambiguous/file.txt", old_text: "eco", new_text: "novo" });
    assert.equal(result.isError, true);
    assert.match(toolText(result), /mais de uma vez/);
  });

  it("no modo restrito, executa apenas comandos nomeados no arquivo de política", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-restricted-"));
    const workspace = path.join(temp, "workspace");
    const allowed = path.join(temp, "allowed");
    await mkdir(workspace, { recursive: true });
    await mkdir(allowed, { recursive: true });
    const server = await startIsolatedServer({
      workspace,
      mode: "restricted",
      processEnabled: true,
      policy: {
        allowedPaths: [workspace, allowed],
        commands: { "node version": { executable: process.execPath, args: ["--version"] } },
      },
    });
    try {
      const blocked = await callTool("start_process", { command: "node -e arbitrary-code" }, { url: server.url, authenticated: false });
      assert.equal(blocked.isError, true);
      assert.match(toolText(blocked), /não permitido no modo restrito/);

      const started = await callTool("start_process", { command: "node version" }, { url: server.url, authenticated: false });
      assert.equal(started.isError, undefined);
      const processId = JSON.parse(toolText(started)).process_id;
      let output = { output: "", running: true };
      const deadline = Date.now() + 3_000;
      while (output.running && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const read = await callTool("read_process_output", { process_id: processId }, { url: server.url, authenticated: false });
        output = JSON.parse(toolText(read));
      }
      assert.match(output.output, /^v\d/);

      const extraFile = path.join(allowed, "allowed.txt");
      await writeFile(extraFile, "permitido", "utf8");
      const read = await callTool("read_file", { path: extraFile }, { url: server.url, authenticated: false });
      assert.equal(toolText(read), "permitido");
      const denied = await callTool("read_file", { path: path.join(temp, "secret.txt") }, { url: server.url, authenticated: false });
      assert.equal(denied.isError, true);
    } finally {
      await stopIsolatedServer(server.process);
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("no modo full, permite caminho externo e comando arbitrário", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "desktop-commander-full-"));
    const workspace = path.join(temp, "workspace");
    await mkdir(workspace, { recursive: true });
    const externalFile = path.join(temp, "outside-workspace.txt");
    await writeFile(externalFile, "acesso total", "utf8");
    const server = await startIsolatedServer({ workspace, mode: "full", processEnabled: true, policy: { allowedPaths: [], commands: {} } });
    try {
      const read = await callTool("read_file", { path: externalFile }, { url: server.url, authenticated: false });
      assert.equal(toolText(read), "acesso total");

      const started = await callTool("start_process", { command: "printf modo-full" }, { url: server.url, authenticated: false });
      assert.equal(started.isError, undefined);
      const processId = JSON.parse(toolText(started)).process_id;
      let output = { output: "", running: true };
      const deadline = Date.now() + 3_000;
      while (output.running && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const result = await callTool("read_process_output", { process_id: processId }, { url: server.url, authenticated: false });
        output = JSON.parse(toolText(result));
      }
      assert.match(output.output, /modo-full/);
    } finally {
      await stopIsolatedServer(server.process);
      await rm(temp, { recursive: true, force: true });
    }
  });
});
