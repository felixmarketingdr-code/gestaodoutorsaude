
const express = require("express");
const path = require("path");
const fs = require("fs");
const axios = require("axios");
const pino = require("pino");
const QRCode = require("qrcode");

const { getAuth } = require("firebase-admin/auth");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

const SESSIONS_PATH = path.resolve(
  process.env.WHATSAPP_SESSIONS_PATH || "./data/whatsapp-sessions"
);

const DEPARTAMENTOS = [
  "vendas",
  "exames",
  "agendamentos",
  "atendimento",
];

const sessoes = new Map();

let baileysModule = null;

// ========================================
// CARREGAR BAILEYS
// ========================================

async function carregarBaileys() {
  if (!baileysModule) {
    baileysModule = await import("@whiskeysockets/baileys");
  }

  return baileysModule;
}

// ========================================
// AUTENTICAÇÃO FIREBASE
// ========================================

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
// VALIDAR DEPARTAMENTO
// ========================================

function departamentoValido(valor) {
  return DEPARTAMENTOS.includes(
    String(valor || "").toLowerCase()
  );
}

// ========================================
// NORMALIZAR TELEFONE
// ========================================

function normalizarTelefone(valor) {
  return String(valor || "").replace(/\D/g, "");
}

// ========================================
// ID DA SESSÃO
// ========================================

function criarSessaoId(telefone) {
  return `wa_qr_${normalizarTelefone(telefone)}`;
}

// ========================================
// EXTRAIR TEXTO DA MENSAGEM
// ========================================

function extrairTexto(mensagem, getContentType) {
  const conteudo = mensagem.message || {};
  const tipo = getContentType(conteudo);

  switch (tipo) {
    case "conversation":
      return conteudo.conversation || "";

    case "extendedTextMessage":
      return conteudo.extendedTextMessage?.text || "";

    case "imageMessage":
      return conteudo.imageMessage?.caption || "[Imagem recebida]";

    case "videoMessage":
      return conteudo.videoMessage?.caption || "[Vídeo recebido]";

    case "documentMessage":
      return conteudo.documentMessage?.caption || "[Documento recebido]";

    case "audioMessage":
      return "[Áudio recebido]";

    case "stickerMessage":
      return "[Figurinha recebida]";

    case "locationMessage":
      return "[Localização recebida]";

    case "contactMessage":
      return "[Contato recebido]";

    case "buttonsResponseMessage":
      return conteudo.buttonsResponseMessage?.selectedDisplayText || "";

    case "listResponseMessage":
      return conteudo.listResponseMessage?.title || "";

    default:
      return tipo ? `[${tipo}]` : "[Mensagem recebida]";
  }
}

// ========================================
// SALVAR ESTADO DO CANAL
// ========================================

async function atualizarCanal(sessao, dados) {
  await db
    .collection("atendimento_canais")
    .doc(sessao.sessaoId)
    .set(
      {
        tipo: "whatsapp",
        nome: sessao.nome,
        telefone: sessao.telefone,
        departamento: sessao.departamento,
        provider: "WhatsApp Web - Baileys",
        sessaoId: sessao.sessaoId,
        status: dados.status,
        ativo: dados.ativo ?? true,
        atualizadoEm: Timestamp.now(),
      },
      { merge: true }
    );
}

// ========================================
// SALVAR MENSAGEM RECEBIDA
// ========================================

async function salvarMensagemRecebida(sessao, mensagem, getContentType) {
  const chave = mensagem.key || {};

  if (chave.fromMe || !chave.remoteJid) {
    return;
  }

  const jid = String(chave.remoteJid);

  // Ignora grupos e listas de transmissão.
  if (jid.endsWith("@g.us") || jid.endsWith("@broadcast")) {
    return;
  }

  const telefone = normalizarTelefone(
    jid.split("@")[0]
  );

  if (!telefone) {
    return;
  }

  const messageId = String(
    chave.id || `${telefone}_${Date.now()}`
  );

  const texto = extrairTexto(mensagem, getContentType);

  const conversationId = `whatsapp_${telefone}`;

  const conversaRef = db
    .collection("atendimento_conversas")
    .doc(conversationId);

  const messageDocumentId = messageId.replace(
    /[^a-zA-Z0-9_-]/g,
    "_"
  );

  const mensagemRef = conversaRef
    .collection("mensagens")
    .doc(messageDocumentId);

  await db.runTransaction(async (transaction) => {
    const mensagemExistente = await transaction.get(mensagemRef);
    const conversaSnapshot = await transaction.get(conversaRef);

    if (mensagemExistente.exists) {
      return;
    }

    const conversaExistente = conversaSnapshot.exists
      ? conversaSnapshot.data()
      : {};

    const criadoEm = Timestamp.now();

    transaction.set(
      conversaRef,
      {
        canal: "whatsapp",
        contatoNome:
          mensagem.pushName ||
          conversaExistente.contatoNome ||
          telefone,
        telefone,
        ultimaMensagem: texto,
        atualizadoEm: criadoEm,
        ultimaMensagemId: messageId,
        departamento:
          conversaExistente.departamento ||
          sessao.departamento,
        numeroConectadoId: sessao.sessaoId,
        status: "aberta",
      },
      { merge: true }
    );

    transaction.set(mensagemRef, {
      direcao: "recebida",
      texto,
      conteudo: texto,
      tipo: "text",
      canal: "whatsapp",
      telefone,
      contatoNome: mensagem.pushName || telefone,
      metaMessageId: messageId,
      numeroConectadoId: sessao.sessaoId,
      criadoEm,
      status: "recebida",
    });
  });

  console.log(
    `[WhatsApp QR] Mensagem recebida de ${telefone} (${sessao.nome})`
  );
}

