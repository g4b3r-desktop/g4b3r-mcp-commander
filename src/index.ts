import "dotenv/config";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFile, cp, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createOAuthConfig, createOAuthVerifier, oauthChallenge, protectedResourceMetadata } from "./oauth.js";

const root = path.resolve(process.env.WORKSPACE_ROOT ?? "./workspace");
const token = process.env.MCP_API_TOKEN;
const oauthConfig = createOAuthConfig(process.env);
const verifyOAuthToken = oauthConfig ? createOAuthVerifier(oauthConfig) : undefined;
const processToolsEnabled = process.env.ENABLE_PROCESS_TOOLS === "true";
const dockerToolsEnabled = process.env.ENABLE_DOCKER_TOOLS === "true";
const accessMode = process.env.ACCESS_MODE ?? "restricted";
const policyPath = path.resolve(process.env.ACCESS_POLICY_FILE ?? "./access-policy.json");
const stateRoot = path.resolve(process.env.COMMANDER_STATE_DIR ?? "./state");
const snapshotRoot = path.join(stateRoot, "snapshots");
const auditLogPath = path.join(stateRoot, "audit.jsonl");
const snapshotMaxBytes = Number(process.env.SNAPSHOT_MAX_BYTES ?? 25_000_000);
const snapshotRetention = Number(process.env.SNAPSHOT_RETENTION ?? 100);
const processes = new Map<string, { child: ChildProcess; output: string; done: boolean; exitCode: number | null }>();
type VncSession = { id: string; slot: 0 | 1; display: string; port: number; home: string; children: ChildProcess[] };
const vncSessions = new Map<string, VncSession>();
let vncSessionLock: Promise<void> = Promise.resolve();
const maxVncSessions = 2;
const maxOutput = 256_000;
const maxBinaryWriteBytes = 100_000_000;
const maxBinaryChunkCharacters = 64_000;
const binaryTransfers = new Map<string, {
  path: string;
  target: string;
  boundary: string;
  totalBytes: number;
  totalBase64Characters: number;
  nextOffset: number;
  temporaryPath: string;
  snapshotId: string;
}>();

if (token && (token.length < 24 || token === "troque-por-um-token-longo")) {
  throw new Error("MCP_API_TOKEN, quando definido, precisa ter pelo menos 24 caracteres.");
}
if (token && oauthConfig) {
  throw new Error("Configure OAuth Auth0 ou MCP_API_TOKEN, não os dois ao mesmo tempo.");
}
if (accessMode !== "full" && accessMode !== "restricted") {
  throw new Error("ACCESS_MODE deve ser 'full' ou 'restricted'.");
}
if (!Number.isSafeInteger(snapshotMaxBytes) || snapshotMaxBytes < 1 || !Number.isSafeInteger(snapshotRetention) || snapshotRetention < 1) {
  throw new Error("SNAPSHOT_MAX_BYTES e SNAPSHOT_RETENTION precisam ser inteiros positivos.");
}

await mkdir(root, { recursive: true });
await mkdir(snapshotRoot, { recursive: true });
const workspaceRoot = await realpath(root);

async function audit(event: Record<string, unknown>): Promise<void> {
  await appendFile(auditLogPath, `${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`, "utf8");
}

function redactSecret(value: string): string {
  return value
    .replace(/((?:token|password|passwd|secret|api[_-]?key|authorization)=)([^\s&]+)/ig, "$1[REDACTED]")
    .replace(/(--?(?:token|password|passwd|secret|api[_-]?key|authorization)\s+)([^\s]+)/ig, "$1[REDACTED]")
    .replace(/(authorization:\s*bearer\s+|bearer\s+)([^\s]+)/ig, "$1[REDACTED]");
}

async function treeBytes(target: string): Promise<number> {
  const info = await lstat(target);
  if (info.isSymbolicLink()) return 0;
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) throw new Error(`Tipo de arquivo não suportado para snapshot: ${target}`);
  let total = 0;
  for (const entry of await readdir(target)) total += await treeBytes(path.join(target, entry));
  return total;
}

