// Il passaggio cifrato: il file deve arrivare identico anche se cadono depositi e ritiri, su Scambio non deve restare
// niente e non deve mai passare in chiaro. Se qualcuno tocca i dati, o non c'è Scambio, si torna a `caricaFile`.
import assert from "node:assert/strict";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Avviso } from "../client/carica";
import * as corse from "../client/corse";
import { trasloca } from "../server/cartelle";
import { caricaCifrato, raggiunge } from "../client/passaggio";

const casa = (process.env.HOME = mkdtempSync(join(tmpdir(), "scatta-")));
const SEGRETO = "s".repeat(40);
const scambio = new Map<string, Buffer>(); // quello che Scambio tiene e vede
const telefono = new Map<string, Buffer>(); // i file sul telefono
const pausa = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

// Tailscale finto: il comando ricorda cosa gli si chiede, e il suo indirizzo porta alla cassetta vera di questo computer.
const PORTA = 40000 + Math.floor(Math.random() * 9000);
process.env.FAST_UPLOADER_PORT = String(PORTA);
const RETE = `https://mac.prova.ts.net:${PORTA}`;
const QUI = `http://127.0.0.1:${PORTA}`;
const bin = join(casa, "bin");
mkdirSync(bin);
process.env.PATH = bin;
const detti = join(casa, "detti");
const comando = (serve: string) =>
  writeFileSync(
    join(bin, "tailscale"),
    `#!/bin/sh
echo "$@" >> "${detti}"
case "$1 $2" in
  "status --json") echo '{"BackendState":"Running","Self":{"DNSName":"Mac.prova.ts.net."}}';;
  "serve status") echo '{}';;
  "serve --bg") ${serve};;
esac
`,
    { mode: 0o755 },
  );
let telefonoInRete = true;

const vera = fetch;
(globalThis as any).fetch = async (url: string, o: any) => {
  if (url.startsWith(RETE)) {
    assert.equal(url, RETE + "/", "il computer non deve passare dalla rete per i suoi pezzi");
    return telefonoInRete ? vera(QUI + "/") : new Promise(() => {});
  }
  assert.equal(o.headers.Authorization, "Bearer " + SEGRETO);
  assert.ok(!url.includes("sig="));
  const c = scambio.get(url);
  if (o.method === "DELETE") return scambio.delete(url), new Response(null, { status: 204 });
  return c ? new Response(new Uint8Array(c)) : new Response(null, { status: 404 });
};

let consegnati = 0;
let depositi = 0;
let rallenta = 0;
class FileSystemUploadTask {
  progresso: any;
  fermo = false;
  addListener = (_: string, f: any) => ((this.progresso = f), { remove() {} });
  cancel = () => void (this.fermo = true);
  async start(url: string, file: any, o: any) {
    assert.equal(o.httpMethod, "PUT");
    if (++depositi % 3 === 1) throw new Error("rete caduta");
    const dati = telefono.get(file.uri)!;
    const [strada, firma] = url.split("?sig=");
    if (!strada.startsWith(RETE)) assert.equal(firma, createHmac("sha256", SEGRETO).update(strada.split("/api/")[1]).digest("base64url"));
    assert.equal(Number(strada.split("/").pop()), dati.length);
    this.progresso({ bytesSent: dati.length / 2, totalBytes: dati.length });
    await pausa(rallenta);
    if (this.fermo) throw new Error("fermato");
    if (strada.startsWith(RETE)) {
      // Come iOS con la rete assente: nessun errore, si aspetta.
      for (; !telefonoInRete; await pausa(50)) if (this.fermo) throw new Error("fermato");
      const manda = (dove: string, corpo = dati) => vera(dove, { method: "PUT", body: new Uint8Array(corpo) });
      const qui = url.replace(RETE, QUI);
      const poco = dati.subarray(0, 9);
      assert.equal((await manda(qui.replace(/sig=.*/, "sig=AAAA"), poco)).status, 403, "firma falsa accettata");
      assert.equal((await manda(qui.replace("/passage/", "/altro/"), poco)).status, 404);
      assert.equal((await manda(qui, poco)).status, 400, "misura sbagliata accettata");
      assert.equal((await vera(qui)).status, 404, "i pezzi non si leggono dalla rete");
      consegnati++;
      return manda(qui);
    }
    scambio.set(strada, dati);
    return { status: 201 };
  }
}
class FileSystemFile {
  constructor(readonly uri: string) {}
  get exists() {
    return telefono.has(this.uri);
  }
  create = () => void telefono.set(this.uri, Buffer.alloc(0));
  delete = () => void telefono.delete(this.uri);
  open() {
    const uri = this.uri;
    return {
      offset: 0,
      size: telefono.get(uri)!.length,
      readBytes(n: number) {
        return new Uint8Array(telefono.get(uri)!.subarray(this.offset, (this.offset += n)));
      },
      writeBytes: (b: Uint8Array) => void telefono.set(uri, Buffer.concat([telefono.get(uri)!, b])),
      close() {},
    };
  }
}
(globalThis as any).expo = {
  modules: {
    FileSystem: { FileSystemFile, FileSystemUploadTask },
    ExpoCryptoAES: {
      EncryptionKey: { import: async (c: string) => Buffer.from(c, "base64") },
      async encryptAsync(chiaro: Uint8Array, chiave: Buffer, o: { additionalData: string }) {
        const nonce = randomBytes(12);
        const c = createCipheriv("aes-256-gcm", chiave, nonce);
        c.setAAD(Buffer.from(o.additionalData, "base64"));
        const tutto = Buffer.concat([nonce, c.update(chiaro), c.final(), c.getAuthTag()]);
        return { combined: async () => new Uint8Array(tutto) };
      },
    },
  },
};

