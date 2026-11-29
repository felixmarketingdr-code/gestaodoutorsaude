const express = require("express");
const crypto = require("crypto");

const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

// IMPORTANTE: server.js deve preservar o corpo bruto ANTES do JSON parser:
// app.use(express.json({ verify: (req, res, buf) => { req.rawBody = Buffer.from(buf); } }));
// Monte este router em /api/webhooks/meta. A assinatura HMAC depende dos bytes originais.

// ======================================================
// CONFIGURAÇÕES
// ======================================================

// O webhook valida a assinatura com o App Secret da aplicação Meta
// (Configurações do app > Básico). Não use o token de acesso da conta.
const META_APP_SECRET =
  process.env.META_APP_SECRET_FACEBOOK ||
  process.env.META_APP_SECRET;

const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN;
const EMPRESA_ID =
  process.env.DOUTOR_SAUDE_EMPRESA_ID || "doutor-saude-familiar";

const COLECAO_CONVERSAS = "atendimento_conversas";
const COLECAO_TOKENS = "integracoes_meta_tokens";
const LIMITE_LOTE_FIRESTORE = 450;

// ======================================================
// FUNÇÕES AUXILIARES
// ======================================================

function normalizarIdentificador(valor) {
  return String(valor || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_");
}

function converterTimestampMeta(valor) {
  const numero = Number(valor);
  if (!Number.isFinite(numero) || numero <= 0) return Timestamp.now();
  // Eventos de mensagens normalmente chegam em milissegundos.
  return Timestamp.fromMillis(
    numero < 1000000000000 ? numero * 1000 : numero
  );
}

function gerarIdMensagem(messageId) {
  if (!messageId) return crypto.randomUUID();
  return crypto
    .createHash("sha256")
    .update(String(messageId))
    .digest("hex");
}

function obterDataEmMillis(valor) {
  if (!valor) return 0;
  if (typeof valor.toMillis === "function") return valor.toMillis();
  if (valor instanceof Date) return valor.getTime();
  return 0;
}

function textoSeguro(valor, fallback = "") {
  if (typeof valor === "string") return valor.trim() || fallback;
  if (valor === null || valor === undefined) return fallback;
  return String(valor);
}

function extrairNomeContato(evento, conversaAtual = {}) {
  return (
    textoSeguro(evento.sender?.name) ||
    textoSeguro(evento.sender?.username) ||
    textoSeguro(evento.sender?.first_name) ||
    textoSeguro(conversaAtual.contatoNome) ||
    null
  );
}

// ======================================================
// VALIDAR ASSINATURA X-HUB-SIGNATURE-256
// ======================================================

function validarAssinaturaMeta(req) {
  if (!META_APP_SECRET || !Buffer.isBuffer(req.rawBody)) {
    console.error(
      "[Meta Webhook] META_APP_SECRET ausente ou req.rawBody não configurado."
    );
    return false;
  }

  const assinatura = req.headers["x-hub-signature-256"];
  if (typeof assinatura !== "string") return false;

  const partes = assinatura.split("=");
  if (
    partes.length !== 2 ||
    partes[0] !== "sha256" ||
    !/^[a-f0-9]{64}$/i.test(partes[1])
  ) {
    return false;
  }

  const recebida = Buffer.from(partes[1], "hex");
  const esperada = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(req.rawBody)
    .digest();

  return (
    recebida.length === esperada.length &&
    crypto.timingSafeEqual(recebida, esperada)
  );
}

// ======================================================
// VERIFICAÇÃO DO WEBHOOK PELA META
// GET /api/webhooks/meta
// ======================================================

router.get("/", (req, res) => {
  const modo = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const desafio = req.query["hub.challenge"];

  if (
    modo === "subscribe" &&
    META_VERIFY_TOKEN &&
    token === META_VERIFY_TOKEN &&
    desafio !== undefined
  ) {
    console.log("[Meta Webhook] Verificação concluída.");
    return res.status(200).type("text/plain").send(String(desafio));
  }

  console.warn("[Meta Webhook] Verificação recusada.");
  return res.sendStatus(403);
});

// ======================================================
// LOCALIZAR INTEGRAÇÃO CONECTADA
// ======================================================

async function localizarIntegracao(canal, contaId) {
  if (!canal || !contaId) return null;

  const id = String(contaId);
  const docId = `${canal}_${id}`;
  const snapshot = await db.collection(COLECAO_TOKENS).doc(docId).get();

  if (snapshot.exists) {
    const dados = snapshot.data() || {};
    if (
      dados.tipo !== canal ||
      dados.ativo === false ||
      dados.status === "desconectado" ||
      !dados.accessToken
    ) {
      return null;
    }

    return { id: snapshot.id, ...dados, empresaId: EMPRESA_ID };
  }

  // Compatibilidade com registros antigos que guardavam o ID em outro campo.
  const campo = canal === "instagram" ? "instagramId" : "pageId";
  const consulta = await db
    .collection(COLECAO_TOKENS)
    .where(campo, "==", id)
    .where("tipo", "==", canal)
    .limit(1)
    .get();

  if (consulta.empty) return null;
  const documento = consulta.docs[0];
  const dados = documento.data() || {};

  if (
    dados.ativo === false ||
    dados.status === "desconectado" ||
    !dados.accessToken
  ) {
    return null;
  }

  return { id: documento.id, ...dados, empresaId: EMPRESA_ID };
}

// ======================================================
// NORMALIZAR EVENTOS DE MENSAGEM
// ======================================================

function identificarTipoMensagem(mensagem = {}) {
  if (mensagem.reaction) return "reaction";
  if (mensagem.sticker_id) return "sticker";

  const anexo = mensagem.attachments?.[0];
  if (anexo) {
    const tipo = String(anexo.type || "").toLowerCase();
    const mapa = {
      image: "image",
      video: "video",
      audio: "audio",
      file: "document",
      fallback: "document",
      ig_reel: "video",
      reel: "video",
      location: "location",
      template: "document",
    };
    return mapa[tipo] || "document";
  }

  if (mensagem.is_unsupported) return "unsupported";
  return "text";
}

function obterTextoMensagem(mensagem = {}) {
  if (typeof mensagem.text === "string" && mensagem.text.trim()) {
    return mensagem.text.trim();
  }
  if (mensagem.quick_reply?.payload) {
    return String(mensagem.quick_reply.payload);
  }
  if (mensagem.reaction) {
    const emoji = mensagem.reaction.emoji || "";
    return emoji ? `Reação: ${emoji}` : "Reação recebida";
  }
  if (mensagem.sticker_id) return "Figurinha recebida";
  if (mensagem.is_unsupported) return "Mensagem não suportada pela integração";

  const anexo = mensagem.attachments?.[0];
  if (anexo) {
    const nomes = {
      image: "Imagem recebida",
      video: "Vídeo recebido",
      audio: "Áudio recebido",
      file: "Documento recebido",
      fallback: "Arquivo recebido",
      ig_reel: "Reel recebido",
      reel: "Reel recebido",
      location: "Localização recebida",
    };
    return nomes[anexo.type] || "Anexo recebido";
  }

  return "Mensagem recebida";
}

function obterContatoId(evento = {}) {
  const mensagem = evento.message || {};

  // Em delivery/read, o evento é emitido pela conta comercial:
  // o contato da conversa é o recipient.
  if (evento.read || evento.delivery) {
    return evento.recipient?.id || evento.sender?.id || null;
  }

  // Mensagens ecoadas foram enviadas pela própria conta comercial.
  if (mensagem.is_echo === true) {
    return evento.recipient?.id || evento.sender?.id || null;
  }

  // Mensagens recebidas e postbacks: o contato é o sender.
  return evento.sender?.id || evento.recipient?.id || null;
}

function obterDirecao(evento = {}) {
  return evento.message?.is_echo === true ? "enviada" : "recebida";
}

function criarConversaId(canal, contaId, contatoId) {
  return [
    canal,
    EMPRESA_ID,
    normalizarIdentificador(contaId),
    normalizarIdentificador(contatoId),
  ].join("_");
}

// ======================================================
// GRAVAR MENSAGEM E SINCRONIZAR CONVERSA
// ======================================================

async function gravarMensagem({ canal, contaId, integracao, evento }) {
  const mensagem = evento.message;
  const contatoId = obterContatoId(evento);

  if (!mensagem || !contatoId) {
    console.warn("[Meta Webhook] Mensagem ignorada: contato ou conteúdo ausente.");
    return;
  }

  if (!integracao?.accessToken) {
    console.error("[Meta Webhook] Integração sem accessToken:", integracao?.id);
    return;
  }

  // Eventos de mensagem de política/entrega que não representam conteúdo
  // conversacional não devem criar uma conversa vazia.
  const tipo = identificarTipoMensagem(mensagem);
  const texto = obterTextoMensagem(mensagem);
  const direcao = obterDirecao(evento);
  const dataMensagem = converterTimestampMeta(evento.timestamp);
  const conversaId = criarConversaId(canal, contaId, contatoId);
  const conversaRef = db.collection(COLECAO_CONVERSAS).doc(conversaId);
  const messageIdOriginal = mensagem.mid || mensagem.id || null;
  const mensagemRef = conversaRef
    .collection("mensagens")
    .doc(gerarIdMensagem(messageIdOriginal));

  const tipoConta = canal === "instagram" ? "instagramId" : "pageId";
  const agora = Timestamp.now();

  await db.runTransaction(async (transaction) => {
    const [mensagemSnapshot, conversaSnapshot] = await Promise.all([
      transaction.get(mensagemRef),
      transaction.get(conversaRef),
    ]);

    // A Meta pode reenviar o mesmo webhook. O MID garante idempotência.
    if (mensagemSnapshot.exists) return;

    const conversaAtual = conversaSnapshot.exists
      ? conversaSnapshot.data() || {}
      : {};

    const dadosMensagem = {
      canal,
      empresaId: EMPRESA_ID,
      texto,
      conteudo: texto,
      tipo,
      direcao,
      contatoId: String(contatoId),
      metaContaId: String(contaId),
      metaMessageId: messageIdOriginal ? String(messageIdOriginal) : null,
      anexo: mensagem.attachments?.[0] || null,
      anexos: Array.isArray(mensagem.attachments) ? mensagem.attachments : [],
      stickerId: mensagem.sticker_id || null,
      reaction: mensagem.reaction || null,
      replyTo: mensagem.reply_to || null,
      referral: evento.referral || mensagem.referral || null,
      criadoEm: dataMensagem,
      recebidoEm: agora,
      status: direcao === "enviada" ? "enviada" : "recebida",
      origem: "meta_webhook",
    };

    transaction.set(mensagemRef, dadosMensagem);

    const dadosBase = {
      canal,
      tipoCanal: canal,
      plataforma: canal,
      origem: "meta",
      empresaId: EMPRESA_ID,
      contatoId: String(contatoId),
      metaContaId: String(contaId),
      [tipoConta]: String(contaId),
      metaTokenId: integracao.id,
      pageId: integracao.pageId || (canal === "facebook" ? String(contaId) : null),
      instagramId: integracao.instagramId || (canal === "instagram" ? String(contaId) : null),
      contatoNome: extrairNomeContato(evento, conversaAtual),
    };

    const ultimaAtualizacao = obterDataEmMillis(conversaAtual.atualizadoEm);
    const dataEvento = dataMensagem.toMillis();

    if (!conversaSnapshot.exists || dataEvento >= ultimaAtualizacao) {
      transaction.set(
        conversaRef,
        {
          ...dadosBase,
          ultimaMensagem: texto,
          ultimaDirecao: direcao,
          ultimaMensagemEm: dataMensagem,
          atualizadoEm: dataMensagem,
          status: conversaAtual.status || "aberta",
          departamento: conversaAtual.departamento || "atendimento",
          criadaEm: conversaAtual.criadaEm || agora,
          ultimaMensagemMetaId: messageIdOriginal ? String(messageIdOriginal) : null,
        },
        { merge: true }
      );
    } else {
      // Evento atrasado: registra a mensagem sem regredir a última mensagem.
      transaction.set(conversaRef, dadosBase, { merge: true });
    }
  });

  console.log(
    `[Meta Webhook] ${canal}: mensagem ${direcao}; conversa ${conversaId}`
  );
}

// ======================================================
// ATUALIZAR STATUS POR MID
// ======================================================

async function atualizarStatusMensagem({ messageIds, status }) {
  const permitidos = ["sent", "delivered", "read", "failed"];
  if (!Array.isArray(messageIds) || !messageIds.length || !permitidos.includes(status)) {
    return;
  }

  for (const messageId of messageIds) {
    if (!messageId) continue;

    const consulta = await db
      .collectionGroup("mensagens")
      .where("metaMessageId", "==", String(messageId))
      .limit(100)
      .get();

    if (consulta.empty) continue;

    // Firestore permite até 500 operações por batch; usamos margem de segurança.
    for (let inicio = 0; inicio < consulta.docs.length; inicio += LIMITE_LOTE_FIRESTORE) {
      const batch = db.batch();
      const grupo = consulta.docs.slice(inicio, inicio + LIMITE_LOTE_FIRESTORE);
      for (const documento of grupo) {
        batch.set(
          documento.ref,
          { status, statusAtualizadoEm: Timestamp.now() },
          { merge: true }
        );
      }
      await batch.commit();
    }
  }
}

// ======================================================
// ATUALIZAR LEITURA POR WATERMARK
// ======================================================

async function atualizarStatusPorWatermark({
  canal,
  contaId,
  contatoId,
  watermark,
  status,
}) {
  if (
    !canal ||
    !contaId ||
    !contatoId ||
    !watermark ||
    !["delivered", "read"].includes(status)
  ) {
    return;
  }

  const conversaId = criarConversaId(canal, contaId, contatoId);
  const conversaRef = db.collection(COLECAO_CONVERSAS).doc(conversaId);
  const conversaSnapshot = await conversaRef.get();
  if (!conversaSnapshot.exists) return;

  const limite = converterTimestampMeta(watermark).toMillis();
  const snapshot = await conversaRef
    .collection("mensagens")
    .orderBy("criadoEm", "desc")
    .limit(200)
    .get();

  const docs = snapshot.docs.filter((doc) => {
    const dados = doc.data() || {};
    const dataCriacao = obterDataEmMillis(dados.criadoEm);

    if (dados.direcao !== "enviada" || !dataCriacao || dataCriacao > limite) {
      return false;
    }

    // Nunca regride uma mensagem já marcada como lida para entregue.
    if (status === "delivered" && dados.status === "read") return false;
    return dados.status !== status;
  });

  for (let inicio = 0; inicio < docs.length; inicio += LIMITE_LOTE_FIRESTORE) {
    const batch = db.batch();
    for (const documento of docs.slice(inicio, inicio + LIMITE_LOTE_FIRESTORE)) {
      batch.set(
        documento.ref,
        { status, statusAtualizadoEm: Timestamp.now() },
        { merge: true }
      );
    }
    await batch.commit();
  }
}

// ======================================================
// // PROCESSAR EVENTOS DE UMA CONTA
// ======================================================

async function processarEventosEntrada({ canal, entrada }) {
  const contaId = String(entrada?.id || "");
  if (!contaId) return;

  const integracao = await localizarIntegracao(canal, contaId);
  if (!integracao) {
    console.warn(
      `[Meta Webhook] Integração ${canal} não localizada/ativa para a conta ${contaId}.`
    );
    return;
  }

  // Instagram Messaging e Messenger enviam eventos no array messaging.
  const eventos = Array.isArray(entrada.messaging) ? entrada.messaging : [];

  for (const evento of eventos) {
    try {
      if (evento.message) {
        await gravarMensagem({ canal, contaId, integracao, evento });
      }

      if (evento.delivery?.mids?.length) {
        await atualizarStatusMensagem({
          messageIds: evento.delivery.mids,
          status: "delivered",
        });
      }

      if (evento.delivery?.watermark) {
        await atualizarStatusPorWatermark({
          canal,
          contaId,
          contatoId: obterContatoId(evento),
          watermark: evento.delivery.watermark,
          status: "delivered",
        });
      }

      if (evento.read?.mid) {
        await atualizarStatusMensagem({
          messageIds: [evento.read.mid],
          status: "read",
        });
      }

      if (evento.read?.watermark) {
        await atualizarStatusPorWatermark({
          canal,
          contaId,
          contatoId: obterContatoId(evento),
          watermark: evento.read.watermark,
          status: "read",
        });
      }

      if (evento.postback) {
        // Registra o postback como mensagem recebida para aparecer no atendimento.
        const contatoId = obterContatoId(evento);
        if (contatoId) {
          await gravarMensagem({
            canal,
            contaId,
            integracao,
            evento: {
              ...evento,
              timestamp: evento.timestamp || Date.now(),
              message: {
                mid: evento.postback.mid || null,
                text: evento.postback.title || evento.postback.payload || "Resposta de botão",
              },
            },
          });
        }
      }

      if (evento.referral && !evento.message && !evento.postback) {
        console.log(`[Meta Webhook] ${canal}: referral recebido.`);
      }
    } catch (error) {
      console.error(
        `[Meta Webhook] Erro ao processar evento ${canal}:`,
        error.response?.data || error.message
      );
    }
  }

  // Alguns produtos enviam mudanças em entry.changes em vez de messaging.
  // Não as convertemos em mensagens; apenas registramos para diagnóstico.
  if (Array.isArray(entrada.changes) && entrada.changes.length) {
    console.log(
      `[Meta Webhook] ${canal}: ${entrada.changes.length} evento(s) changes recebido(s), sem mensagem direta.`
    );
  }
}

// ======================================================
// PROCESSAR PAYLOAD META
// ======================================================

async function processarEventoMeta(payload) {
  let canal;
  if (payload.object === "instagram") canal = "instagram";
  else if (payload.object === "page") canal = "facebook";
  else {
    console.log("[Meta Webhook] Objeto ignorado:", payload.object);
    return;
  }

  const entradas = Array.isArray(payload.entry) ? payload.entry : [];
  for (const entrada of entradas) {
    try {
      await processarEventosEntrada({ canal, entrada });
    } catch (error) {
      console.error(
        `[Meta Webhook] Falha na entrada ${entrada?.id || "sem-id"}:`,
        error.response?.data || error.message
      );
    }
  }
}

// ======================================================
// RECEBER EVENTOS DA META
// POST /api/webhooks/meta
// ======================================================

router.post("/", (req, res) => {
  if (!validarAssinaturaMeta(req)) {
    console.warn("[Meta Webhook] Assinatura inválida ou corpo original ausente.");
    return res.sendStatus(401);
  }

  const payload = req.body;
  if (!payload || typeof payload !== "object" || !payload.object) {
    return res.sendStatus(400);
  }

  if (!["instagram", "page"].includes(payload.object)) {
    // Outros produtos Meta não pertencem a este webhook de atendimento.
    return res.sendStatus(200);
  }

  // Responder rapidamente evita reenvios por timeout da Meta.
  res.sendStatus(200);

  setImmediate(() => {
    processarEventoMeta(payload).catch((error) => {
      console.error(
        "[Meta Webhook] Erro geral:",
        error.response?.data || error.message
      );
    });
  });
});

module.exports = router;
