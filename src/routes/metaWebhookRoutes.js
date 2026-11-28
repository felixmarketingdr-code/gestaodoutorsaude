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

const META_APP_SECRET_FACEBOOK =
  process.env.META_APP_SECRET_FACEBOOK;

const META_VERIFY_TOKEN =
  process.env.META_VERIFY_TOKEN;

const EMPRESA_ID =
  process.env.DOUTOR_SAUDE_EMPRESA_ID ||
  "doutor-saude-familiar";

// ======================================================
// FUNÇÕES AUXILIARES
// ======================================================

function normalizarIdentificador(valor) {
  return String(valor || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_");
}

function converterTimestampMeta(valor) {
  let timestamp = Number(valor);

  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return Timestamp.now();
  }

  // A Meta normalmente envia milissegundos.
  // Se vier em segundos, converte para milissegundos.

  if (timestamp < 1000000000000) {
    timestamp *= 1000;
  }

  return Timestamp.fromMillis(timestamp);
}

function gerarIdMensagem(messageId) {
  if (!messageId) {
    return crypto.randomUUID();
  }

  return crypto
    .createHash("sha256")
    .update(String(messageId))
    .digest("hex");
}

function obterDataEmMillis(valor) {
  if (!valor) return 0;

  if (typeof valor.toMillis === "function") {
    return valor.toMillis();
  }

  if (valor instanceof Date) {
    return valor.getTime();
  }

  return 0;
}

// ======================================================
// VALIDAR ASSINATURA DA META
// ======================================================