// ========================================
// INICIAR CONEXÃO
// ========================================

async function iniciarConexao(sessao) {
  const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    getContentType,
  } = await carregarBaileys();

  await fs.promises.mkdir(sessao.pasta, {
    recursive: true,
  });

  const { state, saveCreds } = await useMultiFileAuthState(
    sessao.pasta
  );

  let versao;

  try {
    const resultado = await fetchLatestBaileysVersion();
    versao = resultado.version;
  } catch (error) {
    console.warn(
      "[WhatsApp QR] Não foi possível consultar a versão mais recente."
    );
  }

  const socket = makeWASocket({
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
    ...(versao ? { version: versao } : {}),
    browser: ["Gestão Doutor Saúde", "Chrome", "1.0.0"],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  sessao.socket = socket;
  sessao.status = "conectando";

  socket.ev.on("creds.update", saveCreds);

  socket.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      try {
        sessao.qrCode = await QRCode.toDataURL(qr);
        sessao.status = "aguardando_qr";

        await atualizarCanal(sessao, {
          status: "aguardando_qr",
          ativo: true,
        });
      } catch (error) {
        console.error(
          "[WhatsApp QR] Erro ao gerar QR Code:",
          error.message
        );
      }
    }

    if (connection === "open") {
      sessao.status = "conectado";
      sessao.qrCode = null;

      await atualizarCanal(sessao, {
        status: "conectado",
        ativo: true,
      });

      console.log(
        `[WhatsApp QR] ${sessao.telefone} conectado.`
      );
    }

    if (connection === "close") {
      const codigo = lastDisconnect?.error?.output?.statusCode;

      sessao.socket = null;

      if (codigo === DisconnectReason.loggedOut) {
        sessao.status = "desconectado";

        await atualizarCanal(sessao, {
          status: "desconectado",
          ativo: false,
        });

        console.warn(
          `[WhatsApp QR] Sessão encerrada: ${sessao.telefone}`
        );
      } else {
        sessao.status = "reconectando";

        await atualizarCanal(sessao, {
          status: "reconectando",
          ativo: true,
        });

        setTimeout(() => {
          iniciarConexao(sessao).catch((error) => {
            console.error(
              "[WhatsApp QR] Erro na reconexão:",
              error.message
            );
          });
        }, 3000);
      }
    }
  });

  socket.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") {
      return;
    }

    for (const mensagem of messages || []) {
      try {
        await salvarMensagemRecebida(
          sessao,
          mensagem,
          getContentType
        );
      } catch (error) {
        console.error(
          "[WhatsApp QR] Erro ao salvar mensagem:",
          error.message
        );
      }
    }
  });

  return socket;
}

// ========================================
// INICIAR SESSÃO POR QR CODE
// POST /api/whatsapp/sessoes/iniciar
// ========================================

router.post("/sessoes/iniciar", autenticar, async (req, res) => {
  try {
    const nome = String(req.body.nome || "").trim();
    const telefone = normalizarTelefone(req.body.telefone);
    const departamento = String(
      req.body.departamento || ""
    ).toLowerCase();

    if (!nome || !telefone) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Informe o nome e o telefone.",
      });
    }

    if (!/^\d{10,15}$/.test(telefone)) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Telefone inválido. Informe DDI e DDD.",
      });
    }

    if (!departamentoValido(departamento)) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Departamento inválido.",
      });
    }

    const sessaoId = criarSessaoId(telefone);

    const sessaoExistente = sessoes.get(sessaoId);

    if (
      sessaoExistente &&
      ["conectado", "conectando", "aguardando_qr"].includes(
        sessaoExistente.status
      )
    ) {
      return res.status(200).json({
        sucesso: true,
        mensagem: "Esta sessão já está em andamento.",
        sessaoId,
        status: sessaoExistente.status,
        qrCode: sessaoExistente.qrCode || null,
      });
    }

    const sessao = {
      sessaoId,
      nome,
      telefone,
      departamento,
      status: "iniciando",
      qrCode: null,
      socket: null,
      pasta: path.join(SESSIONS_PATH, sessaoId),
    };

    sessoes.set(sessaoId, sessao);

    await atualizarCanal(sessao, {
      status: "iniciando",
      ativo: true,
    });

    await iniciarConexao(sessao);

    return res.status(202).json({
      sucesso: true,
      mensagem: "Conexão iniciada. Aguarde o QR Code.",
      sessaoId,
      status: sessao.status,
      qrCode: sessao.qrCode,
    });
  } catch (error) {
    console.error(
      "[WhatsApp QR] Erro ao iniciar sessão:",
      error
    );

    return res.status(500).json({
      sucesso: false,
      mensagem: "Não foi possível iniciar a sessão.",
      detalhe: error.message,
    });
  }
});

