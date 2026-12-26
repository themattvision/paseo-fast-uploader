import { execFile } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { cartellaConfig } from "./cartelle";

// Il ponte per chi ha già Tailscale: il telefono consegna i pezzi cifrati direttamente a questo computer. Qui c'è un
// piccolo server che ascolta solo su 127.0.0.1 e accetta solo depositi firmati, e `tailscale serve` lo rende
// raggiungibile in https dai dispositivi della rete privata, mai da internet. I pezzi si leggono dal disco.
export const PORTA = Number(process.env.FAST_UPLOADER_PORT) || 47613; // la cambiano le prove
const LOCALE = `http://127.0.0.1:${PORTA}`;
const GRANDE = 32 * 1024 * 1024; // i pezzi del plugin sono da 16 MB
const FERMO = 120_000;
const cartella = () => join(cartellaConfig(), "pezzi");
const nome = (strada: string) => join(cartella(), strada.replace("passage/", "").replaceAll("/", "-"));

let server: Server | undefined;
export const inAscolto = () => !!server;

async function deposita(req: IncomingMessage, segreto: string) {
  const url = new URL(req.url ?? "/", LOCALE);
  const [, strada, scade, misura] =
    url.pathname.match(/^\/api\/(passage\/(\d{13})\/[a-f0-9]{32}\/\d{1,3}\/(\d{1,8}))$/) ?? [];
  if (req.method !== "PUT" || !strada) return 404;
  const giusta = createHmac("sha256", segreto).update(strada).digest();
  const firma = Buffer.from(url.searchParams.get("sig") ?? "", "base64url");
  if (firma.length !== giusta.length || !timingSafeEqual(firma, giusta)) return 403;
  const resta = Number(scade) - Date.now();
  if (resta <= 0) return 410;
  if (Number(misura) > GRANDE || req.headers["content-length"] !== misura) return 400;
  const file = nome(strada);
  // Un nome per deposito, perché iOS può ritentare mentre il primo tentativo sta ancora cadendo.
  const parziale = `${file}.${Math.random().toString(36).slice(2)}`;
  // Se il telefono perde Tailscale nessuno chiude il collegamento, e il pezzo a metà resterebbe sul disco.
  req.setTimeout(FERMO, () => req.destroy());
  try {
    await pipeline(req, createWriteStream(parziale, { mode: 0o600 }));
    await rename(parziale, file); // solo intero, uno a metà non esiste
  } catch (e) {
    await rm(parziale, { force: true });
    throw e;
  }
  setTimeout(() => void rm(file, { force: true }), resta).unref();
  return 201;
}

/** Apre la cassetta. I pezzi di prima non servono più, perché le loro chiavi stavano nella memoria del plugin. */
export async function ascolta(segreto: string) {
  if (server) return;
  await rm(cartella(), { recursive: true, force: true });
  await mkdir(cartella(), { recursive: true, mode: 0o700 });
  const nuovo = createServer((req, res) => {
    const fine = (stato: number) => res.writeHead(stato, { Connection: "close" }).end();
    if (req.method === "GET" && req.url === "/") return void fine(200);
    deposita(req, segreto).then(fine, () => fine(500));
  });
  nuovo.requestTimeout = 0; // una linea lenta può metterci più dei cinque minuti di Node
  // Quando il plugin si ricarica, il processo di prima può tenere la porta ancora per un attimo.
  for (let giro = 1; ; giro++) {
    try {
      await new Promise<void>((ok, no) => nuovo.once("error", no).listen(PORTA, "127.0.0.1", ok));
      break;
    } catch (e) {
      if (giro === 10) throw e;
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
  nuovo.removeAllListeners("error").on("error", (e) => console.error("cassetta", e.message));
  server = nuovo;
}
export function smetti() {
  server?.close();
  server?.closeAllConnections();
  server = undefined;
}

/** Il deposito letto dal computer, con le stesse risposte del ponte su Cloudflare. */
export async function prendi(url: string, method: string) {
  const file = nome(new URL(url).pathname.replace("/api/", ""));
  if (method === "DELETE") return rm(file, { force: true }).then(() => new Response(null, { status: 204 }));
  return readFile(file).then(
    (byte) => new Response(new Uint8Array(byte)),
    () => new Response(null, { status: 404 }),
  );
}

async function comando() {
  const casa = homedir();
  const exe = process.platform === "win32" ? "tailscale.exe" : "tailscale";
  const posti = [
    ...(process.env.PATH ?? "").split(delimiter),
    join(casa, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "C:\\Program Files\\Tailscale",
  ].map((p) => join(p, exe));
  for (const p of [...posti, "/Applications/Tailscale.app/Contents/MacOS/Tailscale"])
    if (
      await access(p).then(
        () => true,
        () => false,
      )
    )
      return p;
  return null;
}

/** Lancia tailscale. Se la rete privata non ha ancora attivato Serve il comando resta in attesa, da qui il limite. */
async function lancia(...cosa: string[]) {
  const exe = await comando();
  if (!exe) return null;
  return new Promise<{ ok: boolean; detto: string }>((fatto) =>
    execFile(
      exe,
      cosa,
      { timeout: 12_000, env: { ...process.env, TAILSCALE_BE_CLI: "1" }, windowsHide: true },
      (e, out, err) => fatto({ ok: !e, detto: out + err }),
    ),
  );
}

type Esito =
  | { esito: "ok"; origin: string }
  | { esito: "assente" | "fermo" | "permesso" | "occupata" | "errore" }
  | { esito: "attiva"; url: string };

/** Il nome di questo computer nella rete privata. */
export async function dove(): Promise<Esito> {
  const r = await lancia("status", "--json");
  if (!r) return { esito: "assente" };
  try {
    const { BackendState, Self } = JSON.parse(r.detto.slice(r.detto.indexOf("{"), r.detto.lastIndexOf("}") + 1));
    if (BackendState !== "Running" || !Self?.DNSName) return { esito: "fermo" };
    return { esito: "ok", origin: `https://${Self.DNSName.replace(/\.$/, "").toLowerCase()}:${PORTA}` };
  } catch {
    return { esito: "fermo" };
  }
}

export async function pubblica(): Promise<Esito> {
  const qui = await dove();
  if (qui.esito !== "ok") return qui;
  // Mai prendersi la porta di qualcos'altro.
  const prima = await lancia("serve", "status", "--json");
  const gia = Object.entries(JSON.parse(prima?.detto.match(/\{[\s\S]*\}/)?.[0] ?? "{}").Web ?? {}).find(([h]) =>
    h.endsWith(":" + PORTA),
  )?.[1] as any;
  if (gia && gia.Handlers?.["/"]?.Proxy !== LOCALE) return { esito: "occupata" };
  const r = await lancia("serve", "--bg", `--https=${PORTA}`, LOCALE);
  if (r?.ok) return qui;
  const url = r?.detto.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0];
  if (url) return { esito: "attiva", url };
  console.error("tailscale serve", r?.detto.slice(0, 400));
  return { esito: /denied|operator|sudo/i.test(r?.detto ?? "") ? "permesso" : "errore" };
}
export const ritiraPubblicazione = () => lancia("serve", `--https=${PORTA}`, "off");
