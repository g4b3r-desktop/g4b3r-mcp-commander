import "dotenv/config";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const root = path.resolve(process.env.WORKSPACE_ROOT ?? "./workspace");
const token = process.env.MCP_API_TOKEN;
const processToolsEnabled = process.env.ENABLE_PROCESS_TOOLS === "true";
const accessMode = process.env.ACCESS_MODE ?? "restricted";
const policyPath = path.resolve(process.env.ACCESS_POLICY_FILE ?? "./access-policy.json");
const processes = new Map<string, { child: ChildProcess; output: string; done: boolean; exitCode: number | null }>();
const maxOutput = 256_000;

if (token && (token.length < 24 || token === "troque-por-um-token-longo")) {
  throw new Error("MCP_API_TOKEN, quando definido, precisa ter pelo menos 24 caracteres.");
}
if (accessMode !== "full" && accessMode !== "restricted") {
  throw new Error("ACCESS_MODE deve ser 'full' ou 'restricted'.");
}

await mkdir(root, { recursive: true });
const workspaceRoot = await realpath(root);

type AccessPolicy = {
  allowedPaths?: string[];
  commands?: Record<string, { executable: string; args?: string[] }>;
};

let accessPolicy: AccessPolicy = {};
let allowedRoots: string[] = [];
if (accessMode === "restricted") {
  try {
    accessPolicy = JSON.parse(await readFile(policyPath, "utf8")) as AccessPolicy;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Não foi possível ler ACCESS_POLICY_FILE: ${(error as Error).message}`);
  }
  if (accessPolicy.allowedPaths !== undefined && (!Array.isArray(accessPolicy.allowedPaths) || accessPolicy.allowedPaths.some((item) => typeof item !== "string"))) {
    throw new Error("allowedPaths em ACCESS_POLICY_FILE deve ser uma lista de caminhos.");
  }
  if (accessPolicy.commands !== undefined && (typeof accessPolicy.commands !== "object" || Array.isArray(accessPolicy.commands) || accessPolicy.commands === null)) {
    throw new Error("commands em ACCESS_POLICY_FILE deve ser um objeto de comandos.");
  }
  const configuredPaths = accessPolicy.allowedPaths?.length
    ? accessPolicy.allowedPaths.map((item) => path.resolve(path.dirname(policyPath), item))
    : [workspaceRoot];
  allowedRoots = await Promise.all(configuredPaths.map(async (item) => {
    try { return await realpath(item); }
    catch { throw new Error(`Pasta permitida não encontrada: ${item}`); }
  }));
  for (const [label, command] of Object.entries(accessPolicy.commands ?? {})) {
    if (!label.trim() || !command || typeof command.executable !== "string" || !command.executable.trim() || (command.args !== undefined && (!Array.isArray(command.args) || command.args.some((arg) => typeof arg !== "string")))) {
      throw new Error(`Comando inválido em ACCESS_POLICY_FILE: ${label}`);
    }
  }
}

function safeTokenEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function rootContaining(target: string): string | undefined {
  if (accessMode === "full") return path.parse(target).root;
  return allowedRoots
    .filter((candidate) => target === candidate || target.startsWith(candidate + path.sep))
    .sort((a, b) => b.length - a.length)[0];
}

function resolveAllowedPath(inputPath: string): { target: string; boundary: string } {
  const target = path.resolve(path.isAbsolute(inputPath) ? inputPath : workspaceRoot, inputPath || ".");
  const boundary = rootContaining(target);
  if (!boundary) throw new Error("Caminho fora das pastas permitidas em ACCESS_POLICY_FILE.");
  return { target, boundary };
}

async function verifyNoSymlinkEscape(target: string, boundary: string, allowMissing = false): Promise<void> {
  let probe = target;
  while (true) {
    try {
      const actual = await realpath(probe);
      if (accessMode !== "full" && actual !== boundary && !actual.startsWith(boundary + path.sep)) {
        throw new Error("O caminho atravessa um link simbólico para fora das pastas permitidas.");
      }
      return;
    } catch (error) {
      if ((error as Error).message.includes("link simbólico")) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !allowMissing) throw error;
      const parent = path.dirname(probe);
      if (parent === probe || (accessMode !== "full" && parent !== boundary && !parent.startsWith(boundary + path.sep))) throw error;
      probe = parent;
    }
  }
}

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

function createMcpServer(): McpServer {
const server = new McpServer({ name: "desktop-commander-local", version: "0.1.0" });
server.tool("list_directory", "Lista arquivos e diretórios dentro da pasta autorizada.", { path: z.string().default(".") }, async ({ path: p }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary);
  const entries = await readdir(target, { withFileTypes: true });
  return text(entries.map((e) => ({ name: e.name, type: e.isDirectory() ? "directory" : e.isFile() ? "file" : "other" })));
});

server.tool("read_file", "Lê texto de um arquivo da pasta autorizada. Pode limitar o tamanho da leitura.", {
  path: z.string(), offset: z.number().int().min(0).default(0), length: z.number().int().min(1).max(1_000_000).default(100_000),
}, async ({ path: p, offset, length }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary);
  const handle = await readFile(target);
  return text(handle.subarray(offset, offset + length).toString("utf8"));
});

server.tool("write_file", "Cria ou substitui um arquivo dentro da pasta autorizada.", { path: z.string(), content: z.string() }, async ({ path: p, content }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary, true);
  await mkdir(path.dirname(target), { recursive: true });
  await verifyNoSymlinkEscape(target, boundary, true);
  await writeFile(target, content, "utf8");
  return text(`Arquivo salvo: ${p} (${Buffer.byteLength(content)} bytes)`);
});

server.tool("edit_block", "Substitui uma ocorrência exata de texto em um arquivo. Falha se o trecho não for único.", {
  path: z.string(), old_text: z.string().min(1), new_text: z.string(),
}, async ({ path: p, old_text, new_text }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary);
  const content = await readFile(target, "utf8");
  const first = content.indexOf(old_text);
  if (first < 0) throw new Error("Trecho original não encontrado.");
  if (content.indexOf(old_text, first + old_text.length) >= 0) throw new Error("Trecho aparece mais de uma vez; forneça um bloco único.");
  await writeFile(target, content.slice(0, first) + new_text + content.slice(first + old_text.length), "utf8");
  return text(`Arquivo atualizado: ${p}`);
});

server.tool("create_directory", "Cria diretório dentro da pasta autorizada.", { path: z.string() }, async ({ path: p }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary, true);
  await mkdir(target, { recursive: true });
  return text(`Diretório criado: ${p}`);
});

server.tool("move_file", "Move ou renomeia um arquivo/diretório dentro da pasta autorizada.", { source: z.string(), destination: z.string() }, async ({ source, destination }) => {
  const { target: from, boundary: sourceBoundary } = resolveAllowedPath(source);
  const { target: to, boundary: destinationBoundary } = resolveAllowedPath(destination);
  await verifyNoSymlinkEscape(from, sourceBoundary);
  await verifyNoSymlinkEscape(to, destinationBoundary, true);
  await mkdir(path.dirname(to), { recursive: true });
  await rename(from, to);
  return text(`Movido: ${source} → ${destination}`);
});

server.tool("delete_file", "Remove um arquivo ou diretório da pasta autorizada. Diretórios exigem recursive=true.", {
  path: z.string(), recursive: z.boolean().default(false),
}, async ({ path: p, recursive }) => {
  const { target, boundary } = resolveAllowedPath(p);
  if (target === boundary || target === path.parse(target).root) throw new Error("A raiz de uma pasta permitida não pode ser removida.");
  await verifyNoSymlinkEscape(target, boundary);
  await rm(target, { recursive, force: false });
  return text(`Removido: ${p}`);
});

server.tool("get_file_info", "Retorna tipo, tamanho e datas de um arquivo/diretório.", { path: z.string() }, async ({ path: p }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary);
  const info = await stat(target);
  return text({ path: p, type: info.isDirectory() ? "directory" : info.isFile() ? "file" : "other", size: info.size, modified: info.mtime.toISOString(), created: info.birthtime.toISOString() });
});

server.tool("search_files", "Busca nomes de arquivos por substring dentro da pasta autorizada.", {
  query: z.string().min(1), path: z.string().default("."), max_results: z.number().int().min(1).max(1000).default(200),
}, async ({ query, path: start, max_results }) => {
  const { target: base, boundary } = resolveAllowedPath(start);
  await verifyNoSymlinkEscape(base, boundary);
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (found.length >= max_results) return;
      const full = path.join(dir, entry.name);
      if (entry.name.toLowerCase().includes(query.toLowerCase())) found.push(path.relative(boundary, full));
      if (entry.isDirectory()) await walk(full);
    }
  }
  await walk(base);
  return text(found);
});

if (processToolsEnabled) {
  server.tool("start_process", "Executa um processo conforme ACCESS_MODE. No modo restrito, command deve ser um nome definido em ACCESS_POLICY_FILE.", {
    command: z.string().min(1), cwd: z.string().default("."),
  }, async ({ command, cwd }) => {
    const { target: workingDirectory, boundary } = resolveAllowedPath(cwd);
    await verifyNoSymlinkEscape(workingDirectory, boundary);
    const configuredCommand = accessMode === "restricted" ? accessPolicy.commands?.[command] : undefined;
    if (accessMode === "restricted" && !configuredCommand) {
      throw new Error(`Comando não permitido no modo restrito: ${command}`);
    }
    const id = randomUUID();
    const child = configuredCommand
      ? spawn(configuredCommand.executable, configuredCommand.args ?? [], { cwd: workingDirectory, shell: false, windowsHide: true, env: process.env })
      : spawn(command, { cwd: workingDirectory, shell: true, windowsHide: true, env: process.env });
    const record = { child, output: "", done: false, exitCode: null as number | null };
    processes.set(id, record);
    const append = (chunk: Buffer) => { record.output = (record.output + chunk.toString("utf8")).slice(-maxOutput); };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => { append(Buffer.from(error.message)); record.done = true; });
    child.on("close", (code) => { record.done = true; record.exitCode = code; });
    return text({ process_id: id, pid: child.pid, command });
  });

  server.tool("read_process_output", "Lê saída recente de um processo iniciado por esta sessão.", { process_id: z.string(), clear: z.boolean().default(false) }, async ({ process_id, clear }) => {
    const record = processes.get(process_id);
    if (!record) throw new Error("process_id desconhecido.");
    const output = record.output;
    if (clear) record.output = "";
    return text({ output, running: !record.done, exit_code: record.exitCode });
  });

  server.tool("list_processes", "Lista processos iniciados pelo servidor MCP.", {}, async () => {
    return text([...processes.entries()].map(([process_id, record]) => ({
      process_id,
      pid: record.child.pid,
      running: !record.done,
      exit_code: record.exitCode,
    })));
  });

  server.tool("kill_process", "Encerra um processo iniciado por esta sessão.", { process_id: z.string() }, async ({ process_id }) => {
    const record = processes.get(process_id);
    if (!record) throw new Error("process_id desconhecido.");
    record.child.kill("SIGTERM");
    return text(`Sinal de encerramento enviado para ${process_id}`);
  });
}
return server;
}

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.resolve("./public")));
app.get("/health", (_req, res) => res.json({ status: "ok", name: "desktop-commander-local", access_mode: accessMode, process_tools: processToolsEnabled }));
app.all("/mcp", async (req, res) => {
  if (token) {
    const authorization = req.header("authorization") ?? "";
    if (!authorization.startsWith("Bearer ") || !safeTokenEqual(authorization.slice(7), token)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const requestServer = createMcpServer();
  try { await requestServer.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (error) { console.error("MCP request failed", error); if (!res.headersSent) res.status(500).json({ error: "MCP request failed" }); }
});

const port = Number(process.env.PORT ?? 3333);
const host = process.env.HOST ?? "127.0.0.1";
app.listen(port, host, () => console.log(`Desktop Commander MCP ativo em http://${host}:${port}/mcp (mode: ${accessMode}, root: ${workspaceRoot})`));