async function createSnapshot(action: string, targets: string[], description = "", preserveId?: string): Promise<{ id: string; targets: string[] }> {
  const id = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;
  const directory = path.join(snapshotRoot, id);
  await mkdir(path.join(directory, "data"), { recursive: true });
  const entries: Array<{ target: string; exists: boolean; data?: string }> = [];
  let bytes = 0;
  try {
    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      try {
        await lstat(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          entries.push({ target, exists: false });
          continue;
        }
        throw error;
      }
      bytes += await treeBytes(target);
      if (bytes > snapshotMaxBytes) throw new Error(`Snapshot excede o limite de ${snapshotMaxBytes} bytes.`);
      const data = path.join("data", String(index));
      await cp(target, path.join(directory, data), { recursive: true, dereference: false, preserveTimestamps: true, verbatimSymlinks: true });
      entries.push({ target, exists: true, data });
    }
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify({ id, createdAt: new Date().toISOString(), action, description, entries }, null, 2), "utf8");
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  await audit({ type: "snapshot", snapshot_id: id, action, description, paths: targets });
  const snapshots = (await readdir(snapshotRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const expiredCandidates = snapshots.filter((snapshot) => snapshot !== preserveId);
  for (const expired of expiredCandidates.slice(0, Math.max(0, snapshots.length - snapshotRetention))) {
    await rm(path.join(snapshotRoot, expired), { recursive: true, force: true });
  }
  return { id, targets };
}

async function restoreSnapshot(id: string): Promise<{ restored: string[]; recoverySnapshot: string }> {
  if (!/^[0-9]{14}-[a-f0-9]{8}$/.test(id)) throw new Error("Identificador de snapshot inválido.");
  const directory = path.join(snapshotRoot, id);
  const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")) as {
    id: string;
    entries: Array<{ target: string; exists: boolean; data?: string }>;
    action: string;
  };
  if (manifest.id !== id || !Array.isArray(manifest.entries) || manifest.entries.length < 1 || manifest.entries.length > 50) {
    throw new Error("Manifesto de snapshot inválido.");
  }
  for (const entry of manifest.entries) {
    if (typeof entry.target !== "string" || typeof entry.exists !== "boolean" || (entry.data !== undefined && !/^data\/\d+$/.test(entry.data)) || (entry.exists && !entry.data) || (!entry.exists && entry.data)) {
      throw new Error("Manifesto de snapshot inválido.");
    }
    const { target, boundary } = resolveAllowedPath(entry.target);
    if (target === boundary || target === path.parse(target).root) throw new Error("O snapshot tenta restaurar uma raiz protegida.");
    await verifyNoSymlinkEscape(target, boundary, true);
  }
  const recovery = await createSnapshot("before_restore", manifest.entries.map((entry) => entry.target), `Antes de restaurar ${id}`, id);
  for (const entry of manifest.entries) {
    await rm(entry.target, { recursive: true, force: true });
    if (entry.exists && entry.data) {
      await mkdir(path.dirname(entry.target), { recursive: true });
      await cp(path.join(directory, entry.data), entry.target, { recursive: true, dereference: false, preserveTimestamps: true, verbatimSymlinks: true });
    }
  }
  await audit({ type: "restore", snapshot_id: id, recovery_snapshot: recovery.id, paths: manifest.entries.map((entry) => entry.target) });
  return { restored: manifest.entries.map((entry) => entry.target), recoverySnapshot: recovery.id };
}

type AccessPolicy = {
  allowedPaths?: string[];
  commands?: Record<string, { executable: string; args?: string[]; allowArgs?: boolean }>;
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
    if (!label.trim() || !command || typeof command.executable !== "string" || !command.executable.trim() || (command.args !== undefined && (!Array.isArray(command.args) || command.args.some((arg) => typeof arg !== "string"))) || (command.allowArgs !== undefined && typeof command.allowArgs !== "boolean")) {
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

const mimeTypes: Record<string, string> = {
  ".avif": "image/avif", ".bmp": "image/bmp", ".gif": "image/gif", ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp",
  ".pdf": "application/pdf", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".odt": "application/vnd.oasis.opendocument.text",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip", ".gz": "application/gzip", ".tar": "application/x-tar", ".7z": "application/x-7z-compressed", ".rar": "application/vnd.rar",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".webm": "video/webm",
};

function mimeTypeFor(filePath: string): string {
  return mimeTypes[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function decodeUtf8(buffer: Buffer): string | undefined {
  if (buffer.includes(0)) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
  catch { return undefined; }
}

function runDesktopCommand(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, env });
    let output = "";
    let errorOutput = "";
    const append = (current: string, chunk: Buffer) => (current + chunk.toString("utf8")).slice(-maxOutput);
    child.stdout?.on("data", (chunk: Buffer) => { output = append(output, chunk); });
    child.stderr?.on("data", (chunk: Buffer) => { errorOutput = append(errorOutput, chunk); });
    child.on("error", (error) => reject(new Error(`Falha ao iniciar ${command}: ${error.message}`)));
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`${command} terminou com código ${code}: ${errorOutput}`));
    });
  });
}

function getVncSession(id: string): VncSession {
  const session = vncSessions.get(id);
  if (!session) throw new Error("Sessão VNC não encontrada ou já encerrada. Consulte list_vnc_sessions.");
  return session;
}

async function stopVncSession(session: VncSession): Promise<void> {
  if (session.display === process.env.DISPLAY) {
    throw new Error(`A tela VNC principal (${session.display}) é gerenciada pelo container e não pode ser encerrada como sessão independente.`);
  }
  for (const child of [...session.children].reverse()) {
    if (child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, "SIGTERM"); }
      catch { child.kill("SIGTERM"); }
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  await rm(session.home, { recursive: true, force: true });
}