function validarAssinaturaMeta(req) {
  if (
    !META_APP_SECRET_FACEBOOK ||
    !Buffer.isBuffer(req.rawBody)
  ) {
    console.error(
      "[Meta Webhook] App Secret ou corpo original ausente."
    );

    return false;
  }

  const assinatura =
    req.headers["x-hub-signature-256"];

  if (!assinatura) {
    return false;
  }

  const partes = String(assinatura).split("=");

  if (
    partes.length !== 2 ||
    partes[0] !== "sha256" ||
    !/^[a-f0-9]{64}$/i.test(partes[1])
  ) {
    return false;
  }

  const assinaturaRecebida =
    Buffer.from(partes[1], "hex");

  const assinaturaEsperada = crypto
    .createHmac("sha256", META_APP_SECRET_FACEBOOK)
    .update(req.rawBody)
    .digest();

  if (
    assinaturaRecebida.length !==
    assinaturaEsperada.length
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

    return res
      .status(200)
      .send(String(desafio));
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
  if (!canal || !contaId) {
    return null;
  }

  const documentoId = `${canal}_${contaId}`;

  const referencia = db
    .collection("integracoes_meta_tokens")
    .doc(documentoId);

  const snapshot = await referencia.get();

  if (snapshot.exists) {
    const dados = snapshot.data() || {};

    if (
      dados.tipo !== canal ||
      !dados.accessToken
    ) {
      return null;
    }

    return {
      id: snapshot.id,
      ...dados,
      empresaId: EMPRESA_ID,
    };
  }

  // Busca alternativa para Instagram profissional,
  // caso a conta esteja vinculada por outro identificador.

  if (canal === "instagram") {
    const consulta = await db
      .collection("integracoes_meta_tokens")
      .where("instagramId", "==", String(contaId))
      .where("tipo", "==", "instagram")
      .limit(1)
      .get();

    if (!consulta.empty) {
      const documento = consulta.docs[0];
      const dados = documento.data() || {};

      if (!dados.accessToken) {
        return null;
      }

      return {
        id: documento.id,
        ...dados,
        empresaId: EMPRESA_ID,
      };
    }

    const consultaPagina = await db
      .collection("integracoes_meta_tokens")
      .where("pageId", "==", String(contaId))
      .where("tipo", "==", "instagram")
      .limit(1)
      .get();

    if (!consultaPagina.empty) {
      const documento = consultaPagina.docs[0];
      const dados = documento.data() || {};

      if (!dados.accessToken) {
        return null;
      }

      return {
        id: documento.id,
        ...dados,
        empresaId: EMPRESA_ID,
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

  if (mensagem?.reaction) {
    return "reaction";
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
// IDENTIFICAR CONTATO DO EVENTO
// ======================================================

function obterContatoId(evento) {
  const mensagem = evento.message || {};

  const ehEco = mensagem.is_echo === true;

  // Mensagem recebida:
  // o contato é o remetente.
  //
  // Eco de mensagem enviada:
  // o contato é o destinatário.
  //
  // Eventos de leitura:
  // o contato que leu é identificado pelo sender.

  if (evento.read) {
    return evento.sender?.id || null;
  }

  if (evento.delivery) {
    return evento.recipient?.id || null;
  }

  return ehEco
    ? evento.recipient?.id || null
    : evento.sender?.id || null;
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

  const contatoId = obterContatoId(evento);

  if (!mensagem || !contatoId) {
    console.warn(
      "[Meta Webhook] Mensagem sem conteúdo ou contato identificado."
    );

    return;
  }

  const ehEco = mensagem.is_echo === true;

  if (!integracao?.accessToken) {
    console.error(
      "[Meta Webhook] Integração sem token:",
      integracao?.id
    );

    return;
  }

  const empresaId = EMPRESA_ID;

  const tipo = identificarTipoMensagem(mensagem);
  const texto = obterTextoMensagem(mensagem);

  const dataMensagem = converterTimestampMeta(
    evento.timestamp
  );

  const identificadorSeguro =
    normalizarIdentificador(contatoId);

  // Cada conversa fica vinculada a:
  // canal + empresa + conta + contato.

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
    empresaId,

    texto,
    conteudo: texto,
    tipo,

    direcao: ehEco
      ? "enviada"
      : "recebida",

    contatoId,
    metaContaId: contaId,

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

    atualizadoEm: dataMensagem,

    status: "aberta",

    departamento: "atendimento",
  };

  // Evita duplicidade e impede que um evento antigo
  // substitua a última mensagem mais recente.

  await db.runTransaction(async (transaction) => {
    const mensagemExistente =
      await transaction.get(mensagemRef);

    if (mensagemExistente.exists) {
      return;
    }

    const conversaSnapshot =
      await transaction.get(conversaRef);

    const conversaAtual =
      conversaSnapshot.exists
        ? conversaSnapshot.data() || {}
        : {};

    const ultimaAtualizacao = obterDataEmMillis(
      conversaAtual.atualizadoEm
    );

    const dataEvento = dataMensagem.toMillis();

    transaction.set(
      mensagemRef,
      dadosMensagem
    );

    if (
      !conversaSnapshot.exists ||
      dataEvento >= ultimaAtualizacao
    ) {
      transaction.set(
        conversaRef,
        dadosConversa,
        { merge: true }
      );
    } else {
      transaction.set(
        conversaRef,
        {
          canal,
          empresaId,
          contatoId,
          metaContaId: contaId,
          [tipoConta]: contaId,
          metaTokenId: integracao.id,
        },
        { merge: true }
      );
    }
  });

  console.log(
    `[Meta Webhook] ${canal} - mensagem ${
      ehEco ? "enviada" : "recebida"
    } - conversa ${conversaId}`
  );
}

// ======================================================
// ATUALIZAR STATUS POR ID DA MENSAGEM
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

    if (consulta.empty) {
      continue;
    }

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
// ATUALIZAR STATUS DE LEITURA POR WATERMARK
// ======================================================

async function atualizarLeituraPorWatermark({
  canal,
  contaId,
  contatoId,
  watermark,
}) {
  if (
    !canal ||
    !contaId ||
    !contatoId ||
    !watermark
  ) {
    return;
  }

  const dataLimite = converterTimestampMeta(watermark);

  const identificadorSeguro =
    normalizarIdentificador(contatoId);

  const conversaId = [
    canal,
    EMPRESA_ID,
    contaId,
    identificadorSeguro,
  ].join("_");

  const conversaRef = db
    .collection("atendimento_conversas")
    .doc(conversaId);

  const conversaSnapshot = await conversaRef.get();

  if (!conversaSnapshot.exists) {
    return;
  }

  const mensagensSnapshot = await conversaRef
    .collection("mensagens")
    .orderBy("criadoEm", "desc")
    .limit(200)
    .get();

  if (mensagensSnapshot.empty) {
    return;
  }

  const mensagensParaAtualizar =
    mensagensSnapshot.docs.filter((documento) => {
      const dados = documento.data() || {};

      const criadoEm = dados.criadoEm;

      if (!criadoEm?.toMillis) {
        return false;
      }

      return (
        dados.direcao === "enviada" &&
        criadoEm.toMillis() <= dataLimite.toMillis() &&
        dados.status !== "read"
      );
    });

  if (!mensagensParaAtualizar.length) {
    return;
  }

  const batch = db.batch();

  for (const documento of mensagensParaAtualizar) {
    batch.set(
      documento.ref,
      {
        status: "read",
        statusAtualizadoEm: Timestamp.now(),
      },
      { merge: true }
    );
  }

  await batch.commit();

  console.log(
    `[Meta Webhook] ${mensagensParaAtualizar.length} mensagem(ns) marcada(s) como lida(s).`
  );
}

// ======================================================
// PROCESSAR EVENTOS DE UMA CONTA
// ======================================================

async function processarEventosEntrada({
  canal,
  entrada,
}) {
  const contaId = String(entrada.id || "");

  if (!contaId) {
    return;
  }

  // O ID da entrada é o ID da conta profissional
  // do Instagram ou da Página do Facebook.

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

  if (!integracao.accessToken) {
    console.warn(
      "[Meta Webhook] Integração sem token:",
      integracao.id
    );

    return;
  }

  integracao.empresaId = EMPRESA_ID;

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

      // Confirmação de leitura por MID.

      if (evento.read?.mid) {
        await atualizarStatusMensagem({
          messageIds: [evento.read.mid],
          status: "read",
        });
      }

      // Confirmação de leitura por watermark.
      // O sender é o contato que leu a mensagem.

      if (evento.read?.watermark) {
        await atualizarLeituraPorWatermark({
          canal,
          contaId,
          contatoId: evento.sender?.id,
          watermark: evento.read.watermark,
        });
      }

      // Postbacks e respostas rápidas podem chegar
      // como eventos separados de mensagem.

      if (evento.postback) {
        console.log(
          `[Meta Webhook] Postback recebido no canal ${canal}.`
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

  if (
    !["instagram", "page"].includes(payload.object)
  ) {
    console.log(
      "[Meta Webhook] Objeto não utilizado:",
      payload.object
    );

    return res.sendStatus(200);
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