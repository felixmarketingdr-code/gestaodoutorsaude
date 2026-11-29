import React from "react";
import WhatsApp from "./WhatsApp.integrado.corrigido";

/**
 * Página dedicada ao Facebook Messenger.
 * Reutiliza a Central de Conversas para manter sincronização em tempo real,
 * histórico, envio e leitura das mensagens pelo mesmo fluxo validado.
 */
export default function FacebookMessenger({ usuario, onNavigate }) {
  return (
    <WhatsApp
      usuario={usuario}
      onNavigate={onNavigate}
      canalInicial="facebook"
      tituloPersonalizado="Facebook Messenger"
    />
  );
}
