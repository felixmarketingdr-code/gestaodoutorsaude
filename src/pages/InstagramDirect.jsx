
import React from "react";
import WhatsApp from "./WhatsApp.integrado.corrigido";

// Página oficial do Instagram Direct.
// Referência dos ativos da empresa; não é uma API de mensagens.
export const INSTAGRAM_INBOX_URL =
  "https://business.facebook.com/latest/inbox/instagram_direct?asset_id=104687245201010&business_id=2873022919602848&ir_qe_exposed=1&selected_item_id=340282366841710301244259960065679688777&thread_type=IG_MESSAGE&mailbox_id=104687245201010";

export default function InstagramDirect({ usuario, onNavigate }) {
  return (
    <WhatsApp
      usuario={usuario}
      onNavigate={onNavigate}
      canalInicial="instagram"
      tituloPersonalizado="Instagram Direct"
      metaContaId="484881474717572"
    />
  );
}
