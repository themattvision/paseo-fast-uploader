import { createHmac, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { collegaRpc, ponteRpc, tailscaleRpc, vieRpc } from "../shared/scatto";
import { cartellaConfig } from "./cartelle";
import { ascolta, dove, inAscolto, prendi, pubblica, ritiraPubblicazione, smetti } from "./tailscale";

// Il ponte per il caricamento in secondo piano è facoltativo. Chi lo vuole si installa quello della cartella relay/ nel
// proprio Cloudflare e lo collega dalle impostazioni del plugin, oppure accende Tailscale (server/tailscale.ts). Chi ha
// già Scambio AI su questo computer usa quello.
export type Ponte = { origin: string; adminSecret: string; tailscale?: boolean };
type Salvato = { origin?: string; adminSecret?: string; tailscale?: string };
const proprio = () => join(cartellaConfig(), "relay.json");
const scambio = () => join(homedir(), ".config", "scambio-ai", "config.json");

async function leggi(file: string): Promise<Salvato> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return {};
  }
}
async function scrivi(cambia: Salvato) {
  const ponte = { ...(await leggi(proprio())), ...cambia };
  await mkdir(dirname(proprio()), { recursive: true, mode: 0o700 });
  await writeFile(proprio(), JSON.stringify(ponte), { mode: 0o600 });
}

async function relay(): Promise<Ponte | null> {
  for (const file of [proprio(), scambio()]) {
    const { origin, adminSecret } = await leggi(file);
    if (origin?.startsWith("https://") && adminSecret && adminSecret.length >= 32) return { origin, adminSecret };
  }
  return null;
}

/** I ponti di questo computer, dal più diretto. Il telefono usa il primo che raggiunge. */
async function ponti(): Promise<Ponte[]> {
  const { tailscale, adminSecret } = await leggi(proprio());
  const altro = await relay();
  const diretto = tailscale && adminSecret && inAscolto() ? [{ origin: tailscale, adminSecret, tailscale: true }] : [];
  return [...diretto, ...(altro ? [altro] : [])];
}
export const configurazione = async (via: string) => (await ponti()).find((p) => p.origin === via) ?? null;

/** A Tailscale il telefono può non essere collegato, quindi va provato prima. */
export const vie = async (): Promise<RpcOutput<typeof vieRpc>> =>
  (await ponti()).map(({ origin, tailscale }) => ({ origin, prova: !!tailscale }));

/** Gli indirizzi dei pezzi, e quelli firmati con cui il telefono può solo depositare proprio quei pezzi. */
export function indirizzi({ origin, adminSecret }: Ponte, misure: number[], dura: number) {
  const dove = `passage/${Date.now() + dura}/${randomBytes(16).toString("hex")}`;
  return misure.map((byte, n) => {
    const strada = `${dove}/${n}/${byte}`;
    const url = new URL("/api/" + strada, origin).href;
    return { url, firmato: url + "?sig=" + createHmac("sha256", adminSecret).update(strada).digest("base64url") };
  });
}

export const chiedi = (ponte: Ponte, url: string, method: string): Promise<Response> =>
  ponte.tailscale
    ? prendi(url, method)
    : fetch(url, {
        method,
        headers: { Authorization: "Bearer " + ponte.adminSecret },
        signal: (AbortSignal as any).timeout(120_000),
      });

/** La chiave di questo computer, creata la prima volta che serve. */
async function chiave() {
  const { adminSecret } = await leggi(proprio());
  if (adminSecret) return adminSecret;
  const nuova = randomBytes(32).toString("base64url");
  await scrivi({ adminSecret: nuova });
  return nuova;
}

/** Stato per le impostazioni. La chiave si mostra solo finché serve a creare il ponte. */
export async function ponte(): Promise<RpcOutput<typeof ponteRpc>> {
  const attivo = await relay();
  const mio = await leggi(proprio());
  const tailscale = mio.tailscale && inAscolto() ? mio.tailscale : null;
  if (attivo) return { origin: attivo.origin, proprio: attivo.origin === mio.origin, chiave: null, tailscale };
  return { origin: null, proprio: false, chiave: await chiave(), tailscale };
}

/** Collega il ponte dopo averci fatto passare un pezzo di prova. Con un indirizzo vuoto lo scollega. */
export async function collega({ indirizzo }: RpcInput<typeof collegaRpc>): Promise<RpcOutput<typeof collegaRpc>> {
  const adminSecret = await chiave();
  if (!indirizzo.trim()) {
    await scrivi({ origin: undefined });
    return { esito: "scollegato" };
  }
  let origin: string;
  try {
    origin = new URL(indirizzo.trim().replace(/^(?!https?:)/, "https://")).origin;
    if (!origin.startsWith("https://")) throw new Error("serve https");
  } catch {
    return { esito: "indirizzo" };
  }
  const nuovo = { origin, adminSecret };
  try {
    const prova = randomBytes(64);
    const [{ url, firmato }] = indirizzi(nuovo, [prova.length], 60_000);
    const messo = await fetch(firmato, { method: "PUT", body: prova, signal: (AbortSignal as any).timeout(20_000) });
    if (messo.status === 403 || messo.status === 500) return { esito: "chiave" };
    if (messo.status !== 201) return { esito: "assente" };
    const tornato = Buffer.from(await (await chiedi(nuovo, url, "GET")).arrayBuffer());
    await chiedi(nuovo, url, "DELETE");
    if (!tornato.equals(prova)) return { esito: "assente" };
  } catch (e) {
    console.error("ponte non raggiunto", e instanceof Error ? e.message : e);
    return { esito: "assente" };
  }
  await scrivi(nuovo);
  return { esito: "ok" };
}

/** Accende o spegne la consegna diretta con Tailscale. */
export async function tailscale({ acceso }: RpcInput<typeof tailscaleRpc>): Promise<RpcOutput<typeof tailscaleRpc>> {
  if (!acceso) {
    await scrivi({ tailscale: undefined });
    smetti();
    await ritiraPubblicazione();
    return { esito: "spento" };
  }
  try {
    await ascolta(await chiave());
  } catch (e) {
    console.error("cassetta non aperta", e instanceof Error ? e.message : e);
    return { esito: "occupata" };
  }
  const r = await pubblica();
  if (r.esito === "ok") await scrivi({ tailscale: r.origin });
  else smetti();
  return r.esito === "attiva" ? r : { esito: r.esito };
}

/** Alla partenza del plugin riapre la cassetta, se era accesa. Il computer può aver cambiato nome. */
export async function riprendi() {
  const { tailscale: prima, adminSecret } = await leggi(proprio());
  if (!prima || !adminSecret) return;
  await ascolta(adminSecret);
  const qui = await dove();
  if (qui.esito === "ok" && qui.origin !== prima) await scrivi({ tailscale: qui.origin });
}
