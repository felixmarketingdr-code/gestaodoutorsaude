
const express = require("express");
const crypto = require("crypto");

const {
  db,
  Timestamp,
} = require("../config/firebaseAdmin");

const router = express.Router();

// ======================================================
// CONFIGURAÇÕES
// ======================================================

const META_APP_SECRET = process.env.META_APP_SECRET;
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN;

// ======================================================
// VALIDAR ASSINATURA DA META
// ======================================================

function validarAssinaturaMeta(req) {
  if (!META_APP_SECRET || !Buffer.isBuffer(req.rawBody)) {
    console.error(
      "[Meta Webhook] App Secret ou corpo original ausente."
    );
    return false;
  }

  const assinatura = req.headers["x-hub-signature-256"];

  if (!assinatura) return false;

  const partes = String(assinatura).split("=");

  if (
    partes.length !== 2 ||
    partes[0] !== "sha256" ||
    !/^[a-f0-9]{64}$/i.test(partes[1])
  ) {
    return false;
  }

  const assinaturaRecebida = Buffer.from(partes[1], "hex");

  const assinaturaEsperada = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(req.rawBody)
    .digest();

  if (
    assinaturaRecebida.length !== assinaturaEsperada.length
  ) {
    return false;
  }

  return crypto.timingSafeEqual(
    assinaturaRecebida,
    assinaturaEsperada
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
    console.log(
      "[Meta Webhook] Verificação concluída com sucesso."
    );

    return res.status(200).send(String(desafio));
  }

  console.warn(
    "[Meta Webhook] Tentativa de verificação recusada."
  );

  return res.sendStatus(403);
});

// ======================================================
// LOCALIZAR INTEGRAÇÃO CONECTADA
// ======================================================

async function localizarIntegracao(canal, contaId) {
  if (!canal || !contaId) return null;

  const documentoId = `${canal}_${contaId}`;

  const referencia = db
    .collection("integracoes_meta_tokens")
    .doc(documentoId);

  const snapshot = await referencia.get();

  if (snapshot.exists) {
    return {
      id: snapshot.id,
      ...snapshot.data(),
    };
  }

  // Localização alternativa para contas profissionais
  // do Instagram vinculadas a uma Página.

  if (canal === "instagram") {
    const consulta = await db
      .collection("integracoes_meta_tokens")
      .where("instagramId", "==", contaId)
      .where("tipo", "==", "instagram")
      .limit(1)
      .get();

    if (!consulta.empty) {
      const documento = consulta.docs[0];

      return {
        id: documento.id,
        ...documento.data(),
      };
    }

    const consultaPagina = await db
      .collection("integracoes_meta_tokens")
      .where("pageId", "==", contaId)
      .where("tipo", "==", "instagram")
      .limit(1)
      .get();

    if (!consultaPagina.empty) {
      const documento = consultaPagina.docs[0];

      return {
        id: documento.id,
        ...documento.data(),
      };
    }
  }

  return null;
}

// ======================================================
// IDENTIFICAR TIPO DE MENSAGEM
// ======================================================

function identificarTipoMensagem(mensagem) {
  if (mensagem?.attachments?.length) {
    const tipo = mensagem.attachments[0]?.type;

    const equivalencias = {
      image: "image",
      video: "video",
      audio: "audio",
      file: "document",
      location: "location",
      fallback: "document",
    };

    return equivalencias[tipo] || "document";
  }

  if (mensagem?.sticker_id) {
    return "sticker";
  }

  if (mensagem?.quick_reply) {
    return "text";
  }

  return "text";
}

// ======================================================
// OBTER TEXTO DA MENSAGEM
// ======================================================

function obterTextoMensagem(mensagem) {
  if (mensagem?.text) {
    return mensagem.text;
  }

  if (mensagem?.quick_reply?.payload) {
    return mensagem.quick_reply.payload;
  }

  if (mensagem?.attachments?.length) {
    const anexo = mensagem.attachments[0];

    const nomes = {
      image: "Imagem recebida",
      video: "Vídeo recebido",
      audio: "Áudio recebido",
      file: "Documento recebido",
      location: "Localização recebida",
      fallback: "Arquivo recebido",
    };

    return nomes[anexo.type] || "Anexo recebido";
  }

  if (mensagem?.sticker_id) {
    return "Figurinha recebida";
  }

  if (mensagem?.reaction) {
    return "Reação recebida";
  }

  return "Mensagem recebida";
}

