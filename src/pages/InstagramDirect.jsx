import React from "react";
import WhatsApp from "./WhatsApp.integrado.corrigido";

/**
 * Página dedicada ao Instagram Direct.
 * Reutiliza a Central de Conversas para manter sincronização em tempo real,
 * histórico, envio e leitura das mensagens pelo mesmo fluxo validado.
 */
export default function InstagramDirect({ usuario, onNavigate }) {
  return (
    <WhatsApp
      usuario={usuario}
      onNavigate={onNavigate}
      canalInicial="instagram"
      tituloPersonalizado="Instagram Direct"
    />
  );
}
