
const express = require("express");
const crypto = require("crypto");

const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

// ========================================
// VALIDAR ASSINATURA DA META
// ========================================

function validarAssinaturaMeta(req) {
  const appSecret = process.env.META_APP_SECRET;
  const signature = req.get("x-hub-signature-256");

  if (!appSecret || !signature || !req.rawBody) {
    return false;
  }

  const assinaturaEsperada =
    "sha256=" +
    crypto
      .createHmac("sha256", appSecret)
      .update(req.rawBody)
      .digest("hex");

  const assinaturaRecebidaBuffer = Buffer.from(signature);
  const assinaturaEsperadaBuffer = Buffer.from(assinaturaEsperada);

  return (
    assinaturaRecebidaBuffer.length ===
      assinaturaEsperadaBuffer.length &&
    crypto.timingSafeEqual(
      assinaturaRecebidaBuffer,
      assinaturaEsperadaBuffer
    )
  );
}

// ========================================
// EXTRAIR CONTEÚDO DA MENSAGEM
// ========================================

function extrairTexto(message) {
  const tipo = message.type || "unknown";

  switch (tipo) {
    case "text":
      return message.text?.body || "";

    case "button":
      return message.button?.text || "Resposta de botão";

    case "interactive":
      return (
        message.interactive?.button_reply?.title ||
        message.interactive?.list_reply?.title ||
        "Mensagem interativa"
      );

    case "image":
      return message.image?.caption || "[Imagem recebida]";

    case "document":
      return message.document?.caption || "[Documento recebido]";

    case "audio":
      return "[Áudio recebido]";

    case "video":
      return message.video?.caption || "[Vídeo recebido]";

    case "sticker":
      return "[Figurinha recebida]";

    case "location":
      return "[Localização recebida]";

    case "contacts":
      return "[Contato recebido]";

    case "reaction":
      return message.reaction?.emoji || "[Reação recebida]";

    default:
      return `[${tipo}]`;
  }
}

// ========================================
// VALIDAR TOKEN DO WEBHOOK - GET
// ========================================

router.get("/", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  const verifyToken = process.env.META_VERIFY_TOKEN;

  const tokenRecebido = Buffer.from(String(token || ""));
  const tokenConfigurado = Buffer.from(String(verifyToken || ""));

  const tokenValido =
    tokenConfigurado.length > 0 &&
    tokenRecebido.length === tokenConfigurado.length &&
    crypto.timingSafeEqual(
      tokenRecebido,
      tokenConfigurado
    );

  if (mode === "subscribe" && tokenValido) {
    console.log("WhatsApp webhook verificado pela Meta.");

    return res.status(200).send(String(challenge || ""));
  }

  console.warn("Falha na verificação do webhook WhatsApp.");

  return res.status(403).send("Verification failed");
});

// ========================================
// RECEBER MENSAGENS - POST
// ========================================

router.post("/", async (req, res) => {
  // --------------------------------------
  // VALIDAR ASSINATURA
  // --------------------------------------

  if (!validarAssinaturaMeta(req)) {
    console.warn("Assinatura inválida no webhook WhatsApp.");

    return res.status(401).send("Invalid signature");
  }

  const payload = req.body;

  if (!payload || !Array.isArray(payload.entry)) {
    return res.status(400).send("Invalid payload");
  }

  try {
    let mensagensGravadas = 0;
    let mensagensDuplicadas = 0;

    // --------------------------------------
    // PERCORRER EVENTOS DA META
    // --------------------------------------

    for (const entry of payload.entry) {
      for (const change of entry.changes || []) {
        if (change.field !== "messages") {
          continue;
        }

        const value = change.value || {};

        const contatos = new Map(
          (value.contacts || []).map((contact) => [
            String(contact.wa_id || ""),
            contact.profile?.name ||
              contact.wa_id ||
              "",
          ])
        );

        const mensagens = value.messages || [];

        // ----------------------------------
        // PROCESSAR CADA MENSAGEM
        // ----------------------------------

        for (const message of mensagens) {
          const messageId = String(message.id || "");
          const telefone = String(message.from || "");

          if (!messageId || !telefone) {
            continue;
          }

          const conversationId =
            `whatsapp_${telefone}`.replace(
              /[^a-zA-Z0-9_-]/g,
              "_"
            );

          const messageDocumentId =
            messageId.replace(
              /[^a-zA-Z0-9_-]/g,
              "_"
            );

          const conversationRef = db
            .collection("atendimento_conversas")
            .doc(conversationId);

          const messageRef = conversationRef
            .collection("mensagens")
            .doc(messageDocumentId);

          // --------------------------------
          // EVITAR MENSAGENS DUPLICADAS
          // --------------------------------

          const messageSnapshot = await messageRef.get();

          if (messageSnapshot.exists) {
            mensagensDuplicadas++;
            continue;
          }

          // --------------------------------
          // DADOS DO CONTATO
          // --------------------------------

          const contatoNome =
            contatos.get(telefone) || telefone;

          const tipo = message.type || "unknown";

          const texto = extrairTexto(message);

          const timestampSegundos = Number(
            message.timestamp ||
              Math.floor(Date.now() / 1000)
          );

          const criadoEm = Timestamp.fromMillis(
            timestampSegundos * 1000
          );

          const phoneNumberId =
            value.metadata?.phone_number_id || "";

          const displayPhoneNumber =
            value.metadata?.display_phone_number || "";

          // --------------------------------
          // GRAVAR CONVERSA E MENSAGEM
          // --------------------------------

          const batch = db.batch();

          batch.set(
            conversationRef,
            {
              canal: "whatsapp",
              contatoNome,
              telefone,
              ultimaMensagem: texto,
              atualizadoEm: criadoEm,
              ultimaMensagemId: messageId,
              phoneNumberId,
              numeroEmpresa: displayPhoneNumber,
              status: "aberta",
            },
            { merge: true }
          );

          batch.set(messageRef, {
            direcao: "recebida",
            texto,
            conteudo: texto,
            tipo,
            canal: "whatsapp",
            telefone,
            contatoNome,
            metaMessageId: messageId,
            criadoEm,
            status: "recebida",
          });

          await batch.commit();

          mensagensGravadas++;

          console.log(
            `WhatsApp: mensagem recebida de ${telefone}`
          );
        }
      }
    }

    // --------------------------------------
    // RESULTADO
    // --------------------------------------

    console.log("------------------------------------");
    console.log("WEBHOOK WHATSAPP PROCESSADO");
    console.log("Mensagens gravadas:", mensagensGravadas);
    console.log("Mensagens duplicadas:", mensagensDuplicadas);
    console.log("------------------------------------");

    return res.status(200).send("EVENT RECEIVED");

  } catch (error) {
    console.error(
      "Erro ao processar webhook WhatsApp:",
      error
    );

    return res.status(500).send(
      "Webhook processing failed"
    );
  }
});

// ========================================
// EXPORTAR ROTAS
// ========================================

module.exports = router;
