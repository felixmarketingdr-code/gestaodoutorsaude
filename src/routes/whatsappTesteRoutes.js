
const express = require("express");
const axios = require("axios");
const { getAuth } = require("firebase-admin/auth");

const router = express.Router();

let ultimoEnvio = 0;

const INTERVALO_MINIMO_MS = 5000;

// ========================================
// TESTE DE ENVIO WHATSAPP
// POST /api/whatsapp/teste
// ========================================

router.post("/teste", async (req, res) => {
  try {
    // 1. AUTENTICAÇÃO FIREBASE

    const authorization = req.headers.authorization || "";

    if (!authorization.startsWith("Bearer ")) {
      return res.status(401).json({
        sucesso: false,
        mensagem: "Usuário não autenticado."
      });
    }

    const idToken = authorization.slice(7).trim();

    if (!idToken) {
      return res.status(401).json({
        sucesso: false,
        mensagem: "Token de autenticação ausente."
      });
    }

    let usuario;

    try {
      usuario = await getAuth().verifyIdToken(idToken);
    } catch (erroAuth) {
      return res.status(401).json({
        sucesso: false,
        mensagem: "Sessão inválida ou expirada. Entre novamente."
      });
    }

    // 2. CONFIGURAÇÕES DO WHATSAPP

    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const destinatarioOriginal = process.env.WHATSAPP_TEST_TO;
    const apiVersion = process.env.META_GRAPH_API_VERSION || "v23.0";

    if (!accessToken || !phoneNumberId || !destinatarioOriginal) {
      console.error("[WhatsApp Teste] Configurações incompletas.");

      return res.status(500).json({
        sucesso: false,
        mensagem: "Configurações do WhatsApp incompletas no Render.",
        variaveisNecessarias: [
          "WHATSAPP_ACCESS_TOKEN",
          "WHATSAPP_PHONE_NUMBER_ID",
          "WHATSAPP_TEST_TO"
        ]
      });
    }

    // 3. VALIDAR DESTINATÁRIO

    const destinatario = destinatarioOriginal.replace(/\D/g, "");

    if (!/^\d{10,15}$/.test(destinatario)) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Número de teste inválido. Use DDI e DDD, somente números."
      });
    }

    // 4. VALIDAR VERSÃO DA API

    if (!/^v\d+\.\d+$/.test(apiVersion)) {
      return res.status(500).json({
        sucesso: false,
        mensagem: "META_GRAPH_API_VERSION inválida."
      });
    }

    // 5. EVITAR CLIQUES REPETIDOS

    const agora = Date.now();

    if (agora - ultimoEnvio < INTERVALO_MINIMO_MS) {
      return res.status(429).json({
        sucesso: false,
        mensagem: "Aguarde alguns segundos antes de realizar outro teste."
      });
    }

    ultimoEnvio = agora;

    // 6. ENVIAR MENSAGEM PELA META

    const url =
      `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: destinatario,
      type: "text",
      text: {
        preview_url: false,
        body:
          "Teste de conexão realizado pelo Gestão Doutor Saúde. " +
          "WhatsApp conectado com sucesso!"
      }
    };

    const resposta = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      timeout: 20000
    });

    // 7. CONFIRMAR RESULTADO

    const messageId = resposta.data?.messages?.[0]?.id;

    console.log("[WhatsApp Teste] Envio aceito pela Meta.", {
      usuario: usuario.uid,
      destinatario,
      messageId
    });

    return res.status(200).json({
      sucesso: true,
      mensagem: "Solicitação de envio aceita pelo WhatsApp.",
      usuario: usuario.uid,
      destinatario,
      messageId: messageId || null,
      status: resposta.data?.messages?.[0]?.message_status || "accepted"
    });

  } catch (erro) {
    const status = erro.response?.status || 500;

    const detalhe =
      erro.response?.data?.error?.message ||
      erro.message ||
      "Erro desconhecido.";

    const codigoMeta = erro.response?.data?.error?.code || null;

    console.error("[WhatsApp Teste] Falha no envio:", {
      status,
      codigoMeta,
      detalhe
    });

    return res.status(status >= 400 && status < 600 ? status : 500).json({
      sucesso: false,
      mensagem: "Não foi possível enviar a mensagem de teste.",
      detalhe,
      codigoMeta
    });
  }
});

module.exports = router;