async function createVncSession(): Promise<VncSession> {
  let release!: () => void;
  const previous = vncSessionLock;
  vncSessionLock = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    if (process.env.ENABLE_VNC_SESSIONS !== "true") throw new Error("Sessões VNC independentes estão disponíveis no ambiente Docker com ENABLE_VNC_SESSIONS=true.");
    if (process.env.HOST_DISPLAY === "true") throw new Error("As sessões VNC independentes exigem o modo de display virtual; desative HOST_DISPLAY.");
    if (vncSessions.size >= maxVncSessions) throw new Error("O limite de duas telas VNC simultâneas já foi atingido.");
    const usedSlots = new Set([...vncSessions.values()].map((session) => session.slot));
    const actualSlot = (usedSlots.has(0) ? 1 : 0) as 0 | 1;
    const session: VncSession = {
      id: randomUUID(),
      slot: actualSlot,
      display: `:${100 + actualSlot}`,
      port: 6082 + actualSlot,
      home: path.join("/tmp", `commander-vnc-${randomUUID()}`),
      children: [],
    };
    await mkdir(session.home, { recursive: true });
    const env = { ...process.env, DISPLAY: session.display, HOME: session.home };
    const rfbPort = 5902 + actualSlot;
    const launch = (command: string, args: string[]) => {
      const child = spawn(command, args, { shell: false, windowsHide: true, env, stdio: "ignore", detached: true });
      session.children.push(child);
      child.on("error", (error) => console.error(`Falha na sessão VNC ${session.id} (${command}): ${error.message}`));
      return child;
    };
    launch("Xvfb", [session.display, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (session.children[0].exitCode !== null) {
      await stopVncSession(session);
      throw new Error(`Não foi possível iniciar o display virtual ${session.display}.`);
    }
    launch("startxfce4", []);
    launch("x11vnc", ["-display", session.display, "-forever", "-shared", "-nopw", "-localhost", "-rfbport", String(rfbPort)]);
    launch("websockify", ["--web=/usr/share/novnc", String(session.port), `localhost:${rfbPort}`]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const failed = session.children.find((child) => child.exitCode !== null);
    if (failed) {
      await stopVncSession(session);
      throw new Error(`Não foi possível iniciar todos os serviços da tela ${session.display}.`);
    }
    vncSessions.set(session.id, session);
    await audit({ type: "vnc_session_create", session_id: session.id, display: session.display, port: session.port });
    return session;
  } finally {
    release();
  }
}

function createMcpServer(): McpServer {
const server = new McpServer({ name: "desktop-commander-local", version: "1.2.0" });
server.tool("create_vnc_session", "Cria uma tela VNC independente. O servidor permite até duas sessões simultâneas.", {}, async () => {
  const session = await createVncSession();
  const host = process.env.VNC_PUBLIC_HOST ?? "localhost";
  return text({ session_id: session.id, display: session.display, url: `http://${host}:${session.port}/vnc.html?autoconnect=true&resize=remote` });
});
server.tool("list_vnc_sessions", "Lista as telas VNC ativas neste servidor MCP.", {}, async () => {
  return text([...vncSessions.values()].map(({ id, display, slot }) => ({
    session_id: id,
    display,
    url: `http://${process.env.VNC_PUBLIC_HOST ?? "localhost"}:${6082 + slot}/vnc.html?autoconnect=true&resize=remote`,
  })));
});
server.tool("close_vnc_session", "Encerra uma tela VNC independente e libera uma vaga. A tela principal do container não pode ser encerrada por esta ferramenta.", { session_id: z.string().uuid() }, async ({ session_id }) => {
  const session = getVncSession(session_id);
  await stopVncSession(session);
  vncSessions.delete(session_id);
  await audit({ type: "vnc_session_close", session_id, display: session.display });
  return text({ closed: true, session_id });
});
server.tool("capture_screenshot", "Captura a tela atual ou uma janela específica pelo título. A janela selecionada é trazida para frente antes da captura.", {
  window_title: z.string().min(1).optional(),
  session_id: z.string().uuid().optional(),
}, async ({ window_title, session_id }) => {
  const session = session_id ? getVncSession(session_id) : undefined;
  const env = session ? { ...process.env, DISPLAY: session.display, HOME: session.home } : process.env;
  if (window_title) {
    const stdout = await runDesktopCommand("wmctrl", ["-l"], env);
    const windows = stdout.split(/\r?\n/).flatMap((line) => {
      const match = /^\s*(0x[0-9a-f]+)\s+\S+\s+\S+\s+(.*)$/i.exec(line);
      return match ? [{ id: match[1], title: match[2] }] : [];
    });
    const query = window_title.toLocaleLowerCase();
    const matches = windows.filter((window) => window.title.toLocaleLowerCase().includes(query));
    if (matches.length === 0) throw new Error(`Nenhuma janela corresponde ao título "${window_title}".`);
    if (matches.length > 1) throw new Error(`Mais de uma janela corresponde a "${window_title}": ${matches.map((window) => window.title).join(", ")}. Informe um título mais específico.`);
    await runDesktopCommand("wmctrl", ["-ia", matches[0].id], env);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  const screenshotPath = path.join(stateRoot, `screenshot-${randomUUID()}.png`);
  try {
    await runDesktopCommand("scrot", [...(window_title ? ["--focused"] : []), screenshotPath], env);
    const image = await readFile(screenshotPath);
    if (image.length > 10_000_000) throw new Error("Captura maior que o limite de 10 MB para uma única resposta MCP.");
    return {
      content: [
        { type: "text" as const, text: window_title ? `Captura da janela "${window_title}".` : "Captura da tela." },
        { type: "image" as const, data: image.toString("base64"), mimeType: "image/png" },
      ],
    };
  } finally {
    await rm(screenshotPath, { force: true });
  }
});
server.tool("list_directory", "Lista arquivos e diretórios dentro da pasta autorizada.", { path: z.string().default(".") }, async ({ path: p }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary);
  const entries = await readdir(target, { withFileTypes: true });
  return text(entries.map((e) => ({ name: e.name, type: e.isDirectory() ? "directory" : e.isFile() ? "file" : "other" })));
});

server.tool("read_file", "Lê arquivos de texto e binários da pasta autorizada. Imagens são retornadas como imagens; outros arquivos binários são retornados como recursos MCP. Pode limitar leituras binárias por offset e tamanho.", {
  path: z.string(), offset: z.number().int().min(0).default(0), length: z.number().int().min(1).max(10_000_000).optional(),
}, async ({ path: p, offset, length }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary);
  const data = await readFile(target);
  const mimeType = mimeTypeFor(target);
  if (mimeType.startsWith("image/")) {
    if (data.length > 10_000_000) throw new Error("Imagem maior que o limite de 10 MB para uma única resposta MCP.");
    if (offset !== 0 || (length !== undefined && length < data.length)) throw new Error("Imagens precisam ser lidas por inteiro; omita offset e length.");
    return { content: [{ type: "image" as const, data: data.toString("base64"), mimeType }] };
  }

  const decoded = decodeUtf8(data);
  if (mimeType === "application/octet-stream" && decoded !== undefined) {
    return text(data.subarray(offset, offset + (length ?? 100_000)).toString("utf8"));
  }

  const chunkLength = length ?? 1_000_000;
  const chunk = data.subarray(offset, offset + chunkLength);
  const truncated = offset + chunk.length < data.length;
  return {
    content: [
      { type: "text" as const, text: `Arquivo binário ${p} (${mimeType}), ${data.length} bytes. ${truncated ? `Trecho ${offset}–${offset + chunk.length}; chame read_file novamente com outro offset para continuar.` : `Trecho ${offset}–${offset + chunk.length}.`}` },
      { type: "resource" as const, resource: { uri: `file://${target}`, mimeType, blob: chunk.toString("base64") } },
    ],
  };
});

server.tool("write_file", "Cria ou substitui um arquivo dentro da pasta autorizada.", { path: z.string(), content: z.string() }, async ({ path: p, content }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary, true);
  const snapshot = await createSnapshot("write_file", [target], p);
  await mkdir(path.dirname(target), { recursive: true });
  await verifyNoSymlinkEscape(target, boundary, true);
  await writeFile(target, content, "utf8");
  await audit({ type: "file_change", action: "write_file", path: target, snapshot_id: snapshot.id });
  return text(`Arquivo salvo: ${p} (${Buffer.byteLength(content)} bytes)`);
});

server.tool("write_binary_file", "Decodifica Base64 e cria ou substitui um arquivo binário dentro da pasta autorizada.", {
  path: z.string(), content_base64: z.string(),
}, async ({ path: p, content_base64 }) => {
  const data = Buffer.from(content_base64, "base64");
  if (data.toString("base64") !== content_base64) throw new Error("content_base64 precisa conter Base64 padrão válido, sem prefixo data URI.");
  if (data.length > maxBinaryWriteBytes) throw new Error(`Arquivo binário excede o limite de ${maxBinaryWriteBytes} bytes.`);
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary, true);
  const snapshot = await createSnapshot("write_binary_file", [target], p);
  await mkdir(path.dirname(target), { recursive: true });
  await verifyNoSymlinkEscape(target, boundary, true);
  await writeFile(target, data);
  await audit({ type: "file_change", action: "write_binary_file", path: target, bytes: data.length, snapshot_id: snapshot.id });
  return text(`Arquivo binário salvo: ${p} (${data.length} bytes)`);
});

