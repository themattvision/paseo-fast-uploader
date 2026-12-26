import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const config = (nome: string) => join(homedir(), ".config", nome);

/** Dove stanno le impostazioni del plugin e i pezzi in arrivo da Tailscale. */
export const cartellaConfig = () => config("paseo-fast-uploader");

/** Fino al 26 dicembre 2026 il plugin si chiamava paseo-scatta-foto, chi lo aveva tiene ponte e Tailscale. */
export function trasloca() {
  const vecchia = config("paseo-scatta-foto");
  if (existsSync(vecchia) && !existsSync(cartellaConfig())) renameSync(vecchia, cartellaConfig());
}
