import { openExternalUrl, type PluginSurfaceProps, useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  copyText,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Platform, Text } from "react-native";
import { collegaRpc, ponteRpc, tailscaleRpc } from "../shared/scatto";
import { raggiunge } from "./passaggio";
import { testi } from "./testi";

// Cloudflare copia la cartella relay/ del repository pubblico nell'account di chi preme, senza passare da un terminale.
const CREA =
  "https://deploy.workers.cloudflare.com/?url=https://github.com/themattvision/paseo-fast-uploader/tree/main/relay";
const ERRORI = {
  indirizzo: "ponteErroreIndirizzo",
  chiave: "ponteErroreChiave",
  assente: "ponteErroreAssente",
} as const;

const OSTACOLI = {
  assente: "tsAssente",
  fermo: "tsFermo",
  attiva: "tsAttiva",
  permesso: "tsPermesso",
  occupata: "tsOccupata",
  errore: "tsErrore",
} as const;
const PERMESSO = "sudo tailscale set --operator=$USER";

/** La consegna diretta per chi usa Tailscale. */
function Tailscale({ origin, cambiato }: { origin: string | null; cambiato: () => void }) {
  const { t } = useTranslation(testi);
  const toast = useToast();
  const chiedi = useRpc(tailscaleRpc);
  const cambia = useMutation({
    mutationFn: (acceso: boolean) => chiedi({ acceso }),
    onSettled: cambiato,
    onError: () => toast.error(t("erroreInvio")),
  });
  // Solo dal telefono: i browser chiedono un permesso a parte per la rete privata, e da lì non serve. La prima volta
  // Tailscale prepara il certificato, per questo l'attesa è lunga.
  const arriva = useQuery({
    queryKey: ["tailscale", origin],
    queryFn: () => raggiunge(origin!, 20_000),
    enabled: !!origin && Platform.OS !== "web",
  });
  const { esito, url } = cambia.data ?? {};
  const ostacolo = !cambia.isPending && esito && esito in OSTACOLI ? t(OSTACOLI[esito as keyof typeof OSTACOLI]) : null;
  const stato = arriva.data === undefined ? "tsAcceso" : arriva.data ? "tsRaggiunto" : "tsNonRaggiunto";
  return (
    <SettingsSection title="Tailscale">
      <SettingsCard>
        <SettingsSwitch
          label={t("tsAccendi")}
          hint={cambia.isPending ? t("ponteProvo") : t(origin ? stato : "tsNota")}
          error={ostacolo}
          value={cambia.isPending ? !!cambia.variables : !!origin}
          disabled={cambia.isPending}
          onValueChange={(acceso) => cambia.mutate(acceso)}
        />
        {ostacolo && url ? (
          <SettingsAction
            label="login.tailscale.com"
            actionLabel={t("tsApri")}
            onPress={() => void openExternalUrl(url)}
          />
        ) : null}
        {ostacolo && esito === "permesso" ? (
          <SettingsAction
            label={PERMESSO}
            actionLabel={t("copia")}
            onPress={() =>
              void copyText(PERMESSO).then(
                () => toast.show(t("copiatoComando")),
                () => toast.error(t("erroreInvio")),
              )
            }
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/** Le strade per caricare in secondo piano, tutte facoltative. Senza, si passa dal collegamento di Paseo. */
export function ImpostazioniPonte({ theme }: PluginSurfaceProps) {
  const { t } = useTranslation(testi);
  const toast = useToast();
  const chiedi = useRpc(ponteRpc);
  const collega = useRpc(collegaRpc);
  const [indirizzo, setIndirizzo] = useState("");
  const stato = useQuery({ queryKey: ["ponte"], queryFn: () => chiedi({}) });
  const prova = useMutation({
    mutationFn: (dove: string) => collega({ indirizzo: dove }),
    onSuccess: ({ esito }) => {
      if (esito === "ok") toast.show(t("ponteOk"));
      void stato.refetch();
    },
    onError: () => toast.error(t("erroreInvio")),
  });
  const esito = prova.data?.esito;
  const { origin, proprio, chiave, tailscale } = stato.data ?? {};

  return (
    <>
      <SettingsSection title={t("ponte")}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.base ?? 14, lineHeight: 20 }}>
          {t("pontePerche")}
        </Text>
      </SettingsSection>
      <Tailscale origin={tailscale ?? null} cambiato={() => void stato.refetch()} />
      <SettingsSection title={t("relay")}>
        {origin ? (
          <SettingsCard>
            {proprio ? (
              <SettingsAction
                label={origin.replace("https://", "")}
                hint={t("ponteAttivo")}
                actionLabel={t("ponteScollega")}
                disabled={prova.isPending}
                onPress={() => prova.mutate("")}
              />
            ) : (
              <SettingsRow label={origin.replace("https://", "")} hint={t("ponteScambio")} />
            )}
          </SettingsCard>
        ) : (
          <SettingsCard>
            <SettingsAction
              label={t("ponteChiave")}
              hint={t("ponteChiaveNota")}
              actionLabel={t("copia")}
              disabled={!chiave}
              onPress={() =>
                void copyText(chiave ?? "").then(
                  () => toast.show(t("copiata")),
                  () => toast.error(t("erroreInvio")),
                )
              }
            />
            <SettingsAction
              label={t("ponteCrea")}
              hint={t("ponteCreaNota")}
              actionLabel={t("ponteApri")}
              onPress={() => void openExternalUrl(CREA)}
            />
            <SettingsInput
              label={t("ponteIndirizzo")}
              hint={t("ponteIndirizzoNota")}
              placeholder="your-relay.workers.dev"
              error={esito && esito in ERRORI ? t(ERRORI[esito as keyof typeof ERRORI]) : undefined}
              onChangeText={setIndirizzo}
            />
            <SettingsAction
              label={t("ponteProva")}
              actionLabel={t(prova.isPending ? "ponteProvo" : "ponteCollega")}
              disabled={prova.isPending || !indirizzo.trim()}
              onPress={() => prova.mutate(indirizzo)}
            />
          </SettingsCard>
        )}
      </SettingsSection>
    </>
  );
}