// ======================================================
// GERAR ID CONSISTENTE DA MENSAGEM
// ======================================================

function gerarIdMensagem(messageId) {
  if (!messageId) {
    return crypto.randomUUID();
  }

  return crypto
    .createHash("sha256")
    .update(String(messageId))
    .digest("hex");
}

// ======================================================
// GRAVAR MENSAGEM E CONVERSA
// ======================================================

async function gravarMensagem({
  canal,
  contaId,
  integracao,
  evento,
}) {
  const mensagem = evento.message;

  const remetenteId = evento.sender?.id;
  const destinatarioId = evento.recipient?.id;

  if (
    !mensagem ||
    (!remetenteId && !destinatarioId)
  ) {
    return;
  }

  const ehEco = mensagem.is_echo === true;

  // Mensagem recebida: o cliente é o remetente.
  // Mensagem enviada: o cliente é o destinatário.

  const contatoId = ehEco
    ? destinatarioId
    : remetenteId;

  if (!contatoId) {
    console.warn(
      "[Meta Webhook] Evento sem identificador do contato."
    );
    return;
  }

  const empresaId = integracao.empresaId;

  if (!empresaId || !integracao.accessToken) {
    console.error(
      "[Meta Webhook] Integração sem empresa ou token:",
      integracao.id
    );
    return;
  }

  const tipo = identificarTipoMensagem(mensagem);
  const texto = obterTextoMensagem(mensagem);

  const timestampEvento = evento.timestamp
    ? Number(evento.timestamp)
    : Date.now();

  const dataMensagem = Number.isFinite(timestampEvento)
    ? Timestamp.fromMillis(timestampEvento)
    : Timestamp.now();

  const identificadorSeguro = String(contatoId)
    .replace(/[^a-zA-Z0-9_-]/g, "_");

  // Identificação da conversa por canal, empresa,
  // conta conectada e contato.

  const conversaId = [
    canal,
    empresaId,
    contaId,
    identificadorSeguro,
  ].join("_");

  const conversaRef = db
    .collection("atendimento_conversas")
    .doc(conversaId);

  const mensagemIdOriginal = mensagem.mid || null;

  const messageDocumentId =
    gerarIdMensagem(mensagemIdOriginal);

  const mensagemRef = conversaRef
    .collection("mensagens")
    .doc(messageDocumentId);

  const tipoConta =
    canal === "instagram"
      ? "instagramId"
      : "pageId";

  const dadosMensagem = {
    canal,
    texto,
    conteudo: texto,
    tipo,

    direcao: ehEco
      ? "enviada"
      : "recebida",

    contatoId,

    metaMessageId: mensagemIdOriginal,

    anexo: mensagem.attachments?.[0] || null,
    anexos: mensagem.attachments || [],

    criadoEm: dataMensagem,

    status: ehEco
      ? "enviada"
      : "recebida",
  };

  const dadosConversa = {
    canal,
    empresaId,
    contatoId,

    contatoNome:
      evento.sender?.name ||
      evento.sender?.username ||
      null,

    metaContaId: contaId,

    [tipoConta]: contaId,

    metaTokenId: integracao.id,

    pageId: integracao.pageId || null,
    instagramId: integracao.instagramId || null,

    ultimaMensagem: texto,

    ultimaDirecao: ehEco
      ? "enviada"
      : "recebida",

    atualizadoEm: Timestamp.now(),

    status: "aberta",

    departamento: "atendimento",
  };

  // Evita gravar a mesma mensagem duas vezes.

  await db.runTransaction(async (transaction) => {
    const mensagemExistente =
      await transaction.get(mensagemRef);

    if (mensagemExistente.exists) {
      return;
    }

    transaction.set(
      mensagemRef,
      dadosMensagem
    );

    transaction.set(
      conversaRef,
      dadosConversa,
      { merge: true }
    );
  });

  console.log(
    `[Meta Webhook] ${canal} - mensagem ${
      ehEco ? "enviada" : "recebida"
    } - conversa ${conversaId}`
  );
}

