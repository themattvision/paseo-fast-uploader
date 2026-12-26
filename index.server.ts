import type { PluginServerContext } from "@getpaseo/plugin/server";
import { trasloca } from "./server/cartelle";
import { apri, ritira } from "./server/passaggio";
import { collega, ponte, riprendi, tailscale, vie } from "./server/ponte";
import { butta, carica, invia } from "./server/scatto";
import { smetti } from "./server/tailscale";
import {
  apriRpc,
  buttaRpc,
  caricaRpc,
  collegaRpc,
  inviaRpc,
  ponteRpc,
  ritiraRpc,
  tailscaleRpc,
  vieRpc,
} from "./shared/scatto";

export default function contribute(server: PluginServerContext) {
  server.handle(caricaRpc, carica);
  server.handle(inviaRpc, invia);
  server.handle(buttaRpc, butta);
  server.handle(apriRpc, apri);
  server.handle(ritiraRpc, ritira);
  server.handle(ponteRpc, ponte);
  server.handle(collegaRpc, collega);
  server.handle(tailscaleRpc, tailscale);
  server.handle(vieRpc, vie);
  trasloca();
  void riprendi().catch((e) => console.error("tailscale non ripreso", e.message));
  return smetti;
}