// ========================================
// CONSULTAR ESTADO E QR CODE
// GET /api/whatsapp/sessoes/:sessaoId
// ========================================

router.get("/sessoes/:sessaoId", autenticar, async (req, res) => {
  const sessao = sessoes.get(req.params.sessaoId);

  if (!sessao) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Sessão não encontrada neste servidor.",
    });
  }

  return res.status(200).json({
    sucesso: true,
    sessaoId: sessao.sessaoId,
    nome: sessao.nome,
    telefone: sessao.telefone,
    departamento: sessao.departamento,
    status: sessao.status,
    qrCode: sessao.qrCode || null,
  });
});

// ========================================
// ENVIAR MENSAGEM POR SESSÃO QR
// POST /api/whatsapp/sessoes/:sessaoId/enviar
// ========================================

router.post(
  "/sessoes/:sessaoId/enviar",
  autenticar,
  async (req, res) => {
    try {
      const sessao = sessoes.get(req.params.sessaoId);

      if (!sessao || sessao.status !== "conectado" || !sessao.socket) {
        return res.status(409).json({
          sucesso: false,
          mensagem: "Número WhatsApp não está conectado.",
        });
      }

      const telefone = normalizarTelefone(req.body.telefone);
      const texto = String(req.body.texto || "").trim();

      if (!/^\d{10,15}$/.test(telefone) || !texto) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Telefone ou mensagem inválidos.",
        });
      }

      if (texto.length > 4096) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Mensagem ultrapassa o limite permitido.",
        });
      }

      const resultado = await sessao.socket.sendMessage(
        `${telefone}@s.whatsapp.net`,
        { text: texto }
      );

      const conversationId = `whatsapp_${telefone}`;

      const conversaRef = db
        .collection("atendimento_conversas")
        .doc(conversationId);

      const criadoEm = Timestamp.now();
      const messageId = resultado?.key?.id || `qr_${Date.now()}`;

      const mensagemRef = conversaRef
        .collection("mensagens")
        .doc(messageId.replace(/[^a-zA-Z0-9_-]/g, "_"));

      const snapshot = await conversaRef.get();

      if (!snapshot.exists) {
        await conversaRef.set({
          canal: "whatsapp",
          telefone,
          contatoNome: telefone,
          departamento: sessao.departamento,
          numeroConectadoId: sessao.sessaoId,
          status: "aberta",
        });
      }

      await db.runTransaction(async (transaction) => {
        transaction.set(mensagemRef, {
          direcao: "enviada",
          texto,
          conteudo: texto,
          tipo: "text",
          canal: "whatsapp",
          telefone,
          numeroConectadoId: sessao.sessaoId,
          metaMessageId: messageId,
          criadoEm,
          status: "enviada",
          enviadoPor: req.usuario.uid,
        });

        transaction.set(
          conversaRef,
          {
            ultimaMensagem: texto,
            atualizadoEm: criadoEm,
            ultimaMensagemId: messageId,
          },
          { merge: true }
        );
      });

      return res.status(200).json({
        sucesso: true,
        mensagem: "Mensagem enviada.",
        messageId,
      });
    } catch (error) {
      console.error(
        "[WhatsApp QR] Erro ao enviar mensagem:",
        error.message
      );

      return res.status(500).json({
        sucesso: false,
        mensagem: "Erro ao enviar mensagem.",
        detalhe: error.message,
      });
    }
  }
);

// ========================================
// DESCONECTAR SESSÃO
// DELETE /api/whatsapp/sessoes/:sessaoId
// ========================================

router.delete(
  "/sessoes/:sessaoId",
  autenticar,
  async (req, res) => {
    try {
      const sessao = sessoes.get(req.params.sessaoId);

      if (!sessao) {
        return res.status(404).json({
          sucesso: false,
          mensagem: "Sessão não encontrada.",
        });
      }

      if (sessao.socket) {
        await sessao.socket.logout();
      }

      sessoes.delete(req.params.sessaoId);

      await atualizarCanal(sessao, {
        status: "desconectado",
        ativo: false,
      });

      return res.status(200).json({
        sucesso: true,
        mensagem: "Número desconectado.",
      });
    } catch (error) {
      return res.status(500).json({
        sucesso: false,
        mensagem: "Erro ao desconectar número.",
      });
    }
  }
);

// ========================================
// EXPORTAR ROTAS
// ========================================

module.exports = router;