server.tool("begin_binary_write", "Inicia uma gravação binária em blocos Base64 pequenos para clientes com limite de tamanho por chamada.", {
  path: z.string(), total_bytes: z.number().int().min(1).max(maxBinaryWriteBytes),
}, async ({ path: p, total_bytes }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary, true);
  const snapshot = await createSnapshot("begin_binary_write", [target], p);
  await mkdir(path.dirname(target), { recursive: true });
  await verifyNoSymlinkEscape(target, boundary, true);
  const transferId = randomUUID();
  const temporaryPath = path.join(path.dirname(target), `.${path.basename(target)}.mcp-upload-${transferId}.b64tmp`);
  await writeFile(temporaryPath, "", { encoding: "utf8", flag: "wx" });
  const totalBase64Characters = 4 * Math.ceil(total_bytes / 3);
  binaryTransfers.set(transferId, {
    path: p, target, boundary, totalBytes: total_bytes, totalBase64Characters,
    nextOffset: 0, temporaryPath, snapshotId: snapshot.id,
  });
  return text({ transfer_id: transferId, next_offset: 0, total_base64_characters: totalBase64Characters, max_chunk_characters: maxBinaryChunkCharacters });
});

server.tool("write_binary_chunk", "Anexa um trecho Base64 à transferência indicada; no último trecho valida e grava o arquivo binário completo.", {
  transfer_id: z.string().uuid(),
  offset: z.number().int().min(0).max(maxBinaryWriteBytes * 2),
  content_base64: z.string().min(1).max(maxBinaryChunkCharacters),
}, async ({ transfer_id, offset, content_base64 }) => {
  const transfer = binaryTransfers.get(transfer_id);
  if (!transfer) throw new Error("Transferência binária desconhecida ou já finalizada; inicie outra com begin_binary_write.");
  if (offset !== transfer.nextOffset) throw new Error(`Offset incorreto; o próximo trecho deve começar em ${transfer.nextOffset}.`);
  if (content_base64.length % 4 !== 0 && offset + content_base64.length !== transfer.totalBase64Characters) {
    throw new Error("Trechos Base64 intermediários precisam terminar em um limite de 4 caracteres.");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(content_base64) || (content_base64.includes("=") && offset + content_base64.length !== transfer.totalBase64Characters)) {
    throw new Error("Trecho Base64 inválido; apenas o trecho final pode conter padding.");
  }
  const nextOffset = offset + content_base64.length;
  if (nextOffset > transfer.totalBase64Characters) throw new Error("O trecho ultrapassa o tamanho Base64 esperado para o arquivo.");
  await verifyNoSymlinkEscape(transfer.target, transfer.boundary, true);
  await appendFile(transfer.temporaryPath, content_base64, "utf8");
  transfer.nextOffset = nextOffset;
  if (nextOffset < transfer.totalBase64Characters) {
    return text({ transfer_id, received_base64_characters: nextOffset, total_base64_characters: transfer.totalBase64Characters, next_offset: nextOffset, complete: false });
  }

  const encoded = await readFile(transfer.temporaryPath, "utf8");
  const data = Buffer.from(encoded, "base64");
  if (data.toString("base64") !== encoded || data.length !== transfer.totalBytes) {
    await rm(transfer.temporaryPath, { force: true });
    binaryTransfers.delete(transfer_id);
    throw new Error("Transferência Base64 inválida ou tamanho final diferente de total_bytes; inicie outra transferência.");
  }
  await verifyNoSymlinkEscape(transfer.target, transfer.boundary, true);
  const binaryTemporaryPath = `${transfer.temporaryPath}.decoded`;
  await writeFile(binaryTemporaryPath, data, { flag: "wx" });
  await rename(binaryTemporaryPath, transfer.target);
  await rm(transfer.temporaryPath, { force: true });
  binaryTransfers.delete(transfer_id);
  await audit({ type: "file_change", action: "write_binary_file_chunked", path: transfer.target, bytes: data.length, snapshot_id: transfer.snapshotId });
  return text({ path: transfer.path, bytes: data.length, complete: true });
});

