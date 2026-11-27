const express = require("express");
const crypto = require("crypto");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

// ========================================
// CONFIGURAÇÃO
// ========================================

const META_APP_SECRET = process.env.META_APP_SECRET || "";
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || "";

// ========================================
// VALIDAR ASSINATURA DA META
// O server.js precisa preservar o corpo original em req.rawBody.
// ========================================

function validarAssinaturaMeta(req) {
  const assinatura = req.get("x-hub-signature-256");

  if (!META_APP_SECRET || !assinatura || !req.rawBody) {
    return false;
  }

  const assinaturaEsperada =
    "sha256=" +
    crypto
      .createHmac("sha256", META_APP_SECRET)
      .update(req.rawBody)
      .digest("hex");

  const recebidaBuffer = Buffer.from(assinatura, "utf8");
  const esperadaBuffer = Buffer.from(assinaturaEsperada, "utf8");

  return (
    recebidaBuffer.length === esperadaBuffer.length &&
    crypto.timingSafeEqual(recebidaBuffer, esperadaBuffer)
  );
}

// ========================================
// EXTRAIR CONTEÚDO DA MENSAGEM
// ========================================

function extrairConteudo(message) {
  const tipo = String(message?.type || "unknown").toLowerCase();

  switch (tipo) {
    case "text":
      return {
        texto: message.text?.body || "Mensagem recebida",
        tipo: "text",
      };

    case "button":
      return {
        texto: message.button?.text || "Resposta de botão",
        tipo: "button",
      };

    case "interactive":
      return {
        texto:
          message.interactive?.button_reply?.title ||
          message.interactive?.list_reply?.title ||
          "Mensagem interativa recebida",
        tipo: "interactive",
      };

    case "image":
      return {
        texto: message.image?.caption || "Imagem recebida",
        tipo: "image",
        midiaId: message.image?.id || null,
        mimeType: message.image?.mime_type || null,
      };

    case "document":
      return {
        texto: message.document?.caption || "Documento recebido",
        tipo: "document",
        midiaId: message.document?.id || null,
        mimeType: message.document?.mime_type || null,
        nomeArquivo: message.document?.filename || null,
      };

    case "audio":
      return {
        texto: "Áudio recebido",
        tipo: "audio",
        midiaId: message.audio?.id || null,
        mimeType: message.audio?.mime_type || null,
      };

    case "voice":
      return {
        texto: "Áudio recebido",
        tipo: "audio",
        midiaId: message.voice?.id || null,
        mimeType: message.voice?.mime_type || null,
      };

    case "video":
      return {
        texto: message.video?.caption || "Vídeo recebido",
        tipo: "video",
        midiaId: message.video?.id || null,
        mimeType: message.video?.mime_type || null,
      };

    case "sticker":
      return {
        texto: "Figurinha recebida",
        tipo: "sticker",
        midiaId: message.sticker?.id || null,
        mimeType: message.sticker?.mime_type || null,
      };

    case "location":
      return {
        texto: "Localização recebida",
        tipo: "location",
        latitude: message.location?.latitude ?? null,
        longitude: message.location?.longitude ?? null,
      };

    case "contacts":
      return {
        texto: "Contato recebido",
        tipo: "contacts",
      };

    case "reaction":
      return {
        texto: message.reaction?.emoji || "Reação recebida",
        tipo: "reaction",
      };

    default:
      return {
        texto: `[${tipo}]`,
        tipo,
      };
  }
}

// ========================================
// VERIFICAÇÃO DO WEBHOOK PELA META
// GET /api/webhooks/whatsapp
// ========================================

router.get("/", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = String(req.query["hub.verify_token"] || "");
  const challenge = req.query["hub.challenge"];

  if (!META_VERIFY_TOKEN) {
    console.error("[WhatsApp webhook] META_VERIFY_TOKEN não configurado.");
    return res.status(500).send("Webhook verify token not configured");
  }

  const tokenBuffer = Buffer.from(token, "utf8");
  const esperadoBuffer = Buffer.from(META_VERIFY_TOKEN, "utf8");

  const tokenValido =
    tokenBuffer.length === esperadoBuffer.length &&
    crypto.timingSafeEqual(tokenBuffer, esperadoBuffer);

  if (mode === "subscribe" && tokenValido) {
    console.log("[WhatsApp webhook] Verificação da Meta concluída.");
    return res.status(200).send(String(challenge || ""));
  }

  return res.sendStatus(403);
});

// ========================================
// RECEBER MENSAGENS DA WHATSAPP CLOUD API
// POST /api/webhooks/whatsapp
// ========================================