// ======================================================
// ATUALIZAR STATUS DE ENTREGA
// ======================================================

async function atualizarStatusMensagem({
  messageIds,
  status,
}) {
  if (
    !Array.isArray(messageIds) ||
    !messageIds.length
  ) {
    return;
  }

  const statusPermitidos = [
    "delivered",
    "read",
    "failed",
  ];

  if (!statusPermitidos.includes(status)) {
    return;
  }

  for (const messageId of messageIds) {
    if (!messageId) continue;

    const consulta = await db
      .collectionGroup("mensagens")
      .where("metaMessageId", "==", messageId)
      .limit(20)
      .get();

    if (consulta.empty) continue;

    const batch = db.batch();

    for (const documento of consulta.docs) {
      batch.set(
        documento.ref,
        {
          status,
          statusAtualizadoEm: Timestamp.now(),
        },
        { merge: true }
      );
    }

    await batch.commit();

    console.log(
      `[Meta Webhook] Status atualizado: ${status}`
    );
  }
}

// ======================================================
// PROCESSAR EVENTOS DE UMA CONTA
// ======================================================

async function processarEventosEntrada({
  canal,
  entrada,
}) {
  const contaId = String(entrada.id || "");

  if (!contaId) return;

  const integracao = await localizarIntegracao(
    canal,
    contaId
  );

  if (!integracao) {
    console.warn(
      `[Meta Webhook] Integração ${canal} não localizada para ${contaId}.`
    );
    return;
  }

  if (
    !integracao.accessToken ||
    !integracao.empresaId
  ) {
    console.warn(
      "[Meta Webhook] Integração sem token ou empresa:",
      integracao.id
    );
    return;
  }

  const eventos = entrada.messaging || [];

  for (const evento of eventos) {
    try {
      // Mensagem recebida ou eco de mensagem enviada.

      if (evento.message) {
        await gravarMensagem({
          canal,
          contaId,
          integracao,
          evento,
        });
      }

      // Confirmação de entrega.

      if (evento.delivery?.mids?.length) {
        await atualizarStatusMensagem({
          messageIds: evento.delivery.mids,
          status: "delivered",
        });
      }

      // Confirmação de leitura.
      // O webhook pode informar watermark, não o MID.

      if (evento.read?.mid) {
        await atualizarStatusMensagem({
          messageIds: [evento.read.mid],
          status: "read",
        });
      }

      if (evento.read?.watermark) {
        console.log(
          `[Meta Webhook] Evento de leitura recebido para ${canal}.`
        );
      }

      if (evento.message?.metadata?.error) {
        console.warn(
          "[Meta Webhook] Evento com informação de erro:",
          evento.message.metadata.error
        );
      }
    } catch (error) {
      console.error(
        `[Meta Webhook] Erro no evento ${canal}:`,
        error.response?.data || error.message
      );
    }
  }
}

// ======================================================
// PROCESSAR EVENTOS DO INSTAGRAM E FACEBOOK
// ======================================================

async function processarEventoMeta(payload) {
  let canal;

  if (payload.object === "instagram") {
    canal = "instagram";
  } else if (payload.object === "page") {
    canal = "facebook";
  } else {
    console.log(
      "[Meta Webhook] Evento ignorado:",
      payload.object
    );
    return;
  }

  const entradas = payload.entry || [];

  for (const entrada of entradas) {
    try {
      await processarEventosEntrada({
        canal,
        entrada,
      });
    } catch (error) {
      console.error(
        `[Meta Webhook] Erro ao processar conta ${entrada.id}:`,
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
    console.warn(
      "[Meta Webhook] Assinatura inválida."
    );

    return res.sendStatus(401);
  }

  const payload = req.body;

  if (!payload || !payload.object) {
    return res.sendStatus(400);
  }

  // Confirma o recebimento para a Meta imediatamente.

  res.sendStatus(200);

  setImmediate(async () => {
    try {
      await processarEventoMeta(payload);
    } catch (error) {
      console.error(
        "[Meta Webhook] Erro geral no processamento:",
        error.response?.data || error.message
      );
    }
  });
});

// ======================================================
// EXPORTAÇÃO
// ======================================================

module.exports = router;