server.tool("cancel_binary_write", "Cancela uma transferência binária em blocos e remove seu arquivo temporário.", {
  transfer_id: z.string().uuid(),
}, async ({ transfer_id }) => {
  const transfer = binaryTransfers.get(transfer_id);
  if (!transfer) throw new Error("Transferência binária desconhecida ou já finalizada.");
  await rm(transfer.temporaryPath, { force: true });
  binaryTransfers.delete(transfer_id);
  await audit({ type: "file_change_cancelled", action: "cancel_binary_write", path: transfer.target, snapshot_id: transfer.snapshotId });
  return text(`Transferência cancelada para ${transfer.path}`);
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
  const snapshot = await createSnapshot("edit_block", [target], p);
  await writeFile(target, content.slice(0, first) + new_text + content.slice(first + old_text.length), "utf8");
  await audit({ type: "file_change", action: "edit_block", path: target, snapshot_id: snapshot.id });
  return text(`Arquivo atualizado: ${p}`);
});

server.tool("create_directory", "Cria diretório dentro da pasta autorizada.", { path: z.string() }, async ({ path: p }) => {
  const { target, boundary } = resolveAllowedPath(p);
  await verifyNoSymlinkEscape(target, boundary, true);
  const snapshot = await createSnapshot("create_directory", [target], p);
  await mkdir(target, { recursive: true });
  await audit({ type: "file_change", action: "create_directory", path: target, snapshot_id: snapshot.id });
  return text(`Diretório criado: ${p}`);
});

