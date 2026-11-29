
import React from "react";
import WhatsApp from "./WhatsApp.integrado.corrigido";

// Página oficial da Caixa de Entrada do Facebook.
// Referência dos ativos da empresa; não é uma API de mensagens.
export const FACEBOOK_INBOX_URL =
  "https://business.facebook.com/latest/inbox/all?business_id=2873022919602848&asset_id=104687245201010&folder=TODO";

export default function FacebookMessenger({ usuario, onNavigate }) {
  return (
    <WhatsApp
      usuario={usuario}
      onNavigate={onNavigate}
      canalInicial="facebook"
      tituloPersonalizado="Facebook Messenger"
      metaContaId="104687245201010"
    />
  );
}