router.post("/", async (req, res) => {
  if (!validarAssinaturaMeta(req)) {
    console.warn("[WhatsApp webhook] Assinatura inválida ou corpo original ausente.");
    return res.status(401).send("Invalid signature");
  }

  const payload = req.body || {};

  if (
    payload.object !== "whatsapp_business_account" ||
    !Array.isArray(payload.entry)
  ) {
    // A Meta pode enviar notificações de outros objetos para o mesmo app.
    // Não tratamos esses eventos nesta rota específica do WhatsApp.
    return res.status(200).send("EVENT_IGNORED");
  }

  try {
    for (const entry of payload.entry) {
      for (const change of entry.changes || []) {
        if (change.field !== "messages") continue;

        const value = change.value || {};
        const phoneNumberId = String(
          value.metadata?.phone_number_id || ""
        );

        const nomesPorTelefone = new Map(
          (value.contacts || []).map((contact) => [
            String(contact.wa_id || ""),
            contact.profile?.name || contact.wa_id || "",
          ])
        );

        // ========================================
        // MENSAGENS RECEBIDAS
        // ========================================

        for (const message of value.messages || []) {
          const messageId = String(message.id || "");
          const telefone = String(message.from || "");

          if (!messageId || !telefone) continue;

          // Mantém o padrão de ID usado pela implementação anterior,
          // evitando quebrar conversas já existentes no Firestore.
          const conversationId = `whatsapp_${telefone}`.replace(
            /[^a-zA-Z0-9_-]/g,
            "_"
          );

          const conversationRef = db
            .collection("atendimento_conversas")
            .doc(conversationId);

          const messageDocId = messageId.replace(
            /[^a-zA-Z0-9_-]/g,
            "_"
          );

          const messageRef = conversationRef
            .collection("mensagens")
            .doc(messageDocId);

          const timestampSegundos = Number(
            message.timestamp || Math.floor(Date.now() / 1000)
          );

          const criadoEm = Number.isFinite(timestampSegundos)
            ? Timestamp.fromMillis(timestampSegundos * 1000)
            : Timestamp.now();

          const contatoNome =
            nomesPorTelefone.get(telefone) || telefone;

          const conteudo = extrairConteudo(message);

          // Transação evita duplicar mensagens quando a Meta reenvia eventos.
          await db.runTransaction(async (transaction) => {
            const [mensagemExistente, conversaExistente] =
              await Promise.all([
                transaction.get(messageRef),
                transaction.get(conversationRef),
              ]);

            if (mensagemExistente.exists) return;

            const dadosConversa = conversaExistente.exists
              ? conversaExistente.data() || {}
              : {};

            transaction.set(
              conversationRef,
              {
                canal: "whatsapp",
                contatoNome: dadosConversa.contatoNome || contatoNome,
                contatoId: telefone,
                telefone,
                ultimaMensagem: conteudo.texto,
                ultimaMensagemId: messageId,
                atualizadoEm: criadoEm,
                phoneNumberId:
                  phoneNumberId ||
                  dadosConversa.phoneNumberId ||
                  "",
                status: dadosConversa.status || "aberta",
                departamento:
                  dadosConversa.departamento || "atendimento",
              },
              { merge: true }
            );

            transaction.set(messageRef, {
              direcao: "recebida",
              texto: conteudo.texto,
              conteudo: conteudo.texto,
              tipo: conteudo.tipo,
              canal: "whatsapp",
              contatoId: telefone,
              telefone,
              contatoNome,
              phoneNumberId,
              metaMessageId: messageId,
              criadoEm,
              status: "recebida",
              midiaId: conteudo.midiaId || null,
              mimeType: conteudo.mimeType || null,
              nomeArquivo: conteudo.nomeArquivo || null,
              latitude: conteudo.latitude ?? null,
              longitude: conteudo.longitude ?? null,
            });
          });
        }

        // ========================================
        // ATUALIZAÇÕES DE STATUS
        // enviada, entregue, lida ou falha
        // ========================================

        for (const statusEvento of value.statuses || []) {
          const messageId = String(statusEvento.id || "");

          if (!messageId) continue;

          const status = String(
            statusEvento.status || ""
          ).toLowerCase();

          const statusPermitidos = new Set([
            "sent",
            "delivered",
            "read",
            "failed",
          ]);

          if (!statusPermitidos.has(status)) continue;

          try {
            const resultado = await db
              .collectionGroup("mensagens")
              .where("metaMessageId", "==", messageId)
              .limit(10)
              .get();

            const batch = db.batch();

            for (const documento of resultado.docs) {
              batch.set(
                documento.ref,
                {
                  status:
                    status === "sent"
                      ? "enviada"
                      : status === "delivered"
                        ? "entregue"
                        : status === "read"
                          ? "lida"
                          : "falha",
                  statusAtualizadoEm: Timestamp.now(),
                  erroMeta:
                    statusEvento.errors?.[0]?.message || null,
                },
                { merge: true }
              );
            }

            if (!resultado.empty) {
              await batch.commit();
            }
          } catch (statusError) {
            console.error(
              "[WhatsApp webhook] Erro ao atualizar status:",
              statusError.message
            );
          }
        }
      }
    }

    return res.status(200).send("EVENT_RECEIVED");
  } catch (error) {
    console.error(
      "[WhatsApp webhook] Erro ao processar evento:",
      error.response?.data || error.stack || error.message
    );

    return res.status(500).send("Webhook processing failed");
  }
});

module.exports = router;