server.tool("move_file", "Move ou renomeia um arquivo/diretório dentro da pasta autorizada.", { source: z.string(), destination: z.string() }, async ({ source, destination }) => {
  const { target: from, boundary: sourceBoundary } = resolveAllowedPath(source);
  const { target: to, boundary: destinationBoundary } = resolveAllowedPath(destination);
  await verifyNoSymlinkEscape(from, sourceBoundary);
  await verifyNoSymlinkEscape(to, destinationBoundary, true);
  const snapshot = await createSnapshot("move_file", [from, to], `${source} → ${destination}`);
  await mkdir(path.dirname(to), { recursive: true });
  await rename(from, to);
  await audit({ type: "file_change", action: "move_file", source: from, destination: to, snapshot_id: snapshot.id });
  return text(`Movido: ${source} → ${destination}`);
});

server.tool("delete_file", "Remove um arquivo ou diretório da pasta autorizada. Diretórios exigem recursive=true.", {
  path: z.string(), recursive: z.boolean().default(false),
}, async ({ path: p, recursive }) => {
  const { target, boundary } = resolveAllowedPath(p);
  if (target === boundary || target === path.parse(target).root) throw new Error("A raiz de uma pasta permitida não pode ser removida.");
  await verifyNoSymlinkEscape(target, boundary);
  const snapshot = await createSnapshot("delete_file", [target], p);
  await rm(target, { recursive, force: false });
  await audit({ type: "file_change", action: "delete_file", path: target, recursive, snapshot_id: snapshot.id });
  return text(`Removido: ${p}`);
});

server.tool("create_snapshot", "Cria um snapshot restaurável dos caminhos autorizados, incluindo arquivos e diretórios.", {
  paths: z.array(z.string().min(1)).min(1).max(50), description: z.string().max(500).default(""),
}, async ({ paths, description }) => {
  const targets = paths.map((item) => resolveAllowedPath(item));
  for (const { target, boundary } of targets) await verifyNoSymlinkEscape(target, boundary);
  return text(await createSnapshot("manual", targets.map(({ target }) => target), description));
});

server.tool("list_history", "Lista os comandos, snapshots, alterações e restaurações registrados.", {
  limit: z.number().int().min(1).max(500).default(100),
}, async ({ limit }) => {
  let lines: string[] = [];
  try { lines = (await readFile(auditLogPath, "utf8")).trim().split("\n").filter(Boolean); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return text(lines.slice(-limit).reverse().map((line) => JSON.parse(line) as unknown));
});

server.tool("restore_snapshot", "Restaura os caminhos de um snapshot e salva o estado atual para permitir desfazer a restauração.", {
  snapshot_id: z.string().min(1),
}, async ({ snapshot_id }) => text(await restoreSnapshot(snapshot_id)));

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

server.tool("search_file_contents", "Busca texto literal em arquivos UTF-8 dentro da pasta autorizada, com filtros e limites de leitura.", {
  query: z.string().min(1).max(1000),
  path: z.string().default("."),
  extensions: z.array(z.string().min(1).max(20)).max(100).default([]),
  exclude_dirs: z.array(z.string().min(1).max(255)).max(100).default([".git", "node_modules", "dist"]),
  case_sensitive: z.boolean().default(false),
  max_results: z.number().int().min(1).max(500).default(100),
  max_file_bytes: z.number().int().min(1).max(25_000_000).default(5_000_000),
  max_bytes: z.number().int().min(1).max(100_000_000).default(25_000_000),
}, async ({ query, path: start, extensions, exclude_dirs, case_sensitive, max_results, max_file_bytes, max_bytes }) => {
  const { target: base, boundary } = resolveAllowedPath(start);
  await verifyNoSymlinkEscape(base, boundary);
  const baseInfo = await stat(base);
  if (!baseInfo.isDirectory()) throw new Error("O caminho da busca precisa ser um diretório.");

  const allowedExtensions = new Set(extensions.map((item) => item.replace(/^\./, "").toLowerCase()));
  const excludedDirectories = new Set(exclude_dirs);
  const needle = case_sensitive ? query : query.toLowerCase();
  const matches: Array<{ path: string; line: number; preview: string }> = [];
  let scannedFiles = 0;
  let scannedBytes = 0;
  let skippedBinary = 0;
  let skippedLarge = 0;
  let truncated = false;

  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (matches.length >= max_results || scannedBytes >= max_bytes) { truncated = true; return; }
      if (entry.isDirectory()) {
        if (!excludedDirectories.has(entry.name)) await walk(path.join(directory, entry.name));
        if (matches.length >= max_results || scannedBytes >= max_bytes) return;
        continue;
      }
      if (!entry.isFile()) continue;
      const full = path.join(directory, entry.name);
      const extension = path.extname(entry.name).replace(/^\./, "").toLowerCase();
      if (allowedExtensions.size && !allowedExtensions.has(extension)) continue;
      const info = await stat(full);
      if (info.size > max_file_bytes) { skippedLarge++; continue; }
      if (scannedBytes + info.size > max_bytes) { truncated = true; return; }
      const data = await readFile(full);
      scannedBytes += data.length;
      const contents = decodeUtf8(data);
      if (contents === undefined) { skippedBinary++; continue; }
      scannedFiles++;
      const lines = contents.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const haystack = case_sensitive ? line : line.toLowerCase();
        if (!haystack.includes(needle)) continue;
        matches.push({ path: path.relative(boundary, full), line: index + 1, preview: line.slice(0, 500) });
        if (matches.length >= max_results) { truncated = true; return; }
      }
    }
  }

  await walk(base);
  return text({ matches, scanned_files: scannedFiles, scanned_bytes: scannedBytes, skipped_binary: skippedBinary, skipped_large: skippedLarge, truncated });
});