async function prove() {
  const { apri, ritira } = await import("../server/passaggio");
  const { butta } = await import("../server/scatto");
  const { riprendi, tailscale, vie } = await import("../server/ponte");
  const { smetti: spegni } = await import("../server/tailscale");
  const dati = randomBytes(35 * 1024 * 1024 + 7); // tre pezzi, l'ultimo con una fetta corta
  telefono.set("v.mov", dati);
  const file = { uri: "v.mov", tipo: "mov" as const };
  const cartella = join(casa, "File Temporanei Agenti AI", "fast-uploader", "uploads");
  const p = { apri, ritira, butta, vie };

  assert.equal(await caricaCifrato(file, p, () => {}, () => true), null, "senza Scambio non si passa");

  mkdirSync(join(casa, ".config", "scambio-ai"), { recursive: true });
  writeFileSync(join(casa, ".config/scambio-ai/config.json"), JSON.stringify({ origin: "https://scambio.test", adminSecret: SEGRETO }));

  // Ogni ritiro perde la prima conferma, e il primo cade prima di partire.
  let giri = 0;
  const visti: number[] = [];
  const esito = await caricaCifrato(
    file,
    {
      ...p,
      ritira: async (r) => {
        for (const c of scambio.values()) assert.equal(c.indexOf(dati.subarray(0, 32)), -1, "in chiaro su Scambio");
        if (++giri === 1) throw new Error("Update the host");
        const e = await ritira(r);
        if (giri % 2 === 0) throw new Error("Update the host");
        return e;
      },
    },
    (n) => visti.push(n),
    () => true,
  );
  assert.ok(esito && dati.equals(readFileSync(esito.path)), "file diverso");
  assert.equal(visti.at(-1), 100);
  await pausa(50);
  assert.equal(scambio.size, 0, "resti su Scambio");
  assert.deepEqual([...telefono.keys()], ["v.mov"], "resti sul telefono");

  // Dati toccati per strada: niente file rotto, si ricade sull'altro metodo.
  const toccato = await caricaCifrato(
    file,
    { ...p, ritira: async (r) => {
      for (const c of scambio.values()) c[100] ^= 1;
      return ritira(r).catch((e) => Promise.reject(Object.assign(e, { name: "DaemonRpcError" })));
    } },
    () => {},
    () => true,
  );
  assert.equal(toccato, null);

  // Annullato a metà.
  let vivo = true;
  rallenta = 1500;
  setTimeout(() => (vivo = false), 1200);
  await assert.rejects(caricaCifrato(file, p, () => {}, () => vivo));
  await pausa(2000);
  assert.equal(scambio.size, 0, "resti su Scambio");
  assert.deepEqual([...telefono.keys()], ["v.mov"], "resti sul telefono");
  assert.equal(readdirSync(cartella).length, 1, "resti sul computer");

  // Più file insieme: il secondo parte mentre il primo è ancora in viaggio, uno sbagliato non ferma gli altri e i
  // percorsi escono nell'ordine scelto.
  rallenta = 300;
  const gruppo = [5, 3, 0, 1].map((mega) => (mega ? randomBytes(mega * 1024 * 1024 + 1) : null));
  let insieme = 0;
  const messi: string[][] = [];
  const persi: number[][] = [];
  const conti: number[] = [];
  const corsa = () => ({
    ...p,
    carica: () => Promise.reject(new Error("non deve passare di qui")),
    scegli: async () =>
      gruppo.map((g, n) => ({
        peso: g?.length ?? 1000,
        async prepara() {
          if (!g) throw new Avviso("erroreFile");
          telefono.set(`g${n}.jpg`, g);
          insieme = Math.max(insieme, [...telefono.keys()].filter((k) => /^g\d.jpg\../.test(k)).length);
          return { uri: `g${n}.jpg`, tipo: "jpg" as const };
        },
      })),
    allega: async (...paths: string[]) => void messi.push(paths),
    errore: (_e: unknown, tutti: number, quanti: number) => void persi.push([quanti, tutti]),
  });
  const smetti = corse.ascolta(() => conti.push(corse.leggi("a")?.percento ?? -1));
  await corse.avvia("a", corsa());
  smetti();
  assert.ok(insieme > 0, "i file sono partiti uno per volta");
  assert.deepEqual(persi, [[1, 4]]);
  assert.deepEqual(messi[0].map((m) => readFileSync(m).length), [gruppo[0], gruppo[1], gruppo[3]].map((g) => g!.length));
  assert.ok(messi[0].every((m, i) => readFileSync(m).equals([gruppo[0], gruppo[1], gruppo[3]][i]!)), "ordine sbagliato");
  assert.ok(conti.some((c) => c > 0 && c < 100));

  // Annullati quando i primi sono già arrivati: non resta niente, nemmeno di quelli.
  const prima = readdirSync(cartella).length;
  const andata = corse.avvia("a", corsa());
  while ((corse.leggi("a")?.arrivati ?? 0) < 1) await pausa(5);
  corse.ferma("a");
  await andata;
  await pausa(300);
  assert.equal(messi.length, 1);
  assert.equal(scambio.size, 0, "resti su Scambio");
  assert.equal(readdirSync(cartella).length, prima, "resti sul computer");
  // Tailscale. Ogni ostacolo si riconosce, e finché non è acceso non cambia niente.
  rallenta = 0;
  comando("echo Access denied, use sudo; exit 1");
  assert.deepEqual(await tailscale({ acceso: true }), { esito: "permesso" });
  comando("echo To enable, visit https://login.tailscale.com/f/serve?node=x; exit 1");
  assert.deepEqual(await tailscale({ acceso: true }), { esito: "attiva", url: "https://login.tailscale.com/f/serve?node=x" });
  assert.equal((await vie()).length, 1);
  comando("exit 0");
  assert.deepEqual(await tailscale({ acceso: true }), { esito: "ok" });
  assert.deepEqual(await vie(), [{ origin: RETE, prova: true }, { origin: "https://scambio.test", prova: false }]);

  // Il telefono arriva al computer: passa solo da lì, e nella cassetta non resta niente.
  const pezzi = join(casa, ".config/paseo-fast-uploader/pezzi");
  const viaRete = await caricaCifrato(file, { ...p, ritira: async (r) => {
    for (const f of readdirSync(pezzi)) assert.equal(readFileSync(join(pezzi, f)).indexOf(dati.subarray(0, 32)), -1);
    return ritira(r);
  } }, () => assert.equal(scambio.size, 0), () => true);
  assert.ok(viaRete && dati.equals(readFileSync(viaRete.path)), "file diverso");
  assert.equal(consegnati, 3);
  await pausa(50);
  assert.deepEqual(readdirSync(pezzi), [], "resti nella cassetta");

  // Chi aveva il plugin col nome vecchio ritrova le sue impostazioni.
  const nuova = join(casa, ".config/paseo-fast-uploader");
  const vecchia = join(casa, ".config/paseo-scatta-foto");
  const salvate = readFileSync(join(nuova, "relay.json"), "utf8");
  renameSync(nuova, vecchia);
  trasloca();
  assert.equal(readFileSync(join(nuova, "relay.json"), "utf8"), salvate);
  assert.ok(!existsSync(vecchia));

  // Il plugin si ricarica e la cassetta si riapre da sola.
  spegni();
  assert.equal((await vie()).length, 1);
  await riprendi();
  assert.equal((await vie()).length, 2);

  // Tailscale si spegne a metà: non si resta appesi.
  const cade = caricaCifrato(file, p, () => {}, () => true);
  await pausa(100);
  telefonoInRete = false;
  const adesso = Date.now;
  const spinta = setTimeout(() => (Date.now = () => adesso() + 31_000), 500);
  assert.equal(await Promise.race([cade, pausa(15_000).then(() => "appeso")]), null);
  clearTimeout(spinta);
  Date.now = adesso;
  telefonoInRete = true;
  consegnati = 3;
  assert.deepEqual([...telefono.keys()].filter((k) => k.startsWith("v.mov")), ["v.mov"], "resti sul telefono");

  // Telefono senza Tailscale: si passa dal ponte dopo una sola attesa.
  telefonoInRete = false;
  const orologio = Date.now;
  Date.now = () => orologio() + 60_000;
  const inizio = orologio();
  for (let i = 0; i < 3; i++) assert.ok(await caricaCifrato({ uri: "g1.jpg", tipo: "jpg" }, p, () => {}, () => true));
  assert.ok(orologio() - inizio < 12_000, "aspetta a ogni file");
  assert.equal(await raggiunge(RETE), false);
  Date.now = orologio;
  assert.equal(consegnati, 3);

  // Spento, sparisce anche da Tailscale, e il resto della configurazione rimane.
  assert.deepEqual(await tailscale({ acceso: false }), { esito: "spento" });
  assert.equal((await vie()).length, 1);
  assert.match(readFileSync(detti, "utf8"), /serve --https=\d+ off/);
  assert.match(readFileSync(join(casa, ".config/paseo-fast-uploader/relay.json"), "utf8"), /adminSecret/);
  assert.ok(existsSync(viaRete.path));
  console.log("ok, Tailscale,", consegnati, "pezzi consegnati diretti");
  console.log("ok, passaggio cifrato,", depositi, "depositi,", giri, "ritiri");
  process.exit(0);
}
void prove();
