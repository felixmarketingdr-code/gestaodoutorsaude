
const express = require("express");
const axios = require("axios");
const { getAuth } = require("firebase-admin/auth");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

const API_VERSION = process.env.META_GRAPH_API_VERSION || "v23.0";

function normalizarTelefone(valor) {
  return String(valor || "").replace(/\D/g, "");
}

function versaoValida(valor) {
  return /^v\d+\.\d+$/.test(valor);
}

async function autenticar(req, res, next) {
  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      sucesso: false,
      mensagem: "Usuário não autenticado.",
    });
  }

  try {
    const token = authorization.slice(7).trim();

    if (!token) {
      return res.status(401).json({
        sucesso: false,
        mensagem: "Token ausente.",
      });
    }

    req.usuario = await getAuth().verifyIdToken(token);
    next();
  } catch (error) {
    return res.status(401).json({
      sucesso: false,
      mensagem: "Sessão inválida ou expirada.",
    });
  }
}

// ========================================
// ENVIAR MENSAGEM WHATSAPP
// POST /api/whatsapp/enviar
// ========================================

router.post("/enviar", autenticar, async (req, res) => {
  try {
    const { conversationId, texto } = req.body || {};

    if (!conversationId || typeof conversationId !== "string") {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Identificador da conversa não informado.",
      });
    }

    if (!texto || typeof texto !== "string" || !texto.trim()) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Digite uma mensagem antes de enviar.",
      });
    }

    if (texto.length > 4096) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "A mensagem ultrapassa o limite permitido.",
      });
    }

    if (!versaoValida(API_VERSION)) {
      return res.status(500).json({
        sucesso: false,
        mensagem: "Versão da API da Meta inválida.",
      });
    }

    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;

    if (!accessToken) {
      return res.status(500).json({
        sucesso: false,
        mensagem: "Token do WhatsApp não configurado no servidor.",
      });
    }

    // Buscar a conversa original no Firestore.
    const conversaRef = db
      .collection("atendimento_conversas")
      .doc(conversationId);

    const conversaSnapshot = await conversaRef.get();

    if (!conversaSnapshot.exists) {
      return res.status(404).json({
        sucesso: false,
        mensagem: "Conversa não encontrada.",
      });
    }

    const conversa = conversaSnapshot.data();

    if (String(conversa.canal || "").toLowerCase() !== "whatsapp") {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Esta rota aceita somente conversas do WhatsApp.",
      });
    }

    const destinatario = normalizarTelefone(conversa.telefone);

    if (!/^\d{10,15}$/.test(destinatario)) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O telefone cadastrado na conversa é inválido.",
      });
    }

    // O número remetente deve ser o mesmo que recebeu a mensagem.
    // Para conversas antigas, utiliza o número principal configurado.
    const phoneNumberId =
      conversa.phoneNumberId ||
      process.env.WHATSAPP_PHONE_NUMBER_ID;

    if (!phoneNumberId) {
      return res.status(500).json({
        sucesso: false,
        mensagem: "Número remetente não configurado para esta conversa.",
      });
    }

    const url =
      `https://graph.facebook.com/${API_VERSION}/${phoneNumberId}/messages`;

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: destinatario,
      type: "text",
      text: {
        preview_url: false,
        body: texto.trim(),
      },
    };

    // Enviar pela API oficial da Meta.
    const resposta = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      timeout: 20000,
    });

    const mensagemMeta = resposta.data?.messages?.[0];
    const messageId = mensagemMeta?.id;

    if (!messageId) {
      return res.status(502).json({
        sucesso: false,
        mensagem: "A Meta não retornou o identificador da mensagem.",
      });
    }

    // Utilizar o ID da Meta para evitar duplicidade no histórico.
    const messageDocumentId = messageId.replace(
      /[^a-zA-Z0-9_-]/g,
      "_"
    );

    const mensagemRef = conversaRef
      .collection("mensagens")
      .doc(messageDocumentId);

    const criadoEm = Timestamp.now();

    await db.runTransaction(async (transaction) => {
      transaction.set(mensagemRef, {
        direcao: "enviada",
        texto: texto.trim(),
        conteudo: texto.trim(),
        tipo: "text",
        canal: "whatsapp",
        telefone: destinatario,
        contatoNome: conversa.contatoNome || destinatario,
        metaMessageId: messageId,
        phoneNumberId,
        criadoEm,
        status: mensagemMeta.message_status || "accepted",
        enviadoPor: req.usuario.uid,
      });

      transaction.update(conversaRef, {
        ultimaMensagem: texto.trim(),
        atualizadoEm: criadoEm,
        ultimaMensagemId: messageId,
        phoneNumberId,
        status: "aberta",
      });
    });

    console.log("[WhatsApp] Mensagem enviada pela Meta:", {
      conversationId,
      messageId,
      usuario: req.usuario.uid,
    });

    return res.status(200).json({
      sucesso: true,
      mensagem: "Mensagem aceita pela API do WhatsApp.",
      messageId,
      status: mensagemMeta.message_status || "accepted",
    });
  } catch (error) {
    const status = error.response?.status || 500;
    const detalhe =
      error.response?.data?.error?.message ||
      error.message ||
      "Erro desconhecido.";

    const codigoMeta = error.response?.data?.error?.code || null;

    console.error("[WhatsApp] Erro no envio:", {
      status,
      codigoMeta,
      detalhe,
    });

    return res.status(status >= 400 && status < 600 ? status : 500).json({
      sucesso: false,
      mensagem: "Não foi possível enviar a mensagem pelo WhatsApp.",
      detalhe,
      codigoMeta,
    });
  }
});

module.exports = router;