if (processToolsEnabled) {
  server.tool("start_process", "Executa um processo conforme ACCESS_MODE. No modo restrito, command deve ser um nome definido em ACCESS_POLICY_FILE; args só são aceitos quando allowArgs=true para esse comando.", {
    command: z.string().min(1), args: z.array(z.string()).default([]), cwd: z.string().default("."), session_id: z.string().uuid().optional(),
  }, async ({ command, args, cwd, session_id }) => {
    const session = session_id ? getVncSession(session_id) : undefined;
    const { target: workingDirectory, boundary } = resolveAllowedPath(cwd);
    await verifyNoSymlinkEscape(workingDirectory, boundary);
    const configuredCommand = accessMode === "restricted" ? accessPolicy.commands?.[command] : undefined;
    if (accessMode === "restricted" && !configuredCommand) {
      throw new Error(`Comando não permitido no modo restrito: ${command}`);
    }
    if (accessMode === "restricted" && args.length && !configuredCommand?.allowArgs) {
      throw new Error(`Argumentos não permitidos para o comando restrito: ${command}`);
    }
    const id = randomUUID();
    const safeArgs = args.map((arg, index) => index > 0 && /^--?(?:token|password|passwd|secret|api[_-]?key|authorization)$/i.test(args[index - 1]) ? "[REDACTED]" : redactSecret(arg));
    await audit({ type: "command", process_id: id, command: redactSecret(command), args: safeArgs, cwd: workingDirectory, elevated: false });
    const child = configuredCommand
      ? spawn(configuredCommand.executable, [...(configuredCommand.args ?? []), ...(configuredCommand.allowArgs ? args : [])], { cwd: workingDirectory, shell: false, windowsHide: true, env: session ? { ...process.env, DISPLAY: session.display, HOME: session.home } : process.env })
      : spawn(command, { cwd: workingDirectory, shell: true, windowsHide: true, env: session ? { ...process.env, DISPLAY: session.display, HOME: session.home } : process.env });
    const record = { child, output: "", done: false, exitCode: null as number | null };
    processes.set(id, record);
    const append = (chunk: Buffer) => { record.output = (record.output + chunk.toString("utf8")).slice(-maxOutput); };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => { append(Buffer.from(error.message)); record.done = true; void audit({ type: "command_error", process_id: id, error: redactSecret(error.message) }).catch(console.error); });
    child.on("close", (code) => { record.done = true; record.exitCode = code; void audit({ type: "command_exit", process_id: id, exit_code: code }).catch(console.error); });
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
    await audit({ type: "command_kill", process_id });
    return text(`Sinal de encerramento enviado para ${process_id}`);
  });
}

