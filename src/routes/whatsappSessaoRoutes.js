const express = require("express");
const path = require("path");
const fs = require("fs");
const pino = require("pino");
const QRCode = require("qrcode");

const { getAuth } = require("firebase-admin/auth");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

const SESSIONS_PATH = path.resolve(
  process.env.WHATSAPP_SESSIONS_PATH ||
    "./data/whatsapp-sessions"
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
    req.usuario = await getAuth().verifyIdToken(
      authorization.slice(7).trim()
    );

    return next();
  } catch {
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

async function salvarMensagemRecebida(
  sessao,
  mensagem,
  getContentType
) {
  const key = mensagem.key || {};

  if (key.fromMe || !key.remoteJid) {
    return;
  }

  const jid = String(key.remoteJid);

  // Ignora grupos e listas de transmissão.
  if (
    jid.endsWith("@g.us") ||
    jid.endsWith("@broadcast")
  ) {
    return;
  }

  const telefone = normalizarTelefone(
    jid.split("@")[0]
  );

  if (!telefone) {
    return;
  }

  const messageId = String(
    key.id || `${telefone}_${Date.now()}`
  );

  const texto = extrairTexto(
    mensagem,
    getContentType
  );

  const conversaRef = db
    .collection("atendimento_conversas")
    .doc(`whatsapp_${telefone}`);

  const mensagemRef = conversaRef
    .collection("mensagens")
    .doc(
      messageId.replace(/[^a-zA-Z0-9_-]/g, "_")
    );

  await db.runTransaction(async (transaction) => {
    const mensagemExistente = await transaction.get(
      mensagemRef
    );

    if (mensagemExistente.exists) {
      return;
    }

    const conversaSnapshot = await transaction.get(
      conversaRef
    );

    const conversa = conversaSnapshot.exists
      ? conversaSnapshot.data()
      : {};

    const criadoEm = Timestamp.now();

    transaction.set(
      conversaRef,
      {
        canal: "whatsapp",
        contatoNome:
          mensagem.pushName ||
          conversa.contatoNome ||
          telefone,
        telefone,
        ultimaMensagem: texto,
        atualizadoEm: criadoEm,
        ultimaMensagemId: messageId,
        departamento:
          conversa.departamento ||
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
// INICIAR CONEXÃO BAILEYS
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

  const { state, saveCreds } =
    await useMultiFileAuthState(sessao.pasta);

  let version;

  if (typeof fetchLatestBaileysVersion === "function") {
    try {
      version = (
        await fetchLatestBaileysVersion()
      ).version;
    } catch (error) {
      console.warn(
        "[WhatsApp QR] Não foi possível consultar a versão do WhatsApp:",
        error.message
      );
    }
  }

  const socket = makeWASocket({
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
    ...(version ? { version } : {}),
    browser: [
      "Gestão Doutor Saúde",
      "Chrome",
      "1.0.0",
    ],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  sessao.socket = socket;
  sessao.status = "conectando";

  socket.ev.on("creds.update", saveCreds);

  socket.ev.on(
    "connection.update",
    async (update) => {
      const {
        connection,
        lastDisconnect,
        qr,
      } = update;

      if (qr && !sessao.encerrando) {
        try {
          sessao.qrCode = await QRCode.toDataURL(qr);
          sessao.status = "aguardando_qr";

          await atualizarCanal(sessao, {
            status: "aguardando_qr",
            ativo: true,
          });
        } catch (error) {
          console.error(
            "[WhatsApp QR] Erro ao gerar QR:",
            error.message
          );
        }
      }

      if (
        connection === "open" &&
        !sessao.encerrando
      ) {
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
        sessao.socket = null;

        if (sessao.encerrando) {
          return;
        }

        const code =
          lastDisconnect?.error?.output?.statusCode;

        if (code === DisconnectReason?.loggedOut) {
          sessao.status = "desconectado";

          await atualizarCanal(sessao, {
            status: "desconectado",
            ativo: false,
          });

          return;
        }

        sessao.status = "reconectando";

        await atualizarCanal(sessao, {
          status: "reconectando",
          ativo: true,
        });

        setTimeout(() => {
          if (!sessao.encerrando) {
            iniciarConexao(sessao).catch((error) => {
              console.error(
                "[WhatsApp QR] Erro na reconexão:",
                error.message
              );
            });
          }
        }, 3000);
      }
    }
  );

  socket.ev.on(
    "messages.upsert",
    async ({ messages, type }) => {
      if (
        type !== "notify" ||
        sessao.encerrando
      ) {
        return;
      }

      for (const message of messages || []) {
        try {
          await salvarMensagemRecebida(
            sessao,
            message,
            getContentType
          );
        } catch (error) {
          console.error(
            "[WhatsApp QR] Erro ao salvar mensagem:",
            error.message
          );
        }
      }
    }
  );

  return socket;
}

// ========================================
// INICIAR SESSÃO POR QR CODE
// POST /api/whatsapp/sessoes/iniciar
// ========================================

router.post(
  "/sessoes/iniciar",
  autenticar,
  async (req, res) => {
    try {
      const nome = String(
        req.body.nome || ""
      ).trim();

      const telefone = normalizarTelefone(
        req.body.telefone
      );

      const departamento = String(
        req.body.departamento || ""
      ).toLowerCase();

      if (
        !nome ||
        !/^\d{10,15}$/.test(telefone)
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "Informe nome e telefone com DDI e DDD válidos.",
        });
      }

      if (!departamentoValido(departamento)) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Departamento inválido.",
        });
      }

      const sessaoId = criarSessaoId(telefone);

      const canalRef = db
        .collection("atendimento_canais")
        .doc(sessaoId);

      const canalSnapshot = await canalRef.get();

      const canalAtual = canalSnapshot.exists
        ? canalSnapshot.data()
        : null;

      if (
        canalAtual?.ativo === true &&
        canalAtual?.status === "conectado" &&
        !sessoes.has(sessaoId)
      ) {
        return res.status(409).json({
          sucesso: false,
          mensagem:
            "Este número já consta como conectado no cadastro. Reinicie a sessão do servidor ou desconecte o número antes de gerar outro QR.",
        });
      }

      const existing = sessoes.get(sessaoId);

      if (
        existing &&
        [
          "conectado",
          "conectando",
          "aguardando_qr",
          "reconectando",
        ].includes(existing.status)
      ) {
        return res.status(200).json({
          sucesso: true,
          mensagem:
            "Esta sessão já está em andamento.",
          sessaoId,
          status: existing.status,
          qrCode: existing.qrCode || null,
        });
      }

      const sessao = {
        sessaoId,
        nome,
        telefone,
        departamento,
        criadoPor: req.usuario.uid,
        status: "iniciando",
        qrCode: null,
        socket: null,
        encerrando: false,
        pasta: path.join(
          SESSIONS_PATH,
          sessaoId
        ),
      };

      sessoes.set(sessaoId, sessao);

      await atualizarCanal(sessao, {
        status: "iniciando",
        ativo: true,
      });

      await iniciarConexao(sessao);

      return res.status(202).json({
        sucesso: true,
        mensagem:
          "Conexão iniciada. Aguarde o QR Code.",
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
        mensagem:
          "Não foi possível iniciar a sessão.",
        detalhe: error.message,
      });
    }
  }
);

// ========================================
// CONSULTAR ESTADO E QR CODE
// GET /api/whatsapp/sessoes/:sessaoId
// ========================================

router.get(
  "/sessoes/:sessaoId",
  autenticar,
  async (req, res) => {
    const sessao = sessoes.get(
      req.params.sessaoId
    );

    if (!sessao) {
      return res.status(404).json({
        sucesso: false,
        mensagem:
          "Sessão não encontrada neste processo do servidor.",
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
  }
);

// ========================================
// ENVIAR MENSAGEM PELA SESSÃO QR
// POST /api/whatsapp/sessoes/:sessaoId/enviar
// ========================================

router.post(
  "/sessoes/:sessaoId/enviar",
  autenticar,
  async (req, res) => {
    try {
      const sessao = sessoes.get(
        req.params.sessaoId
      );

      if (
        !sessao ||
        sessao.status !== "conectado" ||
        !sessao.socket
      ) {
        return res.status(409).json({
          sucesso: false,
          mensagem:
            "Número WhatsApp não está conectado neste processo do servidor.",
        });
      }

      const telefone = normalizarTelefone(
        req.body.telefone
      );

      const texto = String(
        req.body.texto || ""
      ).trim();

      if (
        !/^\d{10,15}$/.test(telefone) ||
        !texto ||
        texto.length > 4096
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "Telefone ou mensagem inválidos.",
        });
      }

      const result = await sessao.socket.sendMessage(
        `${telefone}@s.whatsapp.net`,
        { text: texto }
      );

      const conversationRef = db
        .collection("atendimento_conversas")
        .doc(`whatsapp_${telefone}`);

      const createdAt = Timestamp.now();

      const messageId =
        result?.key?.id || `qr_${Date.now()}`;

      const messageRef = conversationRef
        .collection("mensagens")
        .doc(
          messageId.replace(
            /[^a-zA-Z0-9_-]/g,
            "_"
          )
        );

      await db.runTransaction(
        async (transaction) => {
          const conversationSnapshot =
            await transaction.get(conversationRef);

          const conversation =
            conversationSnapshot.exists
              ? conversationSnapshot.data()
              : {};

          transaction.set(
            conversationRef,
            {
              canal: "whatsapp",
              telefone,
              contatoNome:
                conversation.contatoNome ||
                telefone,
              departamento:
                conversation.departamento ||
                sessao.departamento,
              numeroConectadoId: sessao.sessaoId,
              status: "aberta",
              ultimaMensagem: texto,
              atualizadoEm: createdAt,
              ultimaMensagemId: messageId,
            },
            { merge: true }
          );

          transaction.set(messageRef, {
            direcao: "enviada",
            texto,
            conteudo: texto,
            tipo: "text",
            canal: "whatsapp",
            telefone,
            numeroConectadoId: sessao.sessaoId,
            metaMessageId: messageId,
            criadoEm: createdAt,
            status: "enviada",
            enviadoPor: req.usuario.uid,
          });
        }
      );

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
// DESCONECTAR SESSÃO QR
// DELETE /api/whatsapp/sessoes/:sessaoId
// ========================================

router.delete(
  "/sessoes/:sessaoId",
  autenticar,
  async (req, res) => {
    const sessaoId = String(
      req.params.sessaoId || ""
    );

    // Proteção para nunca atingir o WhatsApp Cloud oficial.
    if (!/^wa_qr_\d{10,15}$/.test(sessaoId)) {
      return res.status(400).json({
        sucesso: false,
        mensagem:
          "Identificador de sessão QR inválido. O WhatsApp oficial principal não pode ser desconectado por esta rota.",
      });
    }

    try {
      const canalRef = db
        .collection("atendimento_canais")
        .doc(sessaoId);

      const canalSnapshot = await canalRef.get();

      if (!canalSnapshot.exists) {
        return res.status(404).json({
          sucesso: false,
          mensagem:
            "Número não encontrado no cadastro.",
        });
      }

      const canal = canalSnapshot.data() || {};

      const isAdmin =
        req.usuario.admin === true ||
        req.usuario.gestor === true;

      if (
        canal.conectadoPor &&
        canal.conectadoPor !== req.usuario.uid &&
        !isAdmin
      ) {
        return res.status(403).json({
          sucesso: false,
          mensagem:
            "Você não tem permissão para desconectar este número.",
        });
      }

      if (
        canal.provider !== "WhatsApp Web - Baileys" &&
        !canal.sessaoId
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "Este cadastro não é uma sessão QR do WhatsApp.",
        });
      }

      const sessao = sessoes.get(sessaoId);

      if (sessao) {
        sessao.encerrando = true;

        if (sessao.socket) {
          try {
            await sessao.socket.logout();
          } catch (error) {
            console.warn(
              "[WhatsApp QR] Logout remoto não concluiu; encerrando estado local:",
              error.message
            );

            try {
              sessao.socket.end(undefined);
            } catch {}
          }
        }

        sessoes.delete(sessaoId);
      }

      // Apaga somente as credenciais desta sessão QR.
      // As conversas e mensagens continuam preservadas.
      const pasta = path.join(
        SESSIONS_PATH,
        sessaoId
      );

      await fs.promises.rm(pasta, {
        recursive: true,
        force: true,
      });

      await canalRef.set(
        {
          status: "desconectado",
          ativo: false,
          desconectadoEm: Timestamp.now(),
          desconectadoPor: req.usuario.uid,
        },
        { merge: true }
      );

      return res.status(200).json({
        sucesso: true,
        mensagem:
          "Número desconectado e credenciais locais da sessão removidas. O histórico das conversas foi preservado.",
      });
    } catch (error) {
      console.error(
        "[WhatsApp QR] Erro ao desconectar sessão:",
        error.message
      );

      return res.status(500).json({
        sucesso: false,
        mensagem:
          "Erro ao desconectar número.",
      });
    }
  }
);

module.exports = router;