if (dockerToolsEnabled) {
  const composeDirectory = path.resolve(process.env.DOCKER_COMPOSE_PROJECT_DIR ?? "/project");
  const composeFile = path.resolve(process.env.DOCKER_COMPOSE_FILE ?? path.join(composeDirectory, "docker-compose.yml"));
  const composeOverride = process.env.DOCKER_COMPOSE_OVERRIDE_FILE;
  const projectName = process.env.DOCKER_COMPOSE_PROJECT_NAME;
  if (projectName && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(projectName)) throw new Error("DOCKER_COMPOSE_PROJECT_NAME contém caracteres inválidos.");
  const composePrefix = ["compose", "--project-directory", composeDirectory, ...(projectName ? ["--project-name", projectName] : []), "-f", composeFile, ...(composeOverride ? ["-f", path.resolve(composeOverride)] : [])];
  async function runDocker(args: string[]): Promise<string> {
    if (!process.env.DOCKER_HOST && process.platform !== "win32") {
      try { await stat(process.env.DOCKER_SOCKET ?? "/var/run/docker.sock"); }
      catch { throw new Error("Socket Docker indisponível. Ative docker-compose.docker-control.yml e monte /var/run/docker.sock."); }
    }
    return await new Promise((resolve, reject) => {
      const child = spawn("docker", args, { cwd: composeDirectory, shell: false, windowsHide: true, env: process.env });
      let output = "";
      let settled = false;
      const timer = setTimeout(() => { child.kill("SIGTERM"); if (!settled) { settled = true; reject(new Error("Operação Docker excedeu o limite de 120 segundos.")); } }, 120_000);
      const append = (chunk: Buffer) => { output = (output + chunk.toString("utf8")).slice(-maxOutput); };
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.on("error", (error) => { clearTimeout(timer); if (!settled) { settled = true; reject(new Error(`Falha ao iniciar Docker CLI: ${error.message}`)); } });
      child.on("close", (code) => { clearTimeout(timer); if (settled) return; settled = true; if (code === 0) resolve(output); else reject(new Error(`Docker CLI terminou com código ${code}: ${output}`)); });
    });
  }
  server.tool("docker_compose", "Consulta e controla os serviços do projeto Compose configurado. O socket do Docker precisa estar montado.", {
    action: z.enum(["status", "logs", "start", "stop", "restart", "rebuild"]),
    services: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)).max(20).default([]),
    tail: z.number().int().min(1).max(1000).default(100),
  }, async ({ action, services, tail }) => {
    let args: string[];
    switch (action) {
      case "status": args = [...composePrefix, "ps", ...services]; break;
      case "logs": args = [...composePrefix, "logs", "--tail", String(tail), ...services]; break;
      case "start": args = [...composePrefix, "up", "-d", ...services]; break;
      case "stop": args = [...composePrefix, "stop", ...services]; break;
      case "restart": args = [...composePrefix, "restart", ...services]; break;
      case "rebuild": args = [...composePrefix, "up", "-d", "--build", "--force-recreate", ...services]; break;
    }
    try {
      const output = await runDocker(args);
      await audit({ type: "docker_compose", action, services, result: "success" });
      return text(output);
    } catch (error) {
      await audit({ type: "docker_compose", action, services, result: "error", error: redactSecret((error as Error).message) });
      throw error;
    }
  });
}
return server;
}

const app = express();
app.use(express.json({ limit: "140mb" }));
app.use(express.static(path.resolve("./public")));
app.get("/api/vnc-sessions", (_req, res) => {
  const host = process.env.VNC_PUBLIC_HOST ?? "localhost";
  res.setHeader("Cache-Control", "no-store");
  res.json([...vncSessions.values()].map(({ id, display, slot }) => ({
    session_id: id,
    display,
    url: `http://${host}:${6082 + slot}/vnc.html?autoconnect=true&resize=remote`,
  })));
});
app.get("/health", (_req, res) => res.json({ status: "ok", name: "desktop-commander-local", access_mode: accessMode, process_tools: processToolsEnabled, docker_tools: dockerToolsEnabled }));
if (oauthConfig) {
  const activeOAuthConfig = oauthConfig;
  app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(protectedResourceMetadata(activeOAuthConfig));
  });
}
app.all("/mcp", async (req, res) => {
  if (verifyOAuthToken && oauthConfig) {
    const authorization = req.header("authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(authorization);
    let authorized = false;
    if (match) {
      try {
        authorized = await verifyOAuthToken(match[1]);
      } catch (error) {
        console.error("OAuth token verification unavailable", error);
        res.status(503).json({ error: "OAuth token verification unavailable" });
        return;
      }
    }
    if (!authorized) {
      res.setHeader("WWW-Authenticate", oauthChallenge(oauthConfig));
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
  } else if (token) {
    const authorization = req.header("authorization") ?? "";
    if (!authorization.startsWith("Bearer ") || !safeTokenEqual(authorization.slice(7), token)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, keepAliveMs: 1_000, maxRequestBodySize: 140 * 1024 * 1024 });
  const requestServer = createMcpServer();
  try { await requestServer.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (error) { console.error("MCP request failed", error); if (!res.headersSent) res.status(500).json({ error: "MCP request failed" }); }
});

const port = Number(process.env.PORT ?? 3333);
const host = process.env.HOST ?? "127.0.0.1";
app.listen(port, host, () => console.log(`Desktop Commander MCP ativo em http://${host}:${port}/mcp (mode: ${accessMode}, root: ${workspaceRoot}, process tools: ${processToolsEnabled}, Docker tools: ${dockerToolsEnabled})`